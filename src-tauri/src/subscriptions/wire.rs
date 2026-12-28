//! No fixture keys in the repository or system trust store. Only the test
//! task can resolve fixture.example.test via the OS localhost resolver.
use super::*;
use std::{
    io::{Read, Write},
    net::TcpListener,
    path::Path,
    process::Command,
};
use tokio_native_tls::native_tls::{Certificate, Identity, TlsAcceptor};
pub(super) fn fixture(
    replies: Vec<(u16, String, String)>,
) -> (String, Certificate, std::thread::JoinHandle<Vec<String>>) {
    server(replies, "fixture.example.test")
}
fn server(
    replies: Vec<(u16, String, String)>,
    certificate_host: &str,
) -> (String, Certificate, std::thread::JoinHandle<Vec<String>>) {
    scripted(replies, certificate_host, |_, reply| reply)
}
type Reply = (u16, String, String);
pub(super) fn scripted(
    replies: Vec<Reply>,
    certificate_host: &str,
    mut respond: impl FnMut(&str, Reply) -> Reply + Send + 'static,
) -> (String, Certificate, std::thread::JoinHandle<Vec<String>>) {
    let dir = tempfile::tempdir().unwrap();
    let openssl = if cfg!(windows) && Path::new("C:/Program Files/Git/usr/bin/openssl.exe").exists()
    {
        "C:/Program Files/Git/usr/bin/openssl.exe"
    } else {
        "openssl"
    };
    let run = |args: &str| {
        let r = Command::new(openssl)
            .current_dir(dir.path())
            .args(args.split_whitespace())
            .output()
            .unwrap();
        assert!(r.status.success(), "{}", String::from_utf8_lossy(&r.stderr));
    };
    std::fs::write(dir.path().join("ca.cnf"),"[req]\ndistinguished_name=dn\nx509_extensions=ext\n[dn]\n[ext]\nbasicConstraints=critical,CA:TRUE\n").unwrap();
    run("req -new -newkey rsa:2048 -nodes -x509 -subj /CN=PlumbFixture -days 1 -keyout ca.key -out ca.pem -config ca.cnf");
    run(&format!("req -new -newkey rsa:2048 -nodes -subj /CN={certificate_host} -keyout leaf.key -out leaf.csr"));
    std::fs::write(
        dir.path().join("extensions"),
        format!("subjectAltName=DNS:{certificate_host}\nextendedKeyUsage=serverAuth\n"),
    )
    .unwrap();
    run("x509 -req -in leaf.csr -CA ca.pem -CAkey ca.key -CAcreateserial -days 1 -extfile extensions -out leaf.pem");
    run("pkcs12 -export -in leaf.pem -inkey leaf.key -out test.p12 -passout pass:test");
    let root = Certificate::from_pem(&std::fs::read(dir.path().join("ca.pem")).unwrap()).unwrap();
    let accept = TlsAcceptor::new(
        Identity::from_pkcs12(&std::fs::read(dir.path().join("test.p12")).unwrap(), "test")
            .unwrap(),
    )
    .unwrap();
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!(
        "https://fixture.example.test:{}/",
        listener.local_addr().unwrap().port()
    );
    let thread = std::thread::spawn(move || {
        let mut requests = vec![];
        for (code, headers, body) in replies {
            let stream = listener.accept().unwrap().0;
            stream
                .set_read_timeout(Some(Duration::from_secs(5)))
                .unwrap();
            if code == 1 {
                if let Ok(mut tls) = accept.accept(stream) {
                    let mut data = [0; 512];
                    assert_eq!(
                        tls.read(&mut data).unwrap_or_default(),
                        0,
                        "unexpected HTTP data before peer verification"
                    );
                }
                continue;
            }
            let mut tls = accept.accept(stream).unwrap();
            let mut data = vec![];
            loop {
                let mut buf = [0; 4096];
                let n = tls.read(&mut buf).unwrap();
                assert!(n > 0);
                data.extend_from_slice(&buf[..n]);
                let raw = String::from_utf8_lossy(&data);
                if let Some((head, body)) = raw.split_once("\r\n\r\n") {
                    let length = head
                        .lines()
                        .find_map(|s| {
                            s.to_lowercase()
                                .strip_prefix("content-length: ")?
                                .parse::<usize>()
                                .ok()
                        })
                        .unwrap_or_default();
                    if body.len() >= length {
                        requests.push(raw.into_owned());
                        break;
                    }
                }
            }
            let (code, headers, body) = respond(requests.last().unwrap(), (code, headers, body));
            if code == 2 {
                continue;
            }
            if code == 0 {
                std::thread::sleep(Duration::from_secs(11));
                continue;
            }
            let reply=format!("HTTP/1.1 {code} Test\r\nConnection: close\r\n{headers}Content-Length: {}\r\n\r\n{body}",body.len());
            tls.write_all(reply.as_bytes()).unwrap();
        }
        requests
    });
    (url, root, thread)
}
pub(super) fn library(root: &Path) -> (AppState, String) {
    let mut store = crate::Store::open(root.join("library")).unwrap();
    let ws = store.bootstrap("en").unwrap()["workspaces"][0]["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let state = AppState {
        store: std::sync::OnceLock::from(std::sync::Mutex::new(store)),
        audio: Default::default(),
        close_guard: Default::default(),
        calendar_routes: Default::default(),
        dropped_files: Default::default(),
    };
    (state, ws)
}
#[tokio::test]
async fn feed_over_verified_tls() {
    let _guard = crate::ai::VAULT_TEST.lock().await;
    let dir = tempfile::tempdir().unwrap();
    let (state, ws) = library(dir.path());
    check_feed(&state, &ws).await;
}
pub(super) async fn check_feed(state: &AppState, ws: &str) {
    let body="BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:one\r\nDTSTART;VALUE=DATE:20260611\r\nSUMMARY:First\r\nEND:VEVENT\r\nEND:VCALENDAR";
    let (url, root, server) = fixture(vec![
        (200, "ETag: v1\r\n".into(), body.into()),
        (304, String::new(), String::new()),
        (
            200,
            String::new(),
            body.replace("VERSION:2.0", "VERSION:2.0\r\nMETHOD:CANCEL"),
        ),
        (200, String::new(), body.replace("First", "Changed")),
        (401, String::new(), String::new()),
        (403, String::new(), String::new()),
        (404, String::new(), String::new()),
        (429, "Retry-After: 240\r\n".into(), String::new()),
        (503, "Retry-After: 240\r\n".into(), String::new()),
        (
            302,
            "Location: https://example.test/other\r\n".into(),
            String::new(),
        ),
        (0, String::new(), String::new()),
    ]);
    let id = uuid::Uuid::new_v4().to_string();
    let store = vault(state).unwrap();
    struct Cleanup<'a>(&'a AppState, &'a Vault);
    impl Drop for Cleanup<'_> {
        fn drop(&mut self) {
            let _ = self.1.set("fingerprint-v1", None);
            if let Ok(s) = self.0.store() {
                if let Ok(mut stmt) = s.db.prepare("SELECT handle FROM ics_credentials") {
                    if let Ok(handles) = stmt.query_map([], |r| r.get::<_, String>(0)) {
                        for h in handles.flatten() {
                            let _ = erase(self.1, &h);
                        }
                    }
                }
            }
        }
    }
    let _cleanup = Cleanup(state, &store);
    transport::TEST_ROOT
        .scope(root, async {
            let url = format!("{url}private/feed?token=synthetic");
            stage(state, ws, &id, &url, "UTC", None).await.unwrap();
            let status = advance(state, ws, &id, false).await.unwrap();
            assert_eq!(status["state"], "ready", "{:?}", status["problem"]);
            ics::request(
                &mut state.store().unwrap().db,
                ws,
                ics::Request::Confirm {
                    id: id.clone(),
                    destination: ics::Destination::New {
                        name: "Wire".into(),
                        space_ids: vec![ws.to_owned()],
                        color: "blue".into(),
                    },
                },
            )
            .unwrap();
            assert_eq!(
                advance(state, ws, &id, true).await.unwrap()["state"],
                "completed"
            );
            let event = || {
                state.store().unwrap().snapshot(ws).unwrap()["events"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .find(|row| matches!(row["title"].as_str(), Some("First" | "Changed")))
                    .unwrap()
                    .clone()
            };
            let first = event();
            assert_eq!(first["title"], "First");
            let poll = || {
                let s = state.store().unwrap();
                s.db.execute("UPDATE ics_subscriptions SET next_poll=0", [])
                    .unwrap();
                db::due(&s.db).unwrap().unwrap()
            };
            let p = poll();
            assert_ne!(p.fingerprint, digest(&url));
            assert!(stage(
                state,
                ws,
                &uuid::Uuid::new_v4().to_string(),
                &url,
                "UTC",
                None
            )
            .await
            .is_err());
            update(state, &p).await.unwrap();
            assert_eq!(poll().generation, 1);
            assert_eq!(update(state, &p).await, Err(INVALID));
            assert_eq!(poll().generation, 1);
            assert_eq!(first, event());
            update(state, &p).await.unwrap();
            assert_eq!(event()["id"], first["id"]);
            assert_eq!(event()["title"], "Changed");
            for error in [
                ("access", 0),
                ("access", 0),
                ("access", 0),
                ("retry", 240),
                ("retry", 240),
                ("network", 0),
                ("timeout", 0),
            ] {
                assert_eq!(update(state, &poll()).await, Err(error));
                assert_eq!(poll().generation, 2);
            }
            erase(&store, &p.handle).unwrap();
            store.set("fingerprint-v1", None).unwrap();
        })
        .await;
    let requests = server.join().unwrap();
    assert!(requests[1].to_lowercase().contains("if-none-match: v1"));
}

