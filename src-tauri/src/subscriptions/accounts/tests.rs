use super::*;
const START: &str = r#"<d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">"#;
fn response(href: &str, props: &str) -> String {
    format!("<d:response><d:href>{href}</d:href><d:propstat><d:prop>{props}</d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>")
}
fn xml(data: &str) -> String {
    format!("{START}{data}</d:multistatus>")
}
fn event(href: &str, tag: &str) -> String {
    response(href,&format!("<d:getetag>{tag}</d:getetag><c:calendar-data>BEGIN:VCALENDAR\nVERSION:2.0\nBEGIN:VEVENT\nUID:a\nDTSTART:20260611T120000Z\nSUMMARY:Test\nEND:VEVENT\nEND:VCALENDAR</c:calendar-data>"))
}
fn secret() -> Secret {
    Secret {
        provider: "CALDAV".into(),
        login: "me@example.test".into(),
        password: "synthetic-pass".into(),
        server: "https://example.test/".into(),
    }
}
#[test]
fn authoritative_report() {
    let base = dav::server("https://example.test/c/").unwrap();
    let read = |s: &str| parse(s, &base, "2026-06-01", "2026-07-01", &secret());
    assert!(read(&xml("")).unwrap().is_empty());
    let first = event("/c/x", "W/\"weak\"");
    let rows = read(&xml(&format!("{first}{first}"))).unwrap();
    let mut short = secret();
    short.password = "dav".into();
    assert!(parse(&xml(&first), &base, "2026-06-01", "2026-07-01", &short).is_ok());
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].etag.as_deref(), Some("W/\"weak\""));
    assert_eq!(rows[0].rows.len(), 1);
    for bad in [
        xml("unexpected"),
        xml("<d:error/>"),
        xml("<d:response/>"),
        xml(&first.replace("200 OK", "404 Not Found")),
        xml(&first.replace("UID:a", "SUMMARY:Bad")),
        xml(&first.replace("END:VEVENT", "")),
        xml(&format!("{first}{}", event("/c/x", "v2"))),
        xml(&format!("{first}{}", event("/c/y", "v2"))),
        xml(&event("/else/x", "v2")),
        xml(&event("https://other.example.test/c/x", "v2")),
        format!("<!DOCTYPE a>{}", xml("")),
    ] {
        assert!(read(&bad).is_err());
    }
    let optional=first.replace("<d:getetag>W/\"weak\"</d:getetag>","").replace("</d:response>","<d:propstat><d:prop><d:getetag/></d:prop><d:status>HTTP/1.1 404 Missing</d:status></d:propstat></d:response>");
    assert_eq!(read(&xml(&optional)).unwrap()[0].etag, None);
    assert!(read(&xml(&first.replace(
        "SUMMARY:Test",
        "ATTENDEE;PARTSTAT=DECLINED:mailto:me@example.test"
    )))
    .unwrap()[0]
        .rows
        .is_empty());
}
#[test]
fn server_policy() {
    for s in [
        "https://a.example/../c",
        "http://a.example/",
        "https://user@a.example",
        "https://a.example/%2e%2e/a",
        "https://a.example/%252f",
        "https://a.example/%5C",
        "https://a.example/?x",
        "https://a.example/#a",
        "https://localhost/",
    ] {
        assert!(dav::server(s).is_err())
    }
    let mut s = secret();
    s.provider = "YANDEX".into();
    assert!(s.url().is_err());
}
#[cfg(any(windows, target_os = "macos"))]
#[tokio::test]
async fn discovery_over_tls() {
    use crate::subscriptions::wire;
    let dir = tempfile::tempdir().unwrap();
    let (state, ws) = wire::library(dir.path());
    check_discovery(&state, &ws, None).await;
}
#[cfg(any(windows, target_os = "macos"))]
async fn check_discovery(
    state: &AppState,
    ws: &str,
    export: Option<tokio::sync::oneshot::Receiver<()>>,
) {
    use crate::subscriptions::{transport, wire};
    // Even task-local credentials share the process-wide GENERIC_CONNECT lock.
    let _guard = crate::ai::VAULT_TEST.lock().await;
    let _cleanup = Cleanup(state);
    let prop="<d:resourcetype><c:calendar/></d:resourcetype><d:displayname>Shared</d:displayname><c:supported-calendar-component-set><c:comp name=\"VEVENT\"/></c:supported-calendar-component-set><d:current-user-privilege-set><d:privilege><d:all/></d:privilege></d:current-user-privilege-set>";
    let discovery = || {
        vec![(207,String::new(),xml(&response("/","<d:current-user-principal><d:href>/u%40domain/</d:href></d:current-user-principal>"))),(207,String::new(),xml(&response("/u@domain","<c:calendar-home-set><d:href>/home/</d:href></c:calendar-home-set>"))),(207,String::new(),xml(&(response("/home/a/",prop)+&response("/home/b/",prop))))]
    };
    let mut replies = discovery();
    replies.extend(discovery());
    replies.push((207, String::new(), xml(&event("x.ics", "raw"))));
    replies.push((401, String::new(), String::new()));
    let (server, root, thread) = wire::fixture(replies);
    let run = async {
        let mut s = secret();
        s.server = server.clone();
        connect(state, ws, s, None).await.unwrap();
        state
            .store()
            .unwrap()
            .db
            .execute("UPDATE dav_accounts SET catalog_due=0", [])
            .unwrap();
        assert!(step(state, "CALDAV").await.unwrap());
        let mut poll = db::due(&state.store().unwrap().db, "CALDAV")
            .unwrap()
            .unwrap();
        assert_eq!(
            state.store().unwrap().snapshot(ws).unwrap()["calendars"]
                .as_array()
                .unwrap()
                .iter()
                .filter(|v| v["dav"].is_object())
                .count(),
            2
        );
        poll.from = "2026-06-01".into();
        poll.to = "2026-07-01".into();
        state.store().unwrap().db.execute("INSERT INTO dav_windows(calendar_id,first,until_day) VALUES(?,'2026-06-01','2026-07-01')",[&poll.cal]).unwrap();
        sync(state, "CALDAV", &poll).await.unwrap();
        assert!(state.store().unwrap().snapshot(ws).unwrap()["events"]
            .as_array()
            .unwrap()
            .iter()
            .any(|e| e["title"] == "Test"));
        if let Some(ready) = export {
            ready.await.unwrap();
            let path = std::env::var_os("PLUMB_WIRE_EXPORT").unwrap();
            state
                .store()
                .unwrap()
                .backup(std::path::Path::new(&path))
                .unwrap();
        }
        let mut s = secret();
        s.server = server;
        assert_eq!(
            connect(state, ws, s, Some(&poll.revision)).await,
            Err(("revoked", 0))
        );
        assert!(read(&vault(state).unwrap(), &poll.handle).is_ok());
        db::change(
            &mut state.store().unwrap().db,
            "CALDAV",
            &poll.revision,
            None,
        )
        .unwrap();
        collect(state).unwrap();
        assert!(read(&vault(state).unwrap(), &poll.handle).is_err());
    };
    transport::TEST_ROOT.scope(root, run).await;
    let requests = thread.join().unwrap();
    let auth = secret().auth();
    assert!(requests.iter().all(|r| r.contains(auth.as_str())));
    assert_eq!(
        requests.iter().filter(|s| s.starts_with("REPORT ")).count(),
        1
    );
    assert!(requests[6].contains("20260530T220000Z") && requests[6].contains("20260702T020000Z"));
}

#[cfg(windows)]
#[tokio::test]
#[ignore = "invoked by the disposable Windows --calendar-wire smoke"]
async fn export_wire_snapshot() {
    let dir = tempfile::tempdir().unwrap();
    let (state, ws) = crate::subscriptions::wire::library(dir.path());
    let (done, ready) = tokio::sync::oneshot::channel();
    let feed = async {
        crate::subscriptions::wire::check_feed(&state, &ws).await;
        done.send(()).unwrap();
    };
    tokio::join!(feed, check_discovery(&state, &ws, Some(ready)));
}

#[cfg(any(windows, target_os = "macos"))]
#[test]
fn isolated_caldav_credentials() {
    if let (Ok(root), Ok(handle)) = (
        std::env::var("PLUMB_TEST_DAV_ROOT"),
        std::env::var("PLUMB_TEST_DAV_HANDLE"),
    ) {
        let vault = Vault::scoped(std::path::Path::new(&root), "CalDAV");
        assert!(read(&vault, &handle).unwrap().password == "replacement");
        return;
    }
    let _guard = crate::ai::VAULT_TEST.blocking_lock();
    let dir = tempfile::tempdir().unwrap();
    let (state, _) = crate::subscriptions::wire::library(dir.path());
    let store = vault(&state).unwrap();
    let root = state.store().unwrap().root.clone();
    let first = uuid::Uuid::new_v4().to_string();
    let next = uuid::Uuid::new_v4().to_string();
    let mut s = secret();
    struct Cleanup<'a>(&'a Vault, &'a str, &'a str);
    impl Drop for Cleanup<'_> {
        fn drop(&mut self) {
            let _ = erase(self.0, self.1);
            let _ = erase(self.0, self.2);
        }
    }
    let _cleanup = Cleanup(&store, &first, &next);
    // Exercise a real torn write even on machines without enough space for
    // the second chunk. The uncommitted handle must never authorize a read.
    s.password = "s".repeat(3000);
    let bytes = serde_json::to_vec(&s).unwrap();
    store
        .entry(&format!("{first}.0"))
        .unwrap()
        .set_secret(&bytes[..2048])
        .unwrap();
    assert!(read(&store, &first).is_err());
    erase(&store, &first).unwrap();
    s.password = "initial".into();
    for h in [&first, &next] {
        state
            .store()
            .unwrap()
            .db
            .execute("INSERT INTO dav_credentials VALUES(?)", [h])
            .unwrap();
    }
    write(&store, &first, &s).unwrap();
    assert!(read(&store, &first).unwrap().password == s.password);
    s.password = "replacement".into();
    write(&store, &next, &s).unwrap();
    for other in [
        Vault::scoped(&root, "ICS"),
        Vault::scoped(&root, "AI"),
        Vault::scoped(dir.path(), "CalDAV"),
    ] {
        assert!(read(&other, &next).is_err())
    }
    let child = std::process::Command::new(std::env::current_exe().unwrap())
        .args([
            "--exact",
            "subscriptions::accounts::tests::isolated_caldav_credentials",
        ])
        .env("PLUMB_TEST_DAV_ROOT", &root)
        .env("PLUMB_TEST_DAV_HANDLE", &next)
        .status()
        .unwrap();
    assert!(child.success());
    erase(&store, &first).unwrap();
    assert!(read(&store, &first).is_err());
    assert!(read(&store, &next).is_ok());
    drop(state);
    let (reopened, _) = crate::subscriptions::wire::library(dir.path());
    collect(&reopened).unwrap();
    assert!(read(&store, &first).is_err() && read(&store, &next).is_err());
    assert_eq!(
        reopened
            .store()
            .unwrap()
            .db
            .query_row("SELECT count(*) FROM dav_credentials", [], |r| r
                .get::<_, i64>(0))
            .unwrap(),
        0
    );
}

