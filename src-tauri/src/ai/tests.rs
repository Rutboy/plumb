use super::*;
use serde_json::{json, Value};
use std::{
    io::{Read, Write},
    net::TcpListener,
    thread,
};

fn operation() -> Operation {
    Operation {
        id: Uuid::new_v4(),
        instruction: "Improve".into(),
        text: "sample".into(),
    }
}

#[test]
fn ipc_and_budget() {
    for attack in [
        json!({"action":"select","provider":"POLZA"}),
        json!({"action":"select","provider":null,"key":"x"}),
        json!({"action":"save","provider":"OPENAI","key":"x","url":"file:"}),
    ] {
        assert!(serde_json::from_value::<Change>(attack).is_err());
    }
    assert!(serde_json::from_value::<Operation>(
        json!({"id":Uuid::new_v4(),"text":"a","instruction":"b","model":"other"})
    )
    .is_err());
    assert_eq!(transport::budget(398720), Ok(1024));
    assert_eq!(transport::budget(398721), Err(Error::ContextLimit));
    let mut op = operation();
    op.instruction = "x".repeat(32001);
    assert_eq!(
        transport::request(Provider::OpenAI, op),
        Err(Error::InvalidRequest)
    );
}

#[test]
fn editor_profiles() {
    let a = transport::request(Provider::OpenAI, operation()).unwrap();
    let b = transport::request(Provider::OpenRouter, operation()).unwrap();
    assert_eq!(a["model"], "gpt-6-luna");
    assert_eq!(a["store"], false);
    assert_eq!(a["max_output_tokens"], 128000);
    assert_eq!(a["reasoning"], json!({"mode":"pro","effort":"low"}));
    assert_eq!(b["model"], "openai/gpt-6-luna-pro");
    assert_eq!(b["provider"]["allow_fallbacks"], false);
    assert_eq!(b["max_completion_tokens"], 128000);
    assert_eq!(a["instructions"], b["messages"][0]["content"]);
    assert_eq!(a["input"], b["messages"][1]["content"]);
    assert_eq!(
        serde_json::from_str::<Value>(a["input"].as_str().unwrap()).unwrap(),
        json!({"operation_instruction":"Improve","note_text":"sample"})
    );
}

#[tokio::test]
async fn credential_write_failure_keeps_previous_connection() {
    let dir = tempfile::tempdir().unwrap();
    let service = Service::fixture(dir.path());
    let original = Provider::OpenAI;
    let alternate = Provider::OpenRouter;
    {
        let state = service.0.lock().unwrap();
        state
            .vault
            .set("selection", Some(original.account()))
            .unwrap();
        state
            .vault
            .set(original.account(), Some("original-key"))
            .unwrap();
        state
            .vault
            .set(alternate.account(), Some("alternate-key"))
            .unwrap();
    }

    for (entry, change) in [
        (
            "audio-version",
            Change::Select {
                provider: Some(alternate),
            },
        ),
        (
            "selection",
            Change::Select {
                provider: Some(alternate),
            },
        ),
        (
            original.account(),
            Change::Save {
                provider: original,
                key: "replacement-key".into(),
            },
        ),
    ] {
        service.0.lock().unwrap().vault.reject_fixture_write = Some(entry);
        assert!(matches!(
            service.configure(Some(change)).await,
            Err(Error::Credentials)
        ));
        let settings = service.configure(None).await.unwrap();
        assert_eq!(
            serde_json::to_value(settings).unwrap(),
            json!({"provider":original.account(),"hasKey":true})
        );
        let id = service.prepare().unwrap();
        let _stop = service.begin(id).unwrap();
        let (provider, key) = service.credential(id).await.unwrap();
        assert_eq!(provider, original);
        assert_eq!(key.as_str(), "original-key");
        service.cancel(id);
    }
}

