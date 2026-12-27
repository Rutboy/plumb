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
    let _guard = crate::ai::VAULT_TEST.lock().await;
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
        .filter(|r| r.starts_with("PROPFIND "))
        .all(|r| r.contains("calendar-timezone")));
}

#[cfg(any(windows, target_os = "macos"))]
#[tokio::test]
async fn per_collection_denial_requires_confirmation_and_preserves_siblings() {
    use crate::subscriptions::{transport, wire};
    let _guard = crate::ai::VAULT_TEST.lock().await;
    let dir = tempfile::tempdir().unwrap();
    let (state, ws) = wire::library(dir.path());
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
        assert!(db::refresh(&mut s.db, &job, &[], true).is_err());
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