#[test]
fn bounded_recurrence_padding_and_resource_errors() {
    let base = dav::server("https://example.test/c/").unwrap();
    let body="BEGIN:VCALENDAR\nVERSION:2.0\nBEGIN:VEVENT\nUID:a\nDTSTART:20260611T120000Z\nRRULE:FREQ=DAILY;COUNT=4\nEXDATE:20260612T120000Z\nEND:VEVENT\nBEGIN:VEVENT\nUID:a\nRECURRENCE-ID:20260613T120000Z\nDTSTART:20260614T110000Z\nEND:VEVENT\nEND:VCALENDAR";
    let input = xml(&response(
        "a.ics",
        &format!("<c:calendar-data>{body}</c:calendar-data>"),
    ));
    let read = |s: &str| parse(s, &base, "2026-06-11", "2026-06-14", &secret());
    assert_eq!(read(&input).unwrap()[0].rows.len(), 1);
    let moved = parse(&input, &base, "2026-06-14", "2026-06-15", &secret()).unwrap();
    assert_eq!(moved[0].rows.len(), 2);
    assert_ne!(
        moved[0].rows[0]["sourceInstanceId"],
        moved[0].rows[1]["sourceInstanceId"]
    );
    assert!(read(&input.replace("COUNT=4", "COUNT=0")).is_err());
    assert!(read(&input.replace("END:VEVENT", "SUMMARY:synthetic-pass\nEND:VEVENT")).is_err());
    assert!(read(&xml(&event("a.ics", "synthetic-pass"))).is_err());
}

#[cfg(any(windows, target_os = "macos"))]
#[tokio::test]
async fn direct_collection_refresh_and_snapshot_privacy() {
    use crate::subscriptions::{transport, wire};
    let _guard = crate::ai::VAULT_TEST.lock().await;
    let dir = tempfile::tempdir().unwrap();
    let (state, ws) = wire::library(dir.path());
    let path = "/synthetic-private-collection/";
    let properties = xml(&response(
        path,
        r#"<d:resourcetype><c:calendar/></d:resourcetype><d:displayname>Fixture</d:displayname><c:supported-calendar-component-set><c:comp name="VEVENT"/></c:supported-calendar-component-set><d:current-user-privilege-set><d:privilege><d:read/></d:privilege><d:privilege><d:write-content/></d:privilege></d:current-user-privilege-set>"#,
    ));
    let before = xml(&event("before.ics", "W/\"weak\"")).replace("20260611", "21010712");
    let after = before
        .replace("before.ics", "after.ics")
        .replace("SUMMARY:Test", "SUMMARY:Restored");
    let mut replies = vec![(207, String::new(), properties.clone())];
    for report in [
        xml(""),
        xml(""),
        before.clone(),
        before.replace("END:VEVENT", ""),
        before.replace("SUMMARY:Test", "STATUS:CANCELLED"),
        after,
    ] {
        replies.push((207, String::new(), report));
    }
    let (url, root, server) = wire::fixture(replies);
    let run = async {
        let mut input = secret();
        input.server = format!("{}{path}", url.trim_end_matches('/'));
        connect(&state, &ws, input, None).await.unwrap();
        let next = || {
            db::due(&state.store().unwrap().db, "CALDAV")
                .unwrap()
                .unwrap()
        };
        for _ in 0..2 {
            sync(&state, "CALDAV", &next()).await.unwrap();
        }
        let far =
            || db::range(&state.store().unwrap().db, &ws, "2101-07-12", "2101-07-13").unwrap();
        assert!(!far());
        let requested = next();
        assert_eq!(requested.from, "2101-06-30");
        sync(&state, "CALDAV", &requested).await.unwrap();
        assert!(far());
        let events = || state.store().unwrap().snapshot(&ws).unwrap()["events"].clone();
        let saved = events();
        assert_eq!(saved[0]["title"], "Test");
        {
            let store = state.store().unwrap();
            let capabilities: String = store
                .db
                .query_row("SELECT capabilities FROM dav_calendars", [], |r| r.get(0))
                .unwrap();
            let caps: Value = serde_json::from_str(&capabilities).unwrap();
            assert_eq!(
                caps,
                json!({"known":true,"read":true,"vevent":true,"create":false,"update":true,"delete":false})
            );
            assert_eq!(
                store
                    .db
                    .query_row("SELECT etag FROM dav_resources", [], |r| r
                        .get::<_, String>(0))
                    .unwrap(),
                "W/\"weak\""
            );
        }
        let expire = || {
            state
                .store()
                .unwrap()
                .db
                .execute(
                    "UPDATE dav_windows SET confirmed=unixepoch()-301 WHERE first=?",
                    [&requested.from],
                )
                .unwrap();
            assert!(!far());
            next()
        };
        let stale = expire();
        assert_eq!(sync(&state, "CALDAV", &stale).await, Err(INVALID));
        assert_eq!(events(), saved);
        assert!(!far());
        assert_eq!(next().generation, stale.generation);
        sync(&state, "CALDAV", &next()).await.unwrap();
        assert_eq!(events(), json!([]));
        sync(&state, "CALDAV", &expire()).await.unwrap();
        assert_eq!(events()[0]["id"], saved[0]["id"]);
        assert_eq!(events()[0]["title"], "Restored");
        // The listener has exhausted its replies. A native connection error
        // marks data stale without changing visibility or the prior success.
        let prior = db::settings(&state.store().unwrap().db).unwrap()["integrations"][0]
            ["calendars"][0]["lastSuccess"]
            .clone();
        state
            .store()
            .unwrap()
            .db
            .execute("UPDATE dav_accounts SET catalog_due=0", [])
            .unwrap();
        assert!(step(&state, "CALDAV").await.unwrap());
        let status = db::settings(&state.store().unwrap().db).unwrap();
        assert!(matches!(
            status["integrations"][0]["error"].as_str(),
            Some("network" | "timeout")
        ));
        assert_eq!(
            status["integrations"][0]["calendars"][0]["lastSuccess"],
            prior
        );
        assert!(prior.is_number());
        assert_eq!(events()[0]["id"], saved[0]["id"]);
        assert!(!far());
        let mut store = state.store().unwrap();
        let backup = store.backup(dir.path()).unwrap();
        let input = secret();
        let auth = input.auth();
        let check = |bytes: &[u8]| {
            for marker in [
                input.password.as_str(),
                &auth[6..],
                path,
                "before.ics",
                "after.ics",
            ] {
                assert!(
                    !bytes
                        .windows(marker.len())
                        .any(|part| part == marker.as_bytes()),
                    "private DAV data escaped"
                );
            }
        };
        check(&serde_json::to_vec(&db::settings(&store.db).unwrap()).unwrap());
        check(&serde_json::to_vec(&store.snapshot(&ws).unwrap()).unwrap());
        for file in [
            store.root.join("plumb.sqlite3"),
            store.root.join("plumb.sqlite3-wal"),
            backup.join("plumb.sqlite3"),
        ] {
            check(&std::fs::read(file).unwrap());
        }
        db::change(&mut store.db, "CALDAV", &requested.revision, None).unwrap();
    };
    transport::TEST_ROOT.scope(root, run).await;
    collect(&state).unwrap();
    let requests = server.join().unwrap();
    assert_eq!(
        requests.iter().filter(|r| r.starts_with("REPORT ")).count(),
        6
    );
}

#[cfg(any(windows, target_os = "macos"))]
#[tokio::test]
async fn complete_catalog_can_be_empty_but_malformed_home_is_not_evidence() {
    use crate::subscriptions::{transport, wire};
    let root = xml(&response(
        "/",
        "<c:calendar-home-set><d:href>/home/</d:href></c:calendar-home-set>",
    ));
    let ok = xml(&response(
        "/home/",
        "<d:resourcetype><d:collection/></d:resourcetype>",
    ));
    let (url, cert, thread) = wire::fixture(vec![
        (207, String::new(), root.clone()),
        (207, String::new(), xml("")),
        (207, String::new(), root),
        (207, String::new(), ok),
    ]);
    let base = dav::server(&url).unwrap();
    let session = dav::Session {
        base: &base,
        auth: "Basic synthetic",
        login: "person",
        current: &|| true,
    };
    transport::TEST_ROOT
        .scope(cert, async {
            assert!(session.discover(None).await.is_err());
            assert!(session.discover(None).await.unwrap().calendars.is_empty());
        })
        .await;
    assert_eq!(thread.join().unwrap().len(), 4);
}