#[tokio::test]
async fn upgrade_legacy_url_in_place() {
    let _guard = crate::ai::VAULT_TEST.lock().await;
    let dir = tempfile::tempdir().unwrap();
    let folder = dir.path().join("library");
    std::fs::create_dir(&folder).unwrap();
    let db = rusqlite::Connection::open(folder.join("plumb.sqlite3")).unwrap();
    for sql in &crate::store::MIGRATIONS[..22] {
        db.execute_batch(sql).unwrap()
    }
    db.pragma_update(None, "user_version", 22).unwrap();
    let id = || uuid::Uuid::new_v4().to_string();
    let (ws, cal, handle, job) = (id(), id(), id(), id());
    let raw = "https://example.test/legacy";
    let legacy = digest(raw);
    db.execute("INSERT INTO workspaces VALUES(?,'Work')", [&ws])
        .unwrap();
    db.execute(
        "INSERT INTO calendars(id,workspace_id,name) VALUES(?,?,'Feed')",
        [&cal, &ws],
    )
    .unwrap();
    db.execute("INSERT INTO ics_credentials VALUES(?)", [&handle])
        .unwrap();
    db.execute("INSERT INTO ics_subscriptions(calendar_id,fingerprint,handle,zone,revision,generation,last_success,next_poll) VALUES(?,?,?,'UTC',3,4,0,0)",[&cal,&legacy,&handle]).unwrap();
    db.execute("INSERT INTO calendar_imports(id,workspace,fingerprint,filename,zone,state,source) VALUES(?,?,?,'','UTC','queued','{}')",[&job,&ws,&legacy]).unwrap();
    db.execute("INSERT INTO calendar_imports(id,workspace,fingerprint,filename,zone,state) VALUES(?,?,?,'','UTC','completed')",[&id(),&ws,&legacy]).unwrap();
    drop(db);
    let vault = Vault::scoped(&folder, "ICS");
    save(&vault, &handle, raw).unwrap();
    let (state, _) = library(dir.path());
    assert_eq!(
        ics::status(&state.store().unwrap().db, &ws, Some(&job)).unwrap()["state"],
        "failed"
    );
    assert!(stage(&state, &ws, &id(), raw, "UTC", None).await.is_err());
    let p = db::due(&state.store().unwrap().db).unwrap().unwrap();
    assert_eq!(p.cal, cal);
    assert_eq!(p.generation, 4);
    assert_ne!(p.fingerprint, legacy);
    assert!(!state
        .store()
        .unwrap()
        .db
        .prepare("SELECT 1 FROM calendar_imports WHERE fingerprint=?")
        .unwrap()
        .exists([&legacy])
        .unwrap());
    assert!(url(&state, &p.handle, &p.fingerprint).await.is_ok());
    erase(&vault, &handle).unwrap();
    vault.set("fingerprint-v1", None).unwrap();
}

#[tokio::test]
async fn reject_wrong_hostname_before_authorization() {
    let (url, root, thread) = server(
        vec![(1, String::new(), String::new())],
        "wrong.example.test",
    );
    let url = dav::server(&url).unwrap();
    let request = transport::send(
        &url,
        transport::Read::Properties("Basic synthetic", false, String::new()),
        || true,
    );
    let result = transport::TEST_ROOT.scope(root, request).await;
    assert_eq!(result.err(), Some(transport::NETWORK));
    assert!(thread.join().unwrap().is_empty());
}