#[cfg(any(windows, target_os = "macos"))]
#[tokio::test]
async fn isolated_os_credentials() {
    let _guard = VAULT_TEST.lock().await;
    let dir = tempfile::tempdir().unwrap();
    let resources = tempfile::tempdir().unwrap();
    let service = Service::with_resources(dir.path(), resources.path());
    struct Cleanup(Service);
    impl Drop for Cleanup {
        fn drop(&mut self) {
            if let Ok(state) = self.0 .0.lock() {
                for name in ["selection", "audio-version", "OPENAI", "OPENROUTER"] {
                    let _ = state.vault.set(name, None);
                }
            }
        }
    }
    let _cleanup = Cleanup(service.clone());
    let first = Provider::OpenAI;
    let second = Provider::OpenRouter;
    assert!(service.configure(None).await.unwrap().provider.is_none());
    assert_eq!(
        service
            .generate(
                Operation {
                    id: service.prepare().unwrap(),
                    ..operation()
                },
                |_| Ok(())
            )
            .await,
        Err(Error::ProviderRequired)
    );
    for provider in [first, second] {
        assert!(
            !service
                .configure(Some(Change::Select {
                    provider: Some(provider)
                }))
                .await
                .unwrap()
                .has_key
        );
        assert_eq!(
            service
                .generate(
                    Operation {
                        id: service.prepare().unwrap(),
                        ..operation()
                    },
                    |_| Ok(())
                )
                .await,
            Err(Error::ProviderKeyRequired)
        );
        let key = format!("fixture-{}", provider.account());
        let dto = service
            .configure(Some(Change::Save { provider, key }))
            .await
            .unwrap();
        assert_eq!(
            serde_json::to_value(dto).unwrap(),
            json!({"provider":provider.account(),"hasKey":true})
        );
    }
    let fresh = Service::with_resources(dir.path(), resources.path());
    assert_eq!(fresh.configure(None).await.unwrap().provider, Some(second));
    assert!(fresh
        .configure(Some(Change::Select { provider: None }))
        .await
        .unwrap()
        .provider
        .is_none());
    for provider in [first, second] {
        assert!(
            fresh
                .configure(Some(Change::Select {
                    provider: Some(provider)
                }))
                .await
                .unwrap()
                .has_key
        );
        assert!(fresh
            .0
            .lock()
            .unwrap()
            .vault
            .read(provider.account())
            .unwrap()
            .is_some_and(|s| *s == format!("fixture-{}", provider.account())));
        fresh
            .configure(Some(Change::Save {
                provider,
                key: "replacement".into(),
            }))
            .await
            .unwrap();
        fresh
            .configure(Some(Change::Delete { provider }))
            .await
            .unwrap();
        assert_eq!(
            fresh
                .generate(
                    Operation {
                        id: fresh.prepare().unwrap(),
                        ..operation()
                    },
                    |_| Ok(())
                )
                .await,
            Err(Error::ProviderKeyRequired)
        );
    }
    fresh
        .configure(Some(Change::Select { provider: None }))
        .await
        .unwrap();
    assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 0);
    // Saving a text key rotates the non-secret speech profile version.
    // Only the two opaque UUIDs and the speech preferences may be on disk.
    let speech = resources.path().join("speech");
    assert_eq!(std::fs::read_dir(resources.path()).unwrap().count(), 1);
    assert_eq!(std::fs::read_dir(&speech).unwrap().count(), 1);
    let prefs: serde_json::Value =
        serde_json::from_slice(&std::fs::read(speech.join("preferences.json")).unwrap()).unwrap();
    assert_eq!(prefs.as_object().unwrap().len(), 4);
    assert!(prefs.get("provider").unwrap().is_null());
    assert_eq!(prefs["language"], "auto");
    for field in ["openAiVersion", "openRouterVersion"] {
        assert!(Uuid::parse_str(prefs[field].as_str().unwrap()).is_ok());
    }
}