#[cfg(any(windows, target_os = "macos"))]
#[tokio::test]
async fn catalog_loss_and_recovery_through_native_scheduler() {
    use crate::subscriptions::{transport, wire};
    let _guard = crate::ai::VAULT_TEST.lock().await;
    let dir = tempfile::tempdir().unwrap();
    let (state, ws) = wire::library(dir.path());
    let _cleanup = Cleanup(&state);
    let root = xml(&response(
        "/",
        "<c:calendar-home-set><d:href>/home/</d:href></c:calendar-home-set>",
    ));
    let home = response("/home/", "<d:resourcetype><d:collection/></d:resourcetype>");
    let collection = |name: &str, tz: &str| {
        response(&format!("/home/{name}/"),&format!(
        "<d:resourcetype><d:collection/><c:calendar/></d:resourcetype><d:displayname>{name}</d:displayname>{tz}"))
    };
    let zone="BEGIN:VTIMEZONE\nTZID:Europe/Berlin\nBEGIN:STANDARD\nDTSTART:19700101T000000\nTZOFFSETFROM:+0100\nTZOFFSETTO:+0100\nEND:STANDARD\nEND:VTIMEZONE";
    let a = collection(
        "A",
        &format!("<c:calendar-timezone><![CDATA[{zone}]]></c:calendar-timezone>"),
    );
    let b = collection("B", "<c:calendar-timezone>Asia/Tokyo</c:calendar-timezone>");
    let c = collection("C", "<c:calendar-timezone>bad data</c:calendar-timezone>");
    let d = collection("D", "");
    let today = jiff::Timestamp::now().strftime("%Y%m%d").to_string();
    let report = xml(&event("event.ics", "tag")).replace("20260611", &today);
    let ok = |s: String| (207, String::new(), s);
    let listing = |s: String| [ok(root.clone()), ok(xml(&s))];
    let mut replies = listing(format!("{home}{a}{b}")).to_vec();
    replies.extend([ok(report.clone()), ok(report.clone())]);
    // A response containing only A without the collection home cannot revoke B.
    replies.extend(listing(a.clone()));
    replies.extend(listing(format!("{home}{}", refusal("/home/B/", 403))));
    replies.push(ok(xml(&refusal("/home/B", 404))));
    replies.extend(listing(format!("{home}{a}")));
    replies.extend(listing(home.clone()));
    replies.extend(listing(format!("{home}{a}{c}")));
    replies.push(ok(report));
    replies.extend(listing(format!("{home}{a}{c}{d}")));
    replies.push((401, String::new(), String::new()));
    let (url, cert, thread) = wire::fixture(replies);
    let run = async {
        let mut input = secret();
        input.server = url;
        connect(&state, &ws, input, None).await.unwrap();
        let step_once = || step(&state, "CALDAV");
        let expire = || {
            state
                .store()
                .unwrap()
                .db
                .execute("UPDATE dav_accounts SET catalog_due=0,retry=0", [])
                .unwrap()
        };
        let snapshot = || state.store().unwrap().snapshot(&ws).unwrap();
        let settings =
            || db::settings(&state.store().unwrap().db).unwrap()["integrations"][0].clone();
        let info = |name: &str| {
            settings()["calendars"]
                .as_array()
                .unwrap()
                .iter()
                .find(|c| c["name"] == name)
                .unwrap()
                .clone()
        };
        let timezone = |name: &str| {
            state.store().unwrap().db.query_row("SELECT json_extract(capabilities,'$.timezone.tzid') FROM dav_calendars d JOIN calendars c ON c.id=d.calendar_id WHERE name=? UNION ALL SELECT json_extract(capabilities,'$.timezone.tzid') FROM dav_candidates WHERE name=?",[name,name],|r|r.get::<_,Option<String>>(0)).unwrap()
        };
        let first = info("A")["id"].clone();
        assert_eq!(timezone("A").as_deref(), Some("Europe/Berlin"));
        assert_eq!(timezone("B").as_deref(), Some("Asia/Tokyo"));
        let backup = state.store().unwrap().backup(dir.path()).unwrap();
        let mut copy = crate::Store::open(dir.path().join("metadata")).unwrap();
        copy.restore(&backup).unwrap();
        assert!(copy.db.prepare("SELECT 1 FROM dav_calendars WHERE json_extract(capabilities,'$.timezone.definition') LIKE '%TZOFFSETTO:+0100%'").unwrap().exists([]).unwrap());
        for _ in 0..2 {
            assert!(step_once().await.unwrap())
        }
        let before = snapshot()["events"].clone();
        assert_eq!(before.as_array().unwrap().len(), 2);
        let saved = before
            .as_array()
            .unwrap()
            .iter()
            .find(|e| e["calendarId"] == first)
            .unwrap();
        let old = db::due(&state.store().unwrap().db, "CALDAV")
            .unwrap()
            .unwrap();
        let updated = info("B")["lastSuccess"].clone();
        assert!(updated.is_number());
        expire();
        assert!(step_once().await.unwrap());
        assert_eq!(settings()["error"], "format");
        assert_eq!(snapshot()["events"], before);
        assert!(!step_once().await.unwrap());
        expire();
        assert!(step_once().await.unwrap());
        assert!(!db::current(&state.store().unwrap().db, &old).unwrap());
        assert_eq!(info("B")["available"], false);
        assert_eq!(info("B")["lastSuccess"], updated);
        assert_eq!(snapshot()["events"], json!([saved]));
        expire();
        assert!(step_once().await.unwrap());
        assert_eq!(snapshot()["events"], json!([saved]));
        expire();
        assert!(step_once().await.unwrap());
        assert_eq!(snapshot()["events"], json!([]));
        assert!(!step_once().await.unwrap());
        expire();
        assert!(step_once().await.unwrap());
        assert_eq!(info("A")["id"], first);
        assert_eq!(snapshot()["events"], json!([]));
        assert_eq!(timezone("C"), None);
        assert!(step_once().await.unwrap());
        assert_eq!(snapshot()["events"], json!([saved]));
        for name in ["A", "B"] {
            let cal = info(name)["id"].as_str().unwrap().to_owned();
            let rev = settings()["revision"].as_str().unwrap().to_owned();
            db::change(
                &mut state.store().unwrap().db,
                "CALDAV",
                &rev,
                Some((&cal, false, &ws)),
            )
            .unwrap();
        }
        assert!(!step_once().await.unwrap());
        expire();
        assert!(step_once().await.unwrap());
        assert_eq!(settings()["selectedCalendarIds"], json!([]));
        let new_id = info("D")["id"].as_str().unwrap().to_owned();
        assert!(!state
            .store()
            .unwrap()
            .db
            .prepare("SELECT 1 FROM calendar_spaces WHERE calendar_id=?")
            .unwrap()
            .exists([&new_id])
            .unwrap());
        let rev = settings()["revision"].as_str().unwrap().to_owned();
        db::change(
            &mut state.store().unwrap().db,
            "CALDAV",
            &rev,
            Some((&new_id, true, &ws)),
        )
        .unwrap();
        assert!(snapshot()["calendars"]
            .as_array()
            .unwrap()
            .iter()
            .any(|c| c["id"] == new_id));
        expire();
        assert!(step_once().await.unwrap());
        assert_eq!(settings()["error"], "revoked");
        assert!(settings()["needsReconnect"] == true);
        assert!(!step_once().await.unwrap());
        collect(&state).unwrap();
    };
    transport::TEST_ROOT.scope(cert, run).await;
    let requests = thread.join().unwrap();
    assert_eq!(
        requests.iter().filter(|r| r.starts_with("REPORT ")).count(),
        3
    );
    assert!(requests
        .iter()
        .filter(|r| r.starts_with("PROPFIND ") && !r.starts_with("PROPFIND /home/B/ "))
        .all(|r| r.contains("calendar-timezone")));
    assert_eq!(
        requests
            .iter()
            .filter(|r| r.starts_with("PROPFIND /home/B/ "))
            .count(),
        1
    );
}

#[cfg(any(windows, target_os = "macos"))]
#[tokio::test]
async fn per_collection_denial_requires_confirmation_and_preserves_siblings() {
    use crate::subscriptions::{transport, wire};
    let _guard = crate::ai::VAULT_TEST.lock().await;
    let dir = tempfile::tempdir().unwrap();
    let (state, ws) = wire::library(dir.path());
    let _cleanup = Cleanup(&state);
    let root = xml(&response(
        "/",
        "<c:calendar-home-set><d:href>/home/</d:href></c:calendar-home-set>",
    ));
    let props = "<d:resourcetype><d:collection/><c:calendar/></d:resourcetype>";
    let home = xml(
        &(response("/home/", "<d:resourcetype><d:collection/></d:resourcetype>")
            + &response("/home/a/", props)
            + &response("/home/b/", props)),
    );
    let report = xml(&event("a.ics", "raw")).replace(
        "20260611",
        &jiff::Timestamp::now().strftime("%Y%m%d").to_string(),
    );
    let ok = |s: String| (207, String::new(), s);
    let forbidden = || (403, String::new(), String::new());
    let (url, cert, thread) = wire::fixture(vec![
        ok(root.clone()),
        ok(home.clone()),
        ok(report.clone()),
        ok(report),
        forbidden(),
        ok(xml(&response("/home/a/", props))),
        forbidden(),
        forbidden(),
        ok(root),
        ok(home),
    ]);
    let run = async {
        let mut input = secret();
        input.server = url.clone();
        connect(&state, &ws, input, None).await.unwrap();
        let next = || step(&state, "CALDAV");
        assert!(next().await.unwrap());
        assert!(next().await.unwrap());
        let events = || state.store().unwrap().snapshot(&ws).unwrap()["events"].clone();
        assert_eq!(events().as_array().unwrap().len(), 2);
        assert!(next().await.unwrap());
        assert_eq!(events().as_array().unwrap().len(), 2);
        let denied = db::due(&state.store().unwrap().db, "CALDAV")
            .unwrap()
            .unwrap();
        assert!(next().await.unwrap());
        assert_eq!(events().as_array().unwrap().len(), 1);
        assert_ne!(events()[0]["calendarId"], denied.cal);
        assert!(!db::current(&state.store().unwrap().db, &denied).unwrap());
        let job = db::account(&state.store().unwrap().db, "CALDAV")
            .unwrap()
            .unwrap();
        let mut replacement = secret();
        replacement.server = url;
        replacement.password = "replacement".into();
        connect(&state, &ws, replacement, Some(&job.revision))
            .await
            .unwrap();
        assert!(read(&vault(&state).unwrap(), &job.handle).is_err());
        assert_eq!(events().as_array().unwrap().len(), 1);
        let mut s = state.store().unwrap();
        assert!(db::refresh(&mut s.db, &job, &[], true, None, false).is_err());
        db::catalog_failure(&mut s.db, &job, "revoked", 0).unwrap();
        db::failure(&mut s.db, &denied, "revoked", 0).unwrap();
        let active = db::account(&s.db, "CALDAV").unwrap().unwrap();
        assert_ne!(active.revision, job.revision);
        assert_eq!(
            s.snapshot(&ws).unwrap()["events"].as_array().unwrap().len(),
            1
        );
        db::change(&mut s.db, "CALDAV", &active.revision, None).unwrap();
    };
    transport::TEST_ROOT.scope(cert, run).await;
    collect(&state).unwrap();
    assert_eq!(thread.join().unwrap().len(), 10);
}

#[cfg(any(windows, target_os = "macos"))]
#[tokio::test]
async fn scoped_denials_over_tls() {
    use crate::subscriptions::{transport, wire};
    let status = |href: &str| {
        format!("<d:response><d:href>{href}</d:href><d:status>HTTP/1.1 403 Forbidden</d:status></d:response>")
    };
    let denial = status("/c/");
    let cases = [
        (403, String::new(), true),
        (404, String::new(), true),
        (410, String::new(), true),
        (207, xml(&denial), true),
        (
            207,
            xml(&denial.replace("403 Forbidden", "404 Missing")),
            true,
        ),
        (207, xml(&status("/other/")), false),
        (207, xml(&status("/c/x.ics")), false),
        (207, xml(&format!("{denial}{denial}")), false),
        (
            207,
            xml(&response("/c/", "<d:displayname/>").replace("200 OK", "403 Forbidden")),
            false,
        ),
        (207, xml(""), false),
        (207, denial, false),
    ];
    let replies = cases
        .iter()
        .flat_map(|(code, body, _)| {
            [
                (403, String::new(), String::new()),
                (*code, String::new(), body.clone()),
            ]
        })
        .collect();
    let (url, cert, thread) = wire::fixture(replies);
    let base = dav::server(&url).unwrap();
    let session = dav::Session {
        base: &base,
        auth: "Basic test",
        login: "synthetic",
        current: &|| true,
    };
    transport::TEST_ROOT
        .scope(cert, async {
            for (_, _, expected) in &cases {
                let response = session
                    .report(&base.join("c/").unwrap(), "2030-01-01", "2030-02-01")
                    .await;
                assert_eq!(matches!(response, Err(("denied", 0))), *expected);
            }
        })
        .await;
    assert_eq!(thread.join().unwrap().len(), 2 * cases.len());
}

