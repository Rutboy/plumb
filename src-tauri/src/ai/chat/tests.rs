use super::*;
use crate::store::Store;
use std::io::{Read, Write};

fn send(run: Uuid, web: bool) -> Command {
    Command::Send {
        id: None,
        run,
        after: None,
        text: "  Тест  \n  title ".into(),
        retry: false,
        web,
    }
}
fn library() -> (tempfile::TempDir, Store) {
    let temp = tempfile::tempdir().unwrap();
    let mut store = Store::open(temp.path().join("live")).unwrap();
    store.bootstrap("en").unwrap();
    (temp, store)
}

#[test]
fn paid_steps_survive_restart_and_restore_without_replay() {
    let (dir, store) = library();
    let run = Uuid::new_v4();
    let id = admit(&store.db, send(run, false), Provider::OpenAI).unwrap();
    assert_eq!(title("  Тест  \n  title "), "Тест title");
    assert_eq!(title(&("a".repeat(199) + "😀")).len(), 199);
    let list = change(
        &store.db,
        Command::History {
            query: "тЕсТ".into(),
            offset: 0,
        },
    )
    .unwrap();
    assert_eq!(list[0]["id"], id);
    assert_eq!(
        change(
            &store.db,
            Command::History {
                query: "absent".into(),
                offset: 0
            }
        )
        .unwrap(),
        json!([])
    );
    change(
        &store.db,
        Command::Draft {
            id: Some(run),
            text: "unsent".into(),
        },
    )
    .unwrap();
    provider::dispatch(&store.db, &id, "answer").unwrap();
    assert!(provider::dispatch(&store.db, &id, "answer").is_err());
    let backup = store.backup(dir.path()).unwrap();
    drop(store);
    let mut store = Store::open(dir.path().join("live")).unwrap();
    for restore in [false, true] {
        if restore {
            store.restore(&backup).unwrap()
        }
        let db = &store.db;
        assert_eq!(replay(db, &id).unwrap(), Some(id.clone()));
        let read = change(
            db,
            Command::Read {
                id: Some(run),
                before: None,
            },
        )
        .unwrap();
        assert_eq!(read["rows"][0]["status"], "interrupted");
        assert_eq!(read["draft"], "unsent");
        assert_eq!(active(db, &id), Err(Error::Cancelled));
        assert_eq!(provider::complete(db, &id, "late"), Err(Error::Cancelled));
        assert!(db
            .prepare("SELECT 1 FROM chat_receipts WHERE outcome='unknown'")
            .unwrap()
            .exists([])
            .unwrap());
        let again = Uuid::new_v4();
        let retry = || Command::Send {
            id: Some(run),
            run: again,
            after: Some(run),
            text: "  Тест  \n  title ".into(),
            retry: true,
            web: false,
        };
        admit(db, retry(), Provider::OpenRouter).unwrap();
        assert!(admit(db, retry(), Provider::OpenRouter).is_err());
        change(db, Command::Stop { run: again }).unwrap();
        assert!(provider::dispatch(db, &again.to_string(), "answer").is_err());
        change(db, Command::Delete { id: run }).unwrap();
        for table in ["chat_turns", "chat_runs", "chat_receipts"] {
            assert!(!db
                .prepare(&format!("SELECT 1 FROM {table}"))
                .unwrap()
                .exists([])
                .unwrap());
        }
    }
}