async fn mock(provider: Provider, replies: Vec<(u16, &'static str)>) -> (Result<()>, String) {
    let socket = TcpListener::bind("127.0.0.1:0").unwrap();
    let address = socket.local_addr().unwrap();
    let handle = thread::spawn(move || {
        for (status, body) in replies {
            socket.set_nonblocking(true).unwrap();
            let start = std::time::Instant::now();
            let mut client = loop {
                if let Ok((client, _)) = socket.accept() {
                    break client;
                }
                assert!(
                    start.elapsed() < Duration::from_secs(6),
                    "missing mock submission"
                );
                thread::sleep(Duration::from_millis(5));
            };
            client.set_nonblocking(false).unwrap();
            client
                .set_read_timeout(Some(Duration::from_secs(5)))
                .unwrap();
            let mut buf = [0; 4096];
            let n = client.read(&mut buf).unwrap();
            assert!(String::from_utf8_lossy(&buf[..n]).starts_with("POST /editor "));
            let mime = if body.starts_with('{') {
                "application/json"
            } else {
                "text/event-stream"
            };
            write!(client,"HTTP/1.1 {status} test\r\nConnection: close\r\nContent-Type: {mime}\r\nContent-Length: {}\r\n\r\n{body}",body.len()).unwrap();
        }
    });
    let request = reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .unwrap()
        .post(format!("http://{address}/editor"))
        .json(&json!({}));
    let mut text = String::new();
    let result = transport::submit(
        request,
        provider,
        "synthetic",
        |s| {
            text.push_str(s);
            Ok(())
        },
        || std::future::ready(Ok(())),
    )
    .await;
    handle.join().unwrap();
    (result, text)
}

#[tokio::test]
async fn terminal_contracts_and_retry() {
    use Provider::*;
    let open="data: {\"type\":\"response.output_text.delta\",\r\ndata: \"delta\":\"Текст\"}\r\n\r\ndata: {\"type\":\"response.completed\",\"response\":{\"status\":\"completed\"}}\n\n";
    let router = "data: {\"choices\":[{\"delta\":{\"content\":\"Answer\"}}]}\n\ndata: [DONE]\n\n";
    assert_eq!(
        mock(OpenAI, vec![(429, "{}"), (200, open)]).await,
        (Ok(()), "Текст".into())
    );
    assert_eq!(
        mock(OpenRouter, vec![(200, router)]).await,
        (Ok(()), "Answer".into())
    );
    assert_eq!(
        mock(
            OpenRouter,
            vec![(
                200,
                "data: {\"choices\":[{\"delta\":{\"content\":\"part\"}}]}\n\n"
            )]
        )
        .await,
        (Err(Error::InvalidResponse), "part".into())
    );
    // The first complete delta was delivered, but a truncated terminal
    // frame cannot promote that preview to a reviewable result.
    assert_eq!(
        mock(OpenAI, vec![(200, open.trim_end())]).await,
        (Err(Error::InvalidResponse), "Текст".into())
    );
    for (status,data,failure) in [
        (200,router,Error::InvalidResponse),(401,"synthetic",Error::Auth),(402,"",Error::PaymentRequired),
        (429,r#"{"error":{"code":"insufficient_quota"}}"#,Error::PaymentRequired),
        (400,r#"{"error":{"code":"context_length_exceeded"}}"#,Error::ContextLimit),
        (504,"",Error::Timeout),(500,"",Error::Unavailable),(404,"",Error::ModelUnavailable),
        (200,"data: {\"type\":\"response.output_text.delta\",\"delta\":\"syn\"}\n\ndata: {\"type\":\"response.output_text.delta\",\"delta\":\"thetic\"}\n\n",Error::InvalidResponse),
        (200,"data: {\"type\":\"response.incomplete\",\"response\":{\"incomplete_details\":{\"reason\":\"max_output_tokens\"}}}\n\n",Error::OutputLimit)
    ] {
        assert_eq!(mock(OpenAI,vec![(status,data)]).await,(Err(failure),String::new()));
    }
}

#[tokio::test]
async fn retired_tickets_never_start_delivery() {
    let dir = tempfile::tempdir().unwrap();
    let service = Service::new(dir.path());
    let id = service.prepare().unwrap();
    service.cancel(id);
    assert_eq!(
        service
            .generate(Operation { id, ..operation() }, |_| Ok(()))
            .await,
        Err(Error::Cancelled)
    );
    let id = service.prepare().unwrap();
    let _next = service.prepare().unwrap();
    assert_eq!(
        service
            .generate(Operation { id, ..operation() }, |_| Ok(()))
            .await,
        Err(Error::Cancelled)
    );
}

#[tokio::test]
async fn cancellation_drops_pending_work_and_prevents_reuse() {
    let dir = tempfile::tempdir().unwrap();
    let service = Service::new(dir.path());
    let id = Uuid::new_v4();
    let (cancel, stop) = oneshot::channel();
    service.0.lock().unwrap().active = Some(Active {
        id,
        speech: false,
        cancel,
    });
    service.cancel(Uuid::new_v4());
    assert_eq!(service.prepare(), Err(Error::Busy));
    service.cancel(id);
    assert!(stop.await.is_ok());
    assert_eq!(service.credential(id).await.err(), Some(Error::Cancelled));
}

#[tokio::test]
async fn json_and_stream_errors() {
    use Provider::*;
    for (provider, body, result) in [
        (
            OpenAI,
            r#"{"status":"completed","output":[{"type":"message","role":"assistant","status":"completed","content":[{"type":"output_text","text":"done"}]}]}"#,
            Ok(()),
        ),
        (
            OpenRouter,
            r#"{"choices":[{"finish_reason":"stop","message":{"content":"done"}}]}"#,
            Ok(()),
        ),
        (
            OpenRouter,
            r#"{"choices":[{"finish_reason":"length","message":{"content":"bad"}}]}"#,
            Err(Error::OutputLimit),
        ),
        (
            OpenAI,
            "data: {\"type\":\"response.refusal.delta\"}\n\n",
            Err(Error::InvalidResponse),
        ),
        (
            OpenAI,
            "data: {\"type\":\"response.output_text.done\"}\n\n",
            Err(Error::InvalidResponse),
        ),
        (
            OpenRouter,
            "data: {\"error\":{\"code\":402}}\n\n",
            Err(Error::PaymentRequired),
        ),
        (OpenRouter, "data: [DONE]\n\n", Err(Error::InvalidResponse)),
        (
            OpenRouter,
            "data: not-json\n\n",
            Err(Error::InvalidResponse),
        ),
    ] {
        let (status, text) = mock(provider, vec![(200, body)]).await;
        assert_eq!(status, result);
        assert_eq!(text, if status.is_ok() { "done" } else { "" });
    }
}

#[tokio::test]
async fn deadline_and_cancellation_stop_waiting() {
    let (cancel, stop) = oneshot::channel();
    assert_eq!(
        run_until_stopped(std::future::pending(), stop, Duration::from_millis(5)).await,
        Err(Error::Timeout)
    );
    drop(cancel);
    let (cancel, stop) = oneshot::channel();
    cancel.send(()).unwrap();
    assert_eq!(
        run_until_stopped(std::future::ready(Ok(())), stop, Duration::from_secs(1)).await,
        Err(Error::Cancelled)
    );
}

#[test]
fn sealed_https_transport_and_secret_redaction() {
    for (provider, url) in [
        (Provider::OpenAI, "https://api.openai.com/v1/responses"),
        (
            Provider::OpenRouter,
            "https://openrouter.ai/api/v1/chat/completions",
        ),
    ] {
        let marker = Uuid::new_v4().to_string();
        let body = transport::request(provider, operation()).unwrap();
        let request = transport::editor_request(provider, &marker, &body)
            .unwrap()
            .build()
            .unwrap();
        assert_eq!(request.url().as_str(), url);
        assert!(request.headers()["authorization"].is_sensitive());
        assert!(!format!("{request:?}").contains(&marker));
        assert!(!body.to_string().contains(&marker));
    }
}

#[tokio::test]
async fn speech_profiles_have_distinct_transports_and_bounded_completion() {
    for provider in [Provider::OpenAI, Provider::OpenRouter] {
        let request = speech::request(provider, "synthetic", b"audio")
            .unwrap()
            .build()
            .unwrap();
        let bytes = request.body().unwrap().as_bytes().unwrap();
        assert!(request.url().path().ends_with("/audio/transcriptions"));
        match provider {
            Provider::OpenAI => {
                assert_eq!(request.url().host_str(), Some("api.openai.com"));
                let body = std::str::from_utf8(bytes).unwrap();
                assert!(body.contains("name=\"file\"; filename=\"audio.wav\""));
                assert!(body.contains("\r\n\r\ngpt-transcribe\r\n"));
            }
            Provider::OpenRouter => {
                assert_eq!(request.url().host_str(), Some("openrouter.ai"));
                let data: Value = serde_json::from_slice(bytes).unwrap();
                assert_eq!(data["model"], "openai/gpt-transcribe");
                assert_eq!(data["provider"]["allow_fallbacks"], false);
                assert_eq!(
                    data["input_audio"],
                    json!({"data":"YXVkaW8=","format":"wav"})
                );
            }
        }
        for (body, expected) in [
            (
                r#"{"text":" Привет\n  мир! ","languages":["ru"]}"#,
                Ok("Привет мир!".to_owned()),
            ),
            (r#"{"text":"synthetic"}"#, Err(Error::InvalidResponse)),
            ("{}", Err(Error::InvalidResponse)),
        ] {
            let socket = TcpListener::bind("127.0.0.1:0").unwrap();
            let address = socket.local_addr().unwrap();
            let server = thread::spawn(move || {
                let (mut client, _) = socket.accept().unwrap();
                let mut buf = [0; 4096];
                assert!(client.read(&mut buf).unwrap() > 0);
                write!(
                    client,
                    "HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{body}",
                    body.len()
                )
                .unwrap();
            });
            let mock = reqwest::Client::builder()
                .no_proxy()
                .build()
                .unwrap()
                .post(format!("http://{address}/audio/transcriptions"))
                .body(bytes.to_vec());
            assert_eq!(speech::submit(mock, "synthetic").await, expected);
            server.join().unwrap();
        }
    }
}