#[cfg(any(windows, target_os = "macos"))]
#[tokio::test]
async fn conditional_writes_over_tls() {
    check_write_cycle(false, false).await;
    check_write_cycle(true, false).await;
    check_write_cycle(true, true).await;
}
#[cfg(any(windows, target_os = "macos"))]
async fn check_write_cycle(series: bool, restore: bool) {
    use crate::subscriptions::{transport, wire};
    let _guard = crate::ai::VAULT_TEST.lock().await;
    let dir = tempfile::tempdir().unwrap();
    let (state, ws) = wire::library(dir.path());
    let _cleanup = Cleanup(&state);
    let mut resource = String::new();
    let mut path = String::new();
    let mut version = 0;
    let mut get_error = false;
    let mut requests = vec![];
    let (url, cert, thread) = wire::scripted(
        vec![
            (200, String::new(), String::new());
            1 + 3 + 6 + 3 + 7 + if restore { 2 } else { 0 } + if series { 6 + 3 + 6 } else { 0 }
        ],
        "fixture.example.test",
        move |raw, _| {
            let (head, body) = raw.split_once("\r\n\r\n").unwrap();
            let method = head.split_whitespace().next().unwrap();
            let href = head.split_whitespace().nth(1).unwrap();
            let tag = format!("\"{version}\"");
            let ok = |body: String| (207, String::new(), xml(&body));
            let empty = |code| (code, String::new(), String::new());
            let acl="<d:current-user-privilege-set><d:privilege><d:all/></d:privilege></d:current-user-privilege-set>";
            match method{
            "PROPFIND" if href=="/"=>ok(response("/",&format!("<d:resourcetype><c:calendar/></d:resourcetype><c:supported-calendar-component-set><c:comp name=\"VEVENT\"/></c:supported-calendar-component-set>{acl}"))),
            "REPORT" if body.contains("time-range")=>ok(response(&path,&format!("<d:getetag>{tag}</d:getetag><c:calendar-data><![CDATA[{resource}]]></c:calendar-data>"))),
            "REPORT"=>ok(if resource.is_empty(){String::new()}else{response(&path,&format!("<d:getetag>{tag}</d:getetag>"))}),
            "PROPFIND"=>{assert_eq!(href,path);ok(response(href,acl))},
            "GET"=>{
                assert_eq!(href,path);
                if get_error{get_error=false;return empty(503)}
                if resource.is_empty(){return empty(404)}
                (200,format!("ETag: {tag}\r\n"),resource.clone())
            }
            "PUT"|"DELETE"=>{
                if version==0{
                    assert!(head.to_ascii_lowercase().contains("if-none-match: *"));
                    path=href.to_owned();
                }else{
                    assert_eq!(href,path);
                    assert!(head.to_ascii_lowercase().contains(&format!("if-match: {tag}")));
                }
                version+=1;
                resource=body.replace("SUMMARY:First","SUMMARY:Normalized");
                get_error=version==2;
                empty(2) // apply and drop the acknowledgement
            }
            _=>panic!()
        }
        },
    );
    let run = async {
        let mut s = secret();
        s.server = url.clone();
        connect(&state, &ws, s, None).await.unwrap();
        let data = db::settings(&state.store().unwrap().db).unwrap();
        let account = &data["integrations"][0];
        let id = || uuid::Uuid::new_v4().to_string();
        let request = id();
        let mut intent:db::writes::Intent=serde_json::from_value(json!({
            "requestId":request,"calendar":account["selectedCalendarIds"][0],"revision":account["revision"],
            "scope":"instance","day":"2026-06-11","input":{"requestId":request,"date":"2026-06-11","endDate":"2026-06-11","startTime":"09:00","endTime":"10:00","allDay":false,"timeZone":"UTC","title":"First"}
        })).unwrap();
        if series {
            intent.input["timeZone"] = json!("Europe/Berlin");
            intent.input["recurrence"] =
                json!({"version":1,"unit":"DAY","interval":1,"startDate":"2026-06-11"});
        }
        let events = || state.store().unwrap().snapshot(&ws).unwrap()["events"].clone();
        let created = writer::submit(&state, &ws, &intent).await.unwrap();
        assert_eq!(created["phase"], "confirmed", "{created}");
        assert_eq!(writer::submit(&state, &ws, &intent).await.unwrap(), created);
        let first = events()[0].clone();
        assert_eq!(first["title"], "Normalized");
        assert_eq!(first["davWrite"]["etag"], "\"1\"");
        intent.input["title"] = json!("Updated");
        assert!(writer::submit(&state, &ws, &intent).await.is_err());
        intent.request_id = id();
        intent.event = Some(first["id"].as_str().unwrap().into());
        intent.expected_etag = Some("\"1\"".into());
        intent.input.as_object_mut().unwrap().remove("requestId");
        intent.input.as_object_mut().unwrap().remove("recurrence");
        intent.input["action"] = json!("move");
        intent.input["seriesTimeChanged"] = json!(false);
        intent.input["acknowledgeGuests"] = json!(false);
        let note = id();
        if series {
            assert!(events().as_array().unwrap().len() > 30);
            intent.scope = "series".into();
            intent.input["seriesTimeChanged"] = json!(true);
            intent.input["startTime"] = json!("10:30");
            intent.input["endTime"] = json!("12:00");
            state.store().unwrap().mutate(&ws,serde_json::from_value(json!({"kind":"linkMeetingNote","noteId":note,"id":first["id"],"title":"Materials","audio":true})).unwrap()).unwrap();
        }
        let before = events();
        let lost = writer::submit(&state, &ws, &intent).await.unwrap();
        assert_eq!(lost["phase"], "unknown", "{lost}");
        assert_eq!(events(), before);
        if restore {
            let backup = state.store().unwrap().backup(dir.path()).unwrap();
            state.store().unwrap().restore(&backup).unwrap();
            let rev = db::revision(&state.store().unwrap().db, "CALDAV")
                .unwrap()
                .unwrap();
            let mut s = secret();
            s.server = url;
            connect(&state, &ws, s, Some(&rev)).await.unwrap();
            intent.revision = db::revision(&state.store().unwrap().db, "CALDAV")
                .unwrap()
                .unwrap();
        }
        assert!(
            db::writes::recovery(&mut state.store().unwrap().db, "CALDAV")
                .unwrap()
                .is_none()
        );
        state
            .store()
            .unwrap()
            .db
            .execute("UPDATE dav_writes SET due=0", [])
            .unwrap();
        let job = db::writes::recovery(&mut state.store().unwrap().db, "CALDAV")
            .unwrap()
            .unwrap();
        let settled = writer::run(&state, job, None).await.unwrap();
        assert_eq!(settled["phase"], "confirmed", "{settled}");
        if restore {
            assert_eq!(events()[0]["title"], "Normalized");
            let mut p = db::due(&state.store().unwrap().db, "CALDAV")
                .unwrap()
                .unwrap();
            p.from = "2026-06-09".into();
            p.to = "2026-08-08".into();
            state
                .store()
                .unwrap()
                .db
                .execute(
                    "INSERT OR IGNORE INTO dav_windows(calendar_id,first,until_day) VALUES(?,?,?)",
                    [&p.cal, &p.from, &p.to],
                )
                .unwrap();
            sync(&state, "CALDAV", &p).await.unwrap();
            assert_eq!(
                events().as_array().unwrap().len(),
                before.as_array().unwrap().len()
            );
        }
        assert_eq!(events()[0]["id"], first["id"]);
        assert_eq!(events()[0]["title"], "Updated");
        intent.request_id = id();
        intent.expected_etag = Some("\"2\"".into());
        if series {
            let updated = events();
            for (old, new) in before
                .as_array()
                .unwrap()
                .iter()
                .zip(updated.as_array().unwrap())
            {
                assert_eq!(old["id"], new["id"]);
                assert_ne!(old["importKey"], new["importKey"]);
            }
            assert_eq!(updated[0]["noteId"], note);
            assert_eq!(updated[0]["start"], "2026-06-11T08:30:00.000Z");
            intent.scope = "instance".into();
            intent.input["date"] = json!("2026-06-13");
            intent.input["endDate"] = json!("2026-06-13");
            intent.input["startTime"] = json!("13:00");
            intent.input["endTime"] = json!("14:00");
            state.store().unwrap().db.execute_batch("CREATE TEMP TRIGGER fail_publication BEFORE UPDATE OF phase ON dav_writes WHEN NEW.phase='confirmed' BEGIN SELECT RAISE(ABORT,'test'); END;").unwrap();
            let failed = writer::submit(&state, &ws, &intent).await.unwrap();
            assert_eq!(failed["phase"], "unknown", "{failed}");
            assert_eq!(events(), updated);
            state
                .store()
                .unwrap()
                .db
                .execute_batch("DROP TRIGGER fail_publication;UPDATE dav_writes SET due=0;")
                .unwrap();
            let job = db::writes::recovery(&mut state.store().unwrap().db, "CALDAV")
                .unwrap()
                .unwrap();
            let result = writer::run(&state, job, None).await.unwrap();
            assert_eq!(result["phase"], "confirmed", "{result}");
            let moved = events();
            let row = moved
                .as_array()
                .unwrap()
                .iter()
                .find(|row| row["id"] == first["id"])
                .unwrap();
            assert_eq!(row["importKey"], updated[0]["importKey"]);
            assert_eq!(row["start"], "2026-06-13T11:00:00.000Z");
            assert_eq!(row["noteId"], note);
            intent.request_id = id();
            intent.expected_etag = Some("\"3\"".into());
            intent.input = json!({"action":"delete","acknowledgeGuests":false});
            let cancelled = writer::submit(&state, &ws, &intent).await.unwrap();
            assert_eq!(cancelled["phase"], "confirmed", "{cancelled}");
            assert!(events()
                .as_array()
                .unwrap()
                .iter()
                .all(|row| row["id"] != first["id"]));
            intent.request_id = id();
            intent.event = Some(events()[0]["id"].as_str().unwrap().to_owned());
            intent.expected_etag = Some("\"4\"".into());
            intent.scope = "series".into();
        }
        intent.input = json!({"action":"delete","acknowledgeGuests":false});
        let deleted = writer::submit(&state, &ws, &intent).await.unwrap();
        assert_eq!(deleted["phase"], "confirmed", "{deleted}");
        assert_eq!(events(), json!([]));
        if series {
            let store = state.store().unwrap();
            assert_eq!(store.snapshot(&ws).unwrap()["notes"][0]["id"], note);
            assert!(store
                .db
                .prepare("SELECT 1 FROM pending_audio_entries WHERE note_id=?")
                .unwrap()
                .exists([&note])
                .unwrap());
        }
        db::change(
            &mut state.store().unwrap().db,
            "CALDAV",
            intent.revision.as_str(),
            None,
        )
        .unwrap();
        collect(&state).unwrap();
    };
    transport::TEST_ROOT.scope(cert, run).await;
    requests.extend(thread.join().unwrap());
    assert_eq!(
        requests.iter().filter(|r| r.starts_with("PUT")).count(),
        if series { 4 } else { 2 }
    );
}