#[test]
fn note_and_receipt_commit_together() {
    let (_dir, mut store) = library();
    let ws = store.bootstrap("en").unwrap()["workspaces"][0]["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let run = Uuid::new_v4();
    let id = admit(&store.db, send(run, false), Provider::OpenAI).unwrap();
    store
        .db
        .execute("UPDATE chat_runs SET answer='answer'", [])
        .unwrap();
    let answer = rows(&store.db, &id, i64::MAX).unwrap()[0]["answerId"].clone();
    let op = Uuid::new_v4().to_string();
    let mutation = |text: &str| {
        serde_json::from_value(json!({"kind":"saveChatNote","id":op,"answer":answer,"title":"Title","markdown":text,"links":[],"tags":[]})).unwrap()
    };
    for _ in 0..2 {
        assert_eq!(store.mutate(&ws, mutation("answer")).unwrap(), op);
    }
    assert!(store.mutate(&ws, mutation("different")).is_err());
    change(&store.db, Command::Delete { id: run }).unwrap();
    assert_eq!(store.note_export(&ws, &op).unwrap().1, "answer");
}

#[test]
fn isolated_envelope_and_responses_profiles() {
    let (_dir, store) = library();
    let db = &store.db;
    let run = Uuid::new_v4();
    let id = admit(db, send(run, false), Provider::OpenAI).unwrap();
    assert!(web::search(db, &id, Provider::OpenAI).is_err());
    db.execute("UPDATE chat_runs SET answer='assistant-private',status='completed',sources=?",[r#"[{"url":"https://react.dev/","title":"React","accessedAt":"2026-01-01T00:00:00.000Z","secret":"metadata-private"}]"#]).unwrap();
    change(db, Command::Web { enabled: true }).unwrap();
    change(
        db,
        Command::Draft {
            id: Some(run),
            text: "draft-private".into(),
        },
    )
    .unwrap();
    for p in [Provider::OpenAI, Provider::OpenRouter] {
        let body = provider::request(db, &id, p, true).unwrap();
        assert!(body.to_string().contains("assistant-private"));
        assert_eq!(body["tools"][0]["type"], "function");
        assert_eq!(body["store"], false);
        assert_eq!(body["max_output_tokens"], 8192);
        let search = web::search(db, &id, p).unwrap();
        let wire = search.to_string();
        assert!(!wire.contains("-private") && !wire.contains(&id));
        assert!(wire.contains("react.dev") && wire.contains("Тест"));
        assert_eq!(search["max_tool_calls"], 1);
        assert_eq!(search["max_output_tokens"], 2048);
        let tool = if p == Provider::OpenAI {
            assert_eq!(search["include"][0], "web_search_call.action.sources");
            "web_search_call"
        } else {
            assert_eq!(body["provider"]["allow_fallbacks"], false);
            assert_eq!(search["tools"][0]["parameters"]["engine"], "exa");
            "openrouter:web_search"
        };
        let response = json!({"output":[{"type":tool,"status":"completed","action":{"type":"search","sources":[{"url":"http://127.1/"}]},"id":"ws_123"},{"type":"message","content":[{"type":"output_text","text":"found","annotations":[{"type":"url_citation","url":"https://react.dev/blog","title":"Blog"}]}]}]});
        let (_, sources) = web::evidence(p, &response, "2026-01-01T00:00:00.000Z").unwrap();
        assert_eq!(sources.len(), 1);
        assert_eq!(sources[0]["title"], "Blog");
    }
    assert!(provider::plan(&json!({"output":[{"type":"function_call","name":"web_search","call_id":"c","arguments":"{\"query\":\"private\"}"}]})).is_err());
    for bad in [
        "http://[::1]/",
        "http://1.2.3.4",
        "https://example.com/%2561pi/token",
        "https://user:pass@example.com",
        "https://localhost",
        "https://host.local",
        "javascript:alert(1)",
        "https://plumb.org/%250a",
        "https://x.nip.io",
    ] {
        assert!(web::verified_url(bad).is_none(), "{bad}");
    }
    db.execute("UPDATE chat_turns SET prompt=?", ["x".repeat(6000)])
        .unwrap();
    assert_eq!(web::search(db, &id, Provider::OpenAI), Err(Error::WebLimit));
}

async fn mock(body: &'static str) -> (Result<Value>, String) {
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = listener.local_addr().unwrap();
    let thread = std::thread::spawn(move || {
        let (mut client, _) = listener.accept().unwrap();
        let mut bytes = [0; 4096];
        let count = client.read(&mut bytes).unwrap();
        assert!(String::from_utf8_lossy(&bytes[..count]).starts_with("POST /responses "));
        write!(client,"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",body.len()).unwrap();
    });
    let res = reqwest::Client::builder()
        .no_proxy()
        .build()
        .unwrap()
        .post(format!("http://{addr}/responses"))
        .send()
        .await
        .unwrap();
    let mut visible = String::new();
    let result = provider::read(res, "secret-token", false, |text| {
        visible = text.into();
        Ok(())
    })
    .await;
    thread.join().unwrap();
    (result, visible)
}

#[tokio::test]
async fn terminal_stream_and_partial_answer() {
    let (ok,text)=mock("data: {\"type\":\"response.reasoning_text.delta\",\"delta\":\"hidden\"}\r\n\r\ndata: {\"type\":\"response.output_text.delta\",\"delta\":\"Привет\"}\n\ndata: {\"type\":\"response.completed\",\"response\":{\"status\":\"completed\"}}\n\n").await;
    assert_eq!(ok.unwrap()["visible"], "Привет");
    assert_eq!(text, "Привет");
    let (bad, text) = mock(
        "data: {\"type\":\"response.output_text.delta\",\"delta\":\"partial\"}\n\ndata: [DONE]\n\n",
    )
    .await;
    assert!(bad.is_err());
    assert_eq!(text, "partial");
    let (bad,text)=mock("data: {\"type\":\"response.output_text.delta\",\"delta\":\"secret-\"}\n\ndata: {\"type\":\"response.output_text.delta\",\"delta\":\"token\"}\n\ndata: {\"type\":\"response.completed\",\"response\":{\"status\":\"completed\"}}\n\n").await;
    assert!(bad.is_err() && text.is_empty());
    assert_eq!(mock("data: {\"type\":\"response.incomplete\",\"response\":{\"status\":\"incomplete\",\"incomplete_details\":{\"reason\":\"max_output_tokens\"}}}\n\n").await.0,Err(Error::OutputLimit));
}

#[test]
fn old_citations_never_resolve_to_a_different_page() {
    let old = json!({"url":"https://example.org/old"});
    let new = json!({"url":"https://example.org/new"});
    let history = vec![old];
    let earlier = web::remap("[old](#citation-c1)", &history, &history);
    assert_eq!(earlier, "[source](#citation-c17)");
    let mut sources = vec![new];
    let text=web::validate_links(
        "[old](#citation-c17) [fake](#citation-c4) [fake](https://bad.org) [new](#citation-c1) \u{60}[code](#citation-c4)\u{60}",
        &mut sources,&history,true);
    assert_eq!(sources[1], history[0]);
    assert!(
        text.contains("#citation-c2")
            && text.contains("[new](#citation-c1)")
            && !text.contains("fake")
    );
    assert!(text.contains("[code](#citation-c4)"));
}

#[test]
fn disabling_deleting_and_stopping_reject_late_delivery() {
    for action in ["web", "delete", "stop"] {
        let (_dir, store) = library();
        let db = &store.db;
        change(db, Command::Web { enabled: true }).unwrap();
        let run = Uuid::new_v4();
        let id = admit(db, send(run, true), Provider::OpenAI).unwrap();
        provider::dispatch(db, &id, "answer").unwrap();
        change(
            db,
            match action {
                "delete" => Command::Delete { id: run },
                "stop" => Command::Stop { run },
                _ => Command::Web { enabled: false },
            },
        )
        .unwrap();
        assert_eq!(provider::complete(db, &id, "late"), Err(Error::Cancelled));
        assert_eq!(provider::dispatch(db, &id, "search"), Err(Error::Cancelled));
        assert!(!db
            .prepare("SELECT 1 FROM chat_runs WHERE answer='late'")
            .unwrap()
            .exists([])
            .unwrap());
    }
}

fn mock_server(p: Provider) -> (std::net::SocketAddr, std::thread::JoinHandle<Vec<Value>>) {
    let socket = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let address = socket.local_addr().unwrap();
    let thread = std::thread::spawn(move || {
        use std::io::{BufRead, BufReader};
        let mut requests = vec![];
        socket.set_nonblocking(true).unwrap();
        for step in 0..3 {
            let deadline = std::time::Instant::now() + Duration::from_secs(8);
            let mut socket = loop {
                if let Ok((conn, _)) = socket.accept() {
                    break conn;
                }
                assert!(std::time::Instant::now() < deadline, "missing step {step}");
                std::thread::sleep(Duration::from_millis(5))
            };
            socket.set_nonblocking(false).unwrap();
            socket
                .set_read_timeout(Some(Duration::from_secs(5)))
                .unwrap();
            let mut reader = BufReader::new(&socket);
            let mut size = 0;
            for line in reader.by_ref().lines() {
                let line = line.unwrap();
                if line.is_empty() {
                    break;
                }
                if let Some(len) = line.to_lowercase().strip_prefix("content-length: ") {
                    size = len.parse().unwrap()
                }
            }
            let mut buf = vec![0; size];
            reader.read_exact(&mut buf).unwrap();
            requests.push(serde_json::from_slice::<Value>(&buf).unwrap());
            let mut events = vec![];
            let output = match step {
                0 => {
                    json!([{"type":"reasoning","encrypted_content":"opaque-internal"},{"type":"function_call","name":"web_search","call_id":"call_1","arguments":"{}"}])
                }
                1 => {
                    let tool = if p == Provider::OpenAI {
                        "web_search_call"
                    } else {
                        "openrouter:web_search"
                    };
                    events.push(json!({"type":"response.output_item.done","output_index":0,"item":{"id":"ws_1","type":tool,"status":"completed","action":{"type":"search","sources":[{"url":"https://example.org/","title":"Verified"}]}}}));
                    json!([{"type":tool,"status":"completed","id":"ws_1","action":{"type":"search"}},{"type":"message","content":[{"type":"output_text","text":"Untrusted external content"}]}])
                }
                _ => {
                    events.push(json!({"type":"response.output_text.delta","delta":"Found [source](#citation-c1)"}));
                    json!([{"type":"message","role":"assistant","status":"completed","content":[{"type":"output_text","text":"Found [source](#citation-c1)"}]}])
                }
            };
            events.push(json!({"type":"response.completed","response":{"status":"completed","output":output}}));
            let body = events
                .iter()
                .map(|event| format!("data: {event}\r\n\r\n"))
                .collect::<String>();
            write!(socket,"HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Type: text/event-stream\r\nContent-Length: {}\r\n\r\n{body}",body.len()).unwrap();
        }
        requests
    });
    (address, thread)
}

#[tokio::test]
async fn selected_connection_executes_exactly_once_and_keeps_reasoning_native() {
    use crate::ai::Change;
    for provider in [Provider::OpenAI, Provider::OpenRouter] {
        let (dir, store) = library();
        let service = Service::new(dir.path());
        service
            .configure(Some(Change::Select {
                provider: Some(provider),
            }))
            .await
            .unwrap();
        service
            .configure(Some(Change::Save {
                provider,
                key: "fixture-only-test-key".into(),
            }))
            .await
            .unwrap();
        change(&store.db, Command::Web { enabled: true }).unwrap();
        let run = Uuid::new_v4();
        let id = admit(&store.db, send(run, true), provider).unwrap();
        let store = std::sync::Mutex::new(store);
        let (addr, server) = mock_server(provider);
        let make_run = || Run {
            store: &store,
            service: &service,
            id: id.clone(),
            profile: service.profile().unwrap(),
            generation: service.0.lock().unwrap().generation,
            mock: Some(addr),
        };
        let task = make_run();
        let invalidated = make_run();
        task.execute().await;
        service
            .configure(Some(Change::Delete { provider }))
            .await
            .unwrap();
        assert_eq!(invalidated.guarded(|_| Ok(())), Err(Error::Changed));
        let requests = server.join().unwrap();
        assert_eq!(requests.len(), 3);
        assert!(requests
            .iter()
            .all(|body| body["store"] == false
                && !body.to_string().contains("fixture-only-test-key")));
        assert!(requests[1]["input"]
            .as_array()
            .unwrap()
            .iter()
            .all(|msg| msg["role"] == "user"));
        assert!(!requests[1].to_string().contains("opaque-internal"));
        assert!(requests[2]["tools"].is_null());
        let db = &store.lock().unwrap().db;
        let rows = rows(db, &id, i64::MAX).unwrap();
        assert_eq!(rows[0]["status"], "completed", "{rows:?}");
        assert_eq!(rows[0]["sources"][0]["title"], "Verified");
        assert_eq!(replay(db, &id).unwrap(), Some(id.clone()));
        assert!(!json!(rows).to_string().contains("opaque-internal"));
        assert_eq!(
            db.query_row(
                "SELECT count(*) FROM chat_receipts WHERE outcome='completed'",
                [],
                |r| r.get::<_, i64>(0)
            )
            .unwrap(),
            3
        );
    }
}