#[cfg(any(windows, target_os = "macos"))]
#[tokio::test]
async fn retry_only_after_verified_absence_and_same_payload_over_tls() {
    use crate::subscriptions::{transport, wire};
    let _guard = crate::ai::VAULT_TEST.lock().await;
    let dir = tempfile::tempdir().unwrap();
    let (state, ws) = wire::library(dir.path());
    let _cleanup = Cleanup(&state);
    let mut dispatched = None;
    let (url, cert, thread) = wire::scripted(
        vec![(200, String::new(), String::new()); 1 + 3 + 3 + 5 + 3 + 5 + 3],
        "fixture.example.test",
        move |raw, _| {
            let first = raw.lines().next().unwrap();
            let reply = match first.split_whitespace().next().unwrap() {
                "PROPFIND" => xml(&response(
                    "/",
                    r#"<d:resourcetype><c:calendar/></d:resourcetype><c:supported-calendar-component-set><c:comp name="VEVENT"/></c:supported-calendar-component-set><d:current-user-privilege-set><d:privilege><d:bind/></d:privilege></d:current-user-privilege-set>"#,
                )),
                "REPORT" => xml(""),
                "GET" => return (404, String::new(), String::new()),
                "PUT" => {
                    let sent = (
                        first.to_owned(),
                        raw.split_once("\r\n\r\n").unwrap().1.to_owned(),
                    );
                    assert!(raw.to_ascii_lowercase().contains("if-none-match: *"));
                    if let Some(old) = &dispatched {
                        assert_eq!(old, &sent)
                    } else {
                        dispatched = Some(sent)
                    }
                    return (2, String::new(), String::new());
                }
                _ => panic!(),
            };
            (207, String::new(), reply)
        },
    );
    let run = async {
        let mut s = secret();
        s.server = url;
        connect(&state, &ws, s, None).await.unwrap();
        let data = db::settings(&state.store().unwrap().db).unwrap();
        let account = &data["integrations"][0];
        let request = uuid::Uuid::new_v4().to_string();
        let mut a:db::writes::Intent=serde_json::from_value(json!({
            "requestId":request,"calendar":account["selectedCalendarIds"][0],"revision":account["revision"],
            "scope":"instance","day":"2026-06-11","input":{"requestId":request,"date":"2026-06-11","endDate":"2026-06-13","startTime":"00:00","endTime":"00:00","allDay":true,"timeZone":"UTC","title":"Attempt"}
        })).unwrap();
        let due = || {
            state
                .store()
                .unwrap()
                .db
                .execute("UPDATE dav_writes SET due=0", [])
                .unwrap()
        };
        for n in 1..=3 {
            let result = writer::submit(&state, &ws, &a).await.unwrap();
            assert_eq!(result["phase"], "unknown", "{result}");
            a.retry = true;
            assert_eq!(writer::submit(&state, &ws, &a).await.unwrap(), result);
            assert_eq!(due(), 1);
            let job = db::writes::recovery(&mut state.store().unwrap().db, "CALDAV")
                .unwrap()
                .unwrap();
            assert_eq!(job.attempts, n);
            let result = writer::run(&state, job, None).await.unwrap();
            assert_eq!(result["problem"] == "retryable", n < 3);
            due();
        }
        assert_eq!(
            writer::submit(&state, &ws, &a).await.unwrap()["phase"],
            "unknown"
        );
        state
            .store()
            .unwrap()
            .db
            .execute("UPDATE dav_writes SET expires=0", [])
            .unwrap();
        assert!(
            db::writes::recovery(&mut state.store().unwrap().db, "CALDAV")
                .unwrap()
                .is_none()
        );
        assert_eq!(
            writer::submit(&state, &ws, &a).await.unwrap()["phase"],
            "unconfirmed"
        );
        db::change(&mut state.store().unwrap().db, "CALDAV", &a.revision, None).unwrap();
        collect(&state).unwrap();
    };
    transport::TEST_ROOT.scope(cert, run).await;
    assert_eq!(
        thread
            .join()
            .unwrap()
            .iter()
            .filter(|r| r.starts_with("PUT"))
            .count(),
        3
    );
}

#[cfg(any(windows, target_os = "macos"))]
#[tokio::test]
async fn accepted_create_with_unquoted_etag_is_not_replayed() {
    check_create_without_strong_etag("ETag: 1798758186123\r\n", "absent", None).await;
}

#[cfg(any(windows, target_os = "macos"))]
#[tokio::test]
async fn yandex_readback_corroborates_decoded_report_content_and_raw_etag_over_tls() {
    use crate::subscriptions::{transport, wire};
    let tag = "1798758186123";
    let get_body = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:fixture-uid\r\nDTSTART:20300102T090000Z\r\nDTEND:20300102T100000Z\r\nDTSTAMP:20300101T090000Z\r\nSUMMARY:A & B\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n";
    let report_body = get_body.replace("\r\n", "\n").replace('&', "&amp;");
    let props =
        format!("<d:getetag>{tag}</d:getetag><c:calendar-data>{report_body}</c:calendar-data>");
    let correct = response("/c/fixture.ics", &props);
    let other = response(
        "/c/other.ics",
        &props
            .replace("fixture-uid", "other-uid")
            .replace(tag, "1798758186124"),
    );
    let fresh = correct.replace("DTSTAMP:20300101T090000Z", "DTSTAMP:20300101T090001Z");
    let variants = [
        (correct.clone(), Ok(())),
        (fresh.clone(), Ok(())),
        (format!("{other}{fresh}"), Ok(())),
        (format!("{fresh}{other}"), Ok(())),
        (other.clone(), Err(("validator", 0))),
        (format!("{other}{other}{fresh}"), Err(("conflict", 0))),
        (
            format!(
                "{}{fresh}",
                correct.replace("/c/fixture.ics", "/c/shadow.ics")
            ),
            Err(("conflict", 0)),
        ),
        (
            correct.replace("fixture-uid", "other-uid"),
            Err(("conflict", 0)),
        ),
        (
            format!(
                "{}{fresh}",
                other.replace("UID:other-uid", "UID:other-uid\nUID:fixture-uid"),
            ),
            Err(INVALID),
        ),
        (
            format!("{}{fresh}", other.replace("END:VEVENT", "END:VTODO")),
            Err(INVALID),
        ),
        (correct.replace(tag, "1798758186124"), Err(("conflict", 0))),
        (
            correct.replace("A &amp; B", "B &amp; A"),
            Err(("conflict", 0)),
        ),
        (
            correct.replace("/c/fixture.ics", "/c/other.ics"),
            Err(("conflict", 0)),
        ),
        (format!("{correct}{correct}"), Err(("conflict", 0))),
        (
            fresh.replace("DTEND:20300102T100000Z", "DTEND:20300102T100001Z"),
            Err(("conflict", 0)),
        ),
        (
            fresh.replace("DTSTAMP:20300101T090001Z", "DTSTAMP:20300230T090001Z"),
            Err(("conflict", 0)),
        ),
        (
            fresh.replace("DTSTAMP:20300101T090001Z", "DTSTAMP:20300101T090001"),
            Err(("conflict", 0)),
        ),
        (
            fresh.replace("DTSTAMP:20300101T090001Z", "DTSTAMP:20300101T090001Z\n 0"),
            Err(("conflict", 0)),
        ),
        (
            fresh.replace(
                "DTSTAMP:20300101T090001Z",
                "DTSTAMP:20300101T090001Z\nDTSTAMP:20300101T090000Z",
            ),
            Err(("conflict", 0)),
        ),
        (
            fresh.replace(
                "DTSTAMP:20300101T090001Z",
                "BEGIN:VALARM\nDTSTAMP:20300101T090001Z\nEND:VALARM",
            ),
            Err(("conflict", 0)),
        ),
        (
            response(
                "/c/fixture.ics",
                &props.replace(&format!("<d:getetag>{tag}</d:getetag>"), ""),
            ),
            Err(INVALID),
        ),
    ];
    let (url, cert, thread) = wire::fixture(
        variants
            .iter()
            .map(|(body, _)| (207, String::new(), xml(body)))
            .collect(),
    );
    let base = dav::server(&url).unwrap();
    let cal = dav::Collection {
        url: base.join("c/").unwrap(),
        id: "fixture".into(),
        name: "Fixture".into(),
        capabilities: json!({}),
        timezone: None,
    };
    let href = dav::identity(&cal.url.join("fixture.ics").unwrap()).unwrap();
    let session = dav::Session {
        base: &base,
        auth: "Basic synthetic",
        login: "owner@example.test",
        current: &|| true,
    };
    transport::TEST_ROOT
        .scope(cert, async {
            for (_, expected) in variants {
                assert_eq!(
                    session
                        .confirm_created(&cal, "fixture-uid", &href, get_body, Some(tag))
                        .await,
                    expected
                );
            }
        })
        .await;
    for request in thread.join().unwrap() {
        assert!(request.starts_with("REPORT /c/ HTTP/1.1"));
        assert!(request.contains("<d:getetag/><c:calendar-data/>"));
        assert!(request.contains(">fixture-uid</c:text-match>"));
    }
}

#[cfg(any(windows, target_os = "macos"))]
#[tokio::test]
async fn create_reconciliation_does_not_grant_write_without_strong_etag() {
    check_create_without_strong_etag("ETag: 1798758186123\r\n", "yandex", None).await;
    for tag in ["ETag: 1798758186123\r\n", "ETag: W/\"weak\"\r\n", ""] {
        check_create_without_strong_etag(tag, "match", None).await;
    }
    check_create_without_strong_etag("", "line-endings", None).await;
    // The PUT was applied and the response was lost. Reconcile after restoring.
    check_create_without_strong_etag("", "match", Some(503)).await;
}

#[cfg(any(windows, target_os = "macos"))]
#[tokio::test]
async fn create_reconciliation_requires_unique_unchanged_resource() {
    for evidence in [
        "changed",
        "partial",
        "different-href",
        "duplicate-uid",
        "duplicate-href",
        "denied",
    ] {
        check_create_without_strong_etag("ETag: 1798758186123\r\n", evidence, None).await;
    }
}

#[cfg(any(windows, target_os = "macos"))]
async fn check_create_without_strong_etag(
    headers: &'static str,
    evidence: &'static str,
    first_read_error: Option<u16>,
) {
    use crate::subscriptions::{transport, wire};
    // The test vault is task-local, but connect() takes a process-wide try_lock.
    let _guard = crate::ai::VAULT_TEST.lock().await;
    let dir = tempfile::tempdir().unwrap();
    let (state, ws) = wire::library(dir.path());
    let mut created = None;
    let mut get_error = first_read_error;
    let yandex = evidence == "yandex";
    let provider = if yandex { "YANDEX" } else { "CALDAV" };
    let confirmed = yandex || matches!(evidence, "match" | "line-endings");
    let mismatch = evidence == "changed";
    let restored = first_read_error.is_some();
    let recovers = restored || !confirmed;
    let requests = 4
        + usize::from(first_read_error.is_none() && !mismatch)
        + if recovers {
            2 + usize::from(!mismatch)
        } else {
            0
        }
        + if evidence == "denied" { 2 } else { 0 }
        + usize::from(restored)
        + usize::from(confirmed);
    let (url, cert, thread) = wire::scripted(
        vec![(200, String::new(), String::new()); requests],
        "fixture.example.test",
        move |raw, _| {
            let (head, body) = raw.split_once("\r\n\r\n").unwrap();
            let mut first = head.split_whitespace();
            let method = first.next().unwrap();
            let path = first.next().unwrap();
            match method {
                "PROPFIND" => {
                    assert_eq!(path, "/");
                    let props = r#"<d:resourcetype><c:calendar/></d:resourcetype><c:supported-calendar-component-set><c:comp name="VEVENT"/></c:supported-calendar-component-set><d:current-user-privilege-set><d:privilege><d:all/></d:privilege></d:current-user-privilege-set>"#;
                    (207, String::new(), xml(&response("/", props)))
                }
                "PUT" => {
                    assert!(head.to_ascii_lowercase().contains("if-none-match: *"));
                    assert!(!body.is_empty());
                    let normalized;
                    let body = if yandex {
                        let uid = body.lines().find(|line| line.starts_with("UID:")).unwrap();
                        normalized = [
                            "BEGIN:VCALENDAR",
                            "VERSION:2.0",
                            "PRODID:-//Yandex//Calendar//EN",
                            "CALSCALE:GREGORIAN",
                            "BEGIN:VEVENT",
                            uid,
                            "SUMMARY:Synthetic create",
                            "DTSTART:20260611T090000Z",
                            "DTEND:20260611T100000Z",
                            "SEQUENCE:0",
                            "DTSTAMP:20260601T090000Z",
                            "CREATED:20260601T090000Z",
                            "TRANSP:OPAQUE",
                            "CLASS:PRIVATE",
                            "ORGANIZER;CN=Owner:mailto:me@example.test",
                            "LAST-MODIFIED:20260601T090000Z",
                            "END:VEVENT",
                            "END:VCALENDAR",
                            "",
                        ]
                        .join("\r\n");
                        &normalized
                    } else {
                        body
                    };
                    assert!(created
                        .replace((path.to_owned(), body.to_owned()))
                        .is_none());
                    (
                        if first_read_error.is_some() { 2 } else { 201 },
                        String::new(),
                        String::new(),
                    )
                }
                "GET" => {
                    let (resource_path, resource_body) = created.as_ref().unwrap();
                    assert_eq!(path, resource_path);
                    if let Some(code) = get_error.take() {
                        return (code, String::new(), String::new());
                    }
                    let text = match evidence {
                        "changed" => resource_body
                            .replace("SUMMARY:Synthetic create", "SUMMARY:Edited elsewhere"),
                        "line-endings" => resource_body
                            .strip_suffix("\r\n")
                            .unwrap()
                            .replace("\r\n", "\n"),
                        _ => resource_body.clone(),
                    };
                    (200, headers.into(), text)
                }
                "REPORT" => {
                    if evidence == "denied" {
                        return (403, String::new(), String::new());
                    }
                    assert_eq!(path, "/");
                    let (resource_path, resource_body) = created.as_ref().unwrap();
                    let uid = resource_body
                        .lines()
                        .find_map(|line| line.strip_prefix("UID:"))
                        .unwrap();
                    if body.contains("<c:prop-filter") {
                        assert!(body.contains(uid));
                    } else {
                        assert!(confirmed && body.contains("time-range"));
                    }
                    assert!(body.contains("<c:calendar-data"));
                    let props =
                        format!("<c:calendar-data><![CDATA[{resource_body}]]></c:calendar-data>");
                    let props = if yandex {
                        format!("<d:getetag>1798758186123</d:getetag>{props}")
                    } else {
                        props
                    };
                    let matched = response(resource_path, &props);
                    let other = response("/another.ics", &props);
                    let objects = match evidence {
                        "absent" => String::new(),
                        "partial" => matched.replace("200 OK", "404 Not Found"),
                        "different-href" => other,
                        "duplicate-uid" => format!("{matched}{other}"),
                        "duplicate-href" => format!("{matched}{matched}"),
                        _ => matched,
                    };
                    (207, String::new(), xml(&objects))
                }
                _ => panic!("unexpected fixture operation"),
            }
        },
    );
    let port = reqwest::Url::parse(&url).unwrap().port().unwrap();
    let run = async {
        let mut connection = secret();
        connection.provider = provider.into();
        connection.server = if yandex { YANDEX.into() } else { url.clone() };
        connect(&state, &ws, connection, None).await.unwrap();
        let settings = db::settings(&state.store().unwrap().db).unwrap();
        let account = &settings["integrations"][0];
        let request = uuid::Uuid::new_v4().to_string();
        let mut intent: db::writes::Intent = serde_json::from_value(json!({
            "requestId":request,"calendar":account["selectedCalendarIds"][0],"revision":account["revision"],
            "scope":"instance","day":"2026-06-11","input":{"requestId":request,"date":"2026-06-11",
            "endDate":"2026-06-11","startTime":"09:00","endTime":"10:00","allDay":false,"timeZone":"UTC",
            "title":"Synthetic create"}
        }))
        .unwrap();
        let mut result = writer::submit(&state, &ws, &intent).await.unwrap();
        if recovers {
            assert_eq!(result["phase"], "unknown", "{result}");
            if restored {
                let rev = {
                    let mut store = state.store().unwrap();
                    let backup = store.backup(dir.path()).unwrap();
                    store.restore(&backup).unwrap();
                    db::revision(&store.db, provider).unwrap().unwrap()
                };
                let mut connection = secret();
                connection.server = url;
                connect(&state, &ws, connection, Some(&rev)).await.unwrap();
            }
            state
                .store()
                .unwrap()
                .db
                .execute("UPDATE dav_writes SET due=0 WHERE request=?", [&request])
                .unwrap();
            let job = db::writes::recovery(&mut state.store().unwrap().db, provider)
                .unwrap()
                .unwrap();
            assert_eq!(job.attempts, 1);
            result = writer::run(&state, job, None).await.unwrap();
        }
        intent.retry = true;
        assert_eq!(writer::submit(&state, &ws, &intent).await.unwrap(), result);
        let events = || state.store().unwrap().snapshot(&ws).unwrap()["events"].clone();
        if confirmed {
            assert_eq!(result["phase"], "confirmed", "{result}");
            let first = events();
            if restored {
                assert_eq!(first, json!([]));
            } else {
                assert_eq!(first.as_array().unwrap().len(), 1);
                assert_eq!(first[0]["title"], "Synthetic create");
                assert_eq!(first[0]["davWrite"], Value::Null);
            }
            let mut poll = db::due(&state.store().unwrap().db, provider)
                .unwrap()
                .unwrap();
            poll.from = "2026-06-01".into();
            poll.to = "2026-07-01".into();
            state
                .store()
                .unwrap()
                .db
                .execute(
                    "INSERT OR IGNORE INTO dav_windows(calendar_id,first,until_day) VALUES(?,?,?)",
                    [&poll.cal, &poll.from, &poll.to],
                )
                .unwrap();
            sync(&state, provider, &poll).await.unwrap();
            let refreshed = events();
            assert_eq!(refreshed.as_array().unwrap().len(), 1);
            if !restored {
                assert_eq!(refreshed[0]["id"], first[0]["id"]);
            }
            assert_eq!(refreshed[0]["title"], "Synthetic create");
            assert_eq!(refreshed[0]["davWrite"], Value::Null);
            intent.retry = false;
            intent.revision = poll.revision;
            intent.event = Some(refreshed[0]["id"].as_str().unwrap().into());
            for input in [
                json!({"action":"move","title":"Change"}),
                json!({"action":"delete","acknowledgeGuests":false}),
            ] {
                intent.request_id = uuid::Uuid::new_v4().to_string();
                intent.input = input;
                assert!(writer::submit(&state, &ws, &intent).await.is_err());
                intent.expected_etag = Some("\"1798758186123\"".into());
                let denied = writer::submit(&state, &ws, &intent).await.unwrap();
                assert_eq!(denied, json!({"problem":"conflict"}));
                intent.expected_etag = None;
            }
        } else {
            assert_eq!(result["phase"], "unknown", "{result}");
            assert_eq!(result["retryable"], false);
            assert_eq!(events(), json!([]));
        }
    };
    let scoped = TEST_SECRETS.scope(Default::default(), transport::TEST_ROOT.scope(cert, run));
    if yandex {
        transport::TEST_YANDEX_PORT.scope(port, scoped).await
    } else {
        scoped.await
    }
    let requests = thread.join().unwrap();
    assert_eq!(requests.iter().filter(|r| r.starts_with("PUT")).count(), 1);
    assert!(!requests.iter().any(|r| r.starts_with("DELETE")));
}

#[cfg(any(windows, target_os = "macos"))]
#[tokio::test]
async fn resource_guards_over_tls() {
    use crate::subscriptions::{transport, wire};
    let _guard = crate::ai::VAULT_TEST.lock().await;
    let dir = tempfile::tempdir().unwrap();
    let (state, ws) = wire::library(dir.path());
    let _cleanup = Cleanup(&state);
    let acl="<d:current-user-privilege-set><d:privilege><d:write-content/></d:privilege></d:current-user-privilege-set>";
    let props=format!("<d:resourcetype><c:calendar/></d:resourcetype><c:supported-calendar-component-set><c:comp name=\"VEVENT\"/></c:supported-calendar-component-set>{acl}");
    let root = || (207, String::new(), xml(&response("/", &props)));
    let report = |path: &str| {
        (
            207,
            String::new(),
            xml(&response(path, "<d:getetag>\"a\"</d:getetag>")),
        )
    };
    let privileges = |grant: &str| (207, String::new(), xml(&response("/private.ics", grant)));
    let get = |tag: &str, uid: &str| {
        (200,format!("ETag: {tag}\r\n"),format!("BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:{uid}\r\nDTSTART:20260611T120000Z\r\nDURATION:PT1H\r\nORGANIZER:mailto:test@example.test\r\nSUMMARY:Test\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n"))
    };
    let target = || report("/private.ics");
    let full = || get("\"a\"", "a");
    let mut drift = full();
    drift.2=drift.2.replace("BEGIN:VEVENT","BEGIN:VTIMEZONE\r\nTZID:Europe/Berlin\r\nBEGIN:STANDARD\r\nDTSTART:19700101T000000\r\nTZOFFSETFROM:+0500\r\nTZOFFSETTO:+0500\r\nEND:STANDARD\r\nEND:VTIMEZONE\r\nBEGIN:VEVENT").replace("DTSTART:20260611T120000Z","DTSTART;TZID=Europe/Berlin:20260611T170000");
    let (url, cert, thread) = wire::fixture(vec![
        root(),
        (207, String::new(), xml(&event("/private.ics", "\"a\""))),
        root(),
        target(),
        drift,
        root(),
        report("/other.ics"),
        root(),
        report("/else/file.ics"),
        root(),
        report("https://else.example/file.ics"),
        root(),
        target(),
        get("W/\"weak\"", "a"),
        root(),
        target(),
        get("\"b\"", "a"),
        root(),
        target(),
        get("\"a\"", "other"),
        root(),
        target(),
        full(),
        root(),
        target(),
        full(),
        privileges(&acl.replace("write-content", "read")),
        root(),
        target(),
        full(),
        root(),
        target(),
        full(),
        privileges(acl),
        (412, String::new(), String::new()),
        root(),
        target(),
        full(),
        privileges(acl),
        (204, String::new(), String::new()),
        get("\"c\"", "a"),
    ]);
    let run = async {
        let mut s = secret();
        s.server = url;
        connect(&state, &ws, s, None).await.unwrap();
        let mut poll = db::due(&state.store().unwrap().db, "CALDAV")
            .unwrap()
            .unwrap();
        poll.from = "2026-06-01".into();
        poll.to = "2026-07-01".into();
        state
            .store()
            .unwrap()
            .db
            .execute(
                "INSERT OR IGNORE INTO dav_windows(calendar_id,first,until_day) VALUES(?,?,?)",
                [&poll.cal, &poll.from, &poll.to],
            )
            .unwrap();
        sync(&state, "CALDAV", &poll).await.unwrap();
        let initial = state.store().unwrap().snapshot(&ws).unwrap()["events"][0].clone();
        assert_eq!(initial["davWrite"]["delete"], false);
        let id = || uuid::Uuid::new_v4().to_string();
        let mut a:db::writes::Intent=serde_json::from_value(json!({"requestId":id(),"revision":poll.revision,
            "calendar":poll.cal,"event":initial["id"],"expectedEtag":"\"a\"","scope":"instance","day":"2026-06-11",
            "input":{"action":"move","title":"Edit","date":"2026-06-11","startTime":"12:00","endDate":"2026-06-11","endTime":"13:00","timeZone":"UTC","allDay":false,"seriesTimeChanged":false,"acknowledgeGuests":false}})).unwrap();
        for tag in [
            None,
            Some("*"),
            Some("W/\"b\""),
            Some("raw"),
            Some("\"bad\"\r\nfoo"),
        ] {
            a.expected_etag = tag.map(str::to_owned);
            assert!(writer::submit(&state, &ws, &a).await.is_err());
        }
        a.expected_etag = Some("\"a\"".into());
        let original = a.input.clone();
        a.input = json!({"action":"move","date":"2026-06-11","startTime":"11:00","endDate":"2026-06-11","endTime":"13:30","timeZone":"Europe/Berlin","allDay":false,"seriesTimeChanged":true,"acknowledgeGuests":true});
        let result = writer::submit(&state, &ws, &a).await.unwrap();
        assert_eq!(result["problem"], "unsupported", "{result}");
        assert_eq!(result["phase"], "failed");
        assert_eq!(
            state.store().unwrap().snapshot(&ws).unwrap()["events"][0],
            initial
        );
        a.input = original;
        for problem in [
            "conflict",
            "unsafe",
            "unsafe",
            "validator",
            "conflict",
            "unsupported",
            "guests",
            "access",
            "access",
            "conflict",
            "unsupported",
        ] {
            a.request_id = id();
            let input = a.input.clone();
            if problem == "access"
                && a.input["acknowledgeGuests"] == true
                && a.input["title"] == "Delete"
            {
                a.input = json!({"action":"delete","acknowledgeGuests":true});
            }
            let result = writer::submit(&state, &ws, &a).await.unwrap();
            assert_eq!(result["problem"], problem, "{result}");
            a.input = input;
            if problem == "guests" {
                a.input["acknowledgeGuests"] = json!(true);
            }
            if problem == "access" {
                a.input["title"] = json!("Delete");
            }
            assert_eq!(
                state.store().unwrap().snapshot(&ws).unwrap()["events"][0],
                initial
            );
        }
        let status = db::writes::status(&state.store().unwrap().db, &ws, &a.request_id).unwrap();
        assert_eq!(status["phase"], "unknown");
        assert!(!state
            .store()
            .unwrap()
            .snapshot(&ws)
            .unwrap()
            .to_string()
            .contains("private.ics"));
        db::change(&mut state.store().unwrap().db, "CALDAV", &a.revision, None).unwrap();
        collect(&state).unwrap();
    };
    transport::TEST_ROOT.scope(cert, run).await;
    let requests = thread.join().unwrap();
    assert_eq!(requests.iter().filter(|r| r.starts_with("PUT")).count(), 2);
    assert!(!requests.iter().any(|r| r.starts_with("DELETE")));
}

#[cfg(any(windows, target_os = "macos"))]
struct Cleanup<'a>(&'a AppState);
#[cfg(any(windows, target_os = "macos"))]
impl Drop for Cleanup<'_> {
    fn drop(&mut self) {
        if let Ok(store) = self.0.store() {
            let _ = store.db.execute("UPDATE dav_accounts SET handle=NULL", []);
        }
        let _ = collect(self.0);
    }
}

#[cfg(any(windows, target_os = "macos"))]
fn refusal(href: &str, code: u16) -> String {
    format!("<d:response><d:href>{href}</d:href><d:status>HTTP/1.1 {code} Denied</d:status></d:response>")
}

#[cfg(any(windows, target_os = "macos"))]
#[tokio::test]
async fn initial_multistatus_over_tls() {
    use crate::subscriptions::{transport, wire};
    let _guard = crate::ai::VAULT_TEST.lock().await;
    let dir = tempfile::tempdir().unwrap();
    let (state, ws) = wire::library(dir.path());
    let _cleanup = Cleanup(&state);
    let ok = |s: String| (207, String::new(), xml(&s));
    let direct = || {
        ok(response(
            "/c/",
            "<d:resourcetype><c:calendar/></d:resourcetype><d:displayname>Calendar</d:displayname>",
        ))
    };
    let today = jiff::Timestamp::now().strftime("%Y%m%d").to_string();
    let report = || ok(event("one.ics", "raw").replace("20260611", &today));
    let (url, cert, thread) = wire::fixture(vec![
        direct(),
        report(),
        ok(refusal("/c", 403)),
        ok(refusal("/c/", 410)),
        direct(),
        report(),
        ok(refusal("/c/", 404)),
        (403, String::new(), String::new()),
    ]);
    let run = async {
        let mut input = secret();
        input.server = format!("{}c/", url);
        connect(&state, &ws, input, None).await.unwrap();
        let next = || step(&state, "CALDAV");
        let events = || state.store().unwrap().snapshot(&ws).unwrap()["events"].clone();
        let expire = || {
            state
                .store()
                .unwrap()
                .db
                .execute("UPDATE dav_accounts SET catalog_due=0,retry=0", [])
                .unwrap()
        };
        assert!(next().await.unwrap());
        let before = events();
        assert_eq!(before.as_array().unwrap().len(), 1);
        let other = uuid::Uuid::new_v4().to_string();
        let note = uuid::Uuid::new_v4().to_string();
        let cal = &before[0]["calendarId"];
        let (backup, file) = {
            let mut store = state.store().unwrap();
            for change in [
                json!({"kind":"workspace","id":other,"name":"Other"}),
                json!({"kind":"calendar","id":cal,"name":"Calendar","color":"red","spaceIds":[ws,other]}),
                json!({"kind":"linkMeetingNote","noteId":note,"id":before[0]["id"],"title":"Materials","audio":true}),
            ] {
                store
                    .mutate(&ws, serde_json::from_value(change).unwrap())
                    .unwrap();
            }
            assert_eq!(
                store.snapshot(&other).unwrap()["events"][0]["id"],
                before[0]["id"]
            );
            let file = store.import_bytes("meeting.wav", b"RIFF0000WAVE").unwrap();
            (store.backup(dir.path()).unwrap(), file)
        };
        let hidden = || {
            let store = state.store().unwrap();
            for space in [&ws, &other] {
                let snapshot = store.snapshot(space).unwrap();
                assert_eq!(snapshot["events"], json!([]));
                assert_eq!(snapshot["meetingNotes"], json!([]));
            }
            assert_eq!(store.snapshot(&ws).unwrap()["notes"][0]["id"], note);
            assert!(store
                .db
                .prepare("SELECT 1 FROM pending_audio_entries WHERE note_id=?")
                .unwrap()
                .exists([&note])
                .unwrap());
            assert!(store.attachment(&file.id).is_ok());
            assert!(!store
                .db
                .prepare("SELECT 1 FROM dav_windows WHERE calendar_id=?")
                .unwrap()
                .exists([cal.as_str().unwrap()])
                .unwrap());
        };
        assert!(next().await.unwrap());
        hidden();
        expire();
        assert!(next().await.unwrap());
        assert_eq!(events(), json!([]));
        assert!(next().await.unwrap());
        assert_eq!(events()[0]["id"], before[0]["id"]);
        assert_eq!(events()[0]["noteId"], note);
        expire();
        assert!(next().await.unwrap());
        hidden();
        assert!(db::account(&state.store().unwrap().db, "CALDAV")
            .unwrap()
            .is_some());
        state.store().unwrap().restore(&backup).unwrap();
        hidden();
    };
    transport::TEST_ROOT.scope(cert, run).await;
    let requests = thread.join().unwrap();
    for i in [3, 7] {
        assert!(requests[i].starts_with("PROPFIND /c/ "));
        assert!(requests[i].to_lowercase().contains("depth: 0"));
    }
}

#[cfg(any(windows, target_os = "macos"))]
#[tokio::test]
async fn rejected_multistatus_evidence_and_auth_over_tls() {
    use crate::subscriptions::{transport, wire};
    let denied = refusal("/c/", 403);
    let nested =
        "<d:responsedescription><d:status>HTTP/1.1 200 OK</d:status></d:responsedescription>";
    let bad = [
        xml(&refusal("/c/a.ics", 403)),
        xml(&refusal("/sibling/", 403)),
        xml(&refusal("https://else.example/c/", 403)),
        xml(&response("/c/", "<d:resourcetype/>").replace("200 OK", "403 Forbidden")),
        xml(&format!("{denied}{denied}")),
        xml(&denied.replace("</d:response>", &format!("{nested}</d:response>"))),
        denied.clone(),
        xml(""),
    ];
    let mut replies: Vec<_> = bad
        .iter()
        .map(|body| (207, String::new(), body.clone()))
        .collect();
    let ok = |s: String| (207, String::new(), xml(&s));
    let auth = || {
        ok(response(
            "/",
            "<d:resourcetype><d:collection/></d:resourcetype>",
        ))
    };
    replies.extend([
        ok(refusal("/c/", 401)),
        auth(),
        ok(denied.clone()),
        (401, String::new(), String::new()),
        (503, "Retry-After: 65\r\n".into(), String::new()),
        ok(refusal("/c/", 401)),
        ok(refusal("/", 401)),
        (410, String::new(), String::new()),
        ok(denied.clone()),
        ok(denied.clone()),
        (503, "Retry-After: 65\r\n".into(), String::new()),
        ok(denied.clone()),
        ok(denied),
    ]);
    let (url, cert, thread) = wire::fixture(replies);
    let base = dav::server(&url).unwrap();
    let session = dav::Session {
        base: &base,
        auth: "Basic test",
        login: "synthetic",
        current: &|| true,
    };
    let target = base.join("c/").unwrap();
    transport::TEST_ROOT
        .scope(cert, async {
            let read = || session.report(&target, "2030-01-01", "2030-02-01");
            for _ in &bad {
                assert!(!matches!(read().await, Err(("denied" | "revoked", _))));
            }
            for problem in ["denied", "retry", "revoked", "denied", "retry"] {
                assert_eq!(read().await.err().unwrap().0, problem);
            }
            let cal = dav::Collection {
                url: target.clone(),
                id: dav::identity(&target).unwrap(),
                name: "Test".into(),
                capabilities: json!({}),
                timezone: None,
            };
            assert_eq!(
                session.locate(&cal, "test", "hash").await.err(),
                Some(("denied", 0))
            );
        })
        .await;
    let requests = thread.join().unwrap();
    assert!(requests[..bad.len()]
        .iter()
        .all(|r| r.starts_with("REPORT ")));
}

#[cfg(any(windows, target_os = "macos"))]
#[tokio::test]
async fn simultaneous_denials_keep_confirmed_sibling_syncing() {
    for first in [403, 207, 503] {
        TEST_SECRETS
            .scope(Default::default(), simultaneous_denials(first))
            .await;
    }
}
#[cfg(any(windows, target_os = "macos"))]
async fn simultaneous_denials(first: u16) {
    use crate::subscriptions::{transport, wire};
    let _guard = crate::ai::VAULT_TEST.lock().await;
    let dir = tempfile::tempdir().unwrap();
    let (state, ws) = wire::library(dir.path());
    let _cleanup = Cleanup(&state);
    let ok = |s: String| (207, String::new(), xml(&s));
    let root = response(
        "/",
        "<c:calendar-home-set><d:href>/home/</d:href></c:calendar-home-set>",
    );
    let home = response("/home/", "<d:resourcetype><d:collection/></d:resourcetype>");
    let cal = |n: &str| {
        response(&format!("/home/{n}/"),&format!("<d:resourcetype><d:collection/><c:calendar/></d:resourcetype><d:displayname>{n}</d:displayname>"))
    };
    let listing =
        |a: String, b: String| [ok(root.clone()), ok(format!("{home}{a}{b}{}", cal("C")))];
    let partial = || listing(refusal("/home/A/", 403), refusal("/home/B/", 404));
    let today = jiff::Timestamp::now().strftime("%Y%m%d").to_string();
    let report = |title: &str| {
        ok(event("one.ics", "raw")
            .replace("20260611", &today)
            .replace("SUMMARY:Test", &format!("SUMMARY:{title}")))
    };
    let mut replies = listing(cal("A"), cal("B")).to_vec();
    replies.extend([report("A"), report("B"), report("C")]);
    replies.extend(partial());
    replies.extend([
        if first == 207 {
            ok(refusal("/other/", 403))
        } else {
            (first, String::new(), String::new())
        },
        ok(refusal("/home/B/", 403)),
    ]);
    replies.extend(partial());
    if first != 403 {
        replies.push(ok(refusal("/home/A/", 410)));
    }
    replies.extend(partial());
    replies.push(report("Updated C"));
    replies.extend(listing(cal("A"), cal("B")));
    replies.extend([report("Restored"), report("Restored")]);
    let (url, cert, thread) = wire::fixture(replies);
    let run = async {
        let mut input = secret();
        input.server = url;
        connect(&state, &ws, input, None).await.unwrap();
        let next = || step(&state, "CALDAV");
        let expire = || {
            state.store().unwrap().db.execute_batch("UPDATE dav_accounts SET catalog_due=0,retry=0;UPDATE dav_windows SET confirmed=0").unwrap()
        };
        let events =
            |space: &str| state.store().unwrap().snapshot(space).unwrap()["events"].clone();
        for _ in 0..3 {
            assert!(next().await.unwrap());
        }
        let before = events(&ws);
        assert_eq!(before.as_array().unwrap().len(), 3);
        let other = uuid::Uuid::new_v4().to_string();
        let mut notes = vec![];
        let (old, backup) = {
            let mut s = state.store().unwrap();
            s.mutate(
                &ws,
                serde_json::from_value(json!({"kind":"workspace","id":other,"name":"Other"}))
                    .unwrap(),
            )
            .unwrap();
            for e in before.as_array().unwrap() {
                let name: String =
                    s.db.query_row(
                        "SELECT name FROM calendars WHERE id=?",
                        [e["calendarId"].as_str().unwrap()],
                        |r| r.get(0),
                    )
                    .unwrap();
                let note = uuid::Uuid::new_v4().to_string();
                for change in [
                    json!({"kind":"calendar","id":e["calendarId"],"name":name,"color":"red","spaceIds":[ws,other]}),
                    json!({"kind":"linkMeetingNote","noteId":note,"id":e["id"],"title":"Materials","audio":true}),
                ] {
                    s.mutate(&ws, serde_json::from_value(change).unwrap())
                        .unwrap();
                }
                notes.push(note);
            }
            (
                db::account(&s.db, "CALDAV").unwrap().unwrap(),
                s.backup(dir.path()).unwrap(),
            )
        };
        state.calendar_routes.forget("CALDAV");
        expire();
        assert!(next().await.unwrap());
        let remaining = if first == 403 { 2 } else { 3 };
        assert_eq!(events(&ws).as_array().unwrap().len(), remaining);
        if first == 503 {
            assert!(!next().await.unwrap());
            expire();
        }
        assert!(next().await.unwrap());
        assert_eq!(events(&ws).as_array().unwrap().len(), remaining - 1);
        for _ in 0..2 {
            expire();
            assert!(next().await.unwrap());
            for space in [&ws, &other] {
                assert_eq!(events(space).as_array().unwrap().len(), 1);
            }
        }
        db::catalog_failure(&mut state.store().unwrap().db, &old, "revoked", 0).unwrap();
        assert!(next().await.unwrap());
        assert_eq!(events(&other)[0]["title"], "Updated C");
        expire();
        assert!(next().await.unwrap());
        assert_eq!(events(&ws).as_array().unwrap().len(), 1);
        let survivor = events(&ws);
        state
            .store()
            .unwrap()
            .db
            .execute(
                "UPDATE dav_calendars SET last_attempt=0 WHERE calendar_id<>?",
                [survivor[0]["calendarId"].as_str().unwrap()],
            )
            .unwrap();
        for _ in 0..2 {
            assert!(next().await.unwrap());
        }
        let after = events(&ws);
        for e in before.as_array().unwrap() {
            assert!(after.as_array().unwrap().iter().any(|a| a["id"] == e["id"]));
        }
        state.store().unwrap().restore(&backup).unwrap();
        for space in [&ws, &other] {
            assert_eq!(events(space).as_array().unwrap().len(), 1);
        }
        let s = state.store().unwrap();
        for note in notes {
            assert!(s
                .db
                .prepare("SELECT 1 FROM pending_audio_entries WHERE note_id=?")
                .unwrap()
                .exists([note])
                .unwrap());
        }
    };
    transport::TEST_ROOT.scope(cert, run).await;
    let requests = thread.join().unwrap();
    assert!(requests[7].starts_with("PROPFIND /home/A/ "));
    assert!(requests[8].starts_with("PROPFIND /home/B/ "));
    assert!(requests[if first == 403 { 13 } else { 14 }].starts_with("REPORT /home/C/ "));
}

// Run protocol checks independently from OS credential-store availability.
#[cfg(any(windows, target_os = "macos"))]
#[tokio::test]
async fn discovery_and_writes_with_task_local_credentials() {
    TEST_SECRETS
        .scope(Default::default(), async {
            let dir = tempfile::tempdir().unwrap();
            let (state, ws) = crate::subscriptions::wire::library(dir.path());
            check_discovery(&state, &ws, None).await;
            writer::TEST_LOCATORS
                .scope(Default::default(), async {
                    check_write_cycle(false, false).await;
                    check_write_cycle(true, false).await;
                    check_write_cycle(true, true).await;
                })
                .await;
        })
        .await;
}
