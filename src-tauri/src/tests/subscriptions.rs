use super::*;
use crate::store::{
    ics::{request, Destination, Request},
    ics_engine::Engine,
    subscriptions as db,
};
const BODY:&str="BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:item\r\nSUMMARY:Private\r\nDTSTART:20260308T023000\r\nRRULE:FREQ=DAILY;COUNT=3\r\nEND:VEVENT\r\nBEGIN:VEVENT\r\nUID:one\r\nSUMMARY:Once\r\nDTSTART;VALUE=DATE:20260101\r\nEND:VEVENT\r\nEND:VCALENDAR";
const EMPTY: &str = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nEND:VCALENDAR";
fn parsed(body: &str) -> Value {
    Engine::new().unwrap().parse(body, "UTC", true).unwrap()
}
pub(super) fn fixture(store: &mut Store, ws: &str, target: Option<&str>, secret: &str) -> String {
    let key = id();
    db::stage(
        &mut store.db,
        ws,
        &key,
        "UTC",
        target,
        &crate::ai::jobs::digest(secret),
    )
    .unwrap();
    let mut job = db::job(&store.db, ws, &key, "parsing").unwrap().unwrap();
    job.source["etag"] = json!("v1");
    db::ready(&mut store.db, ws, &key, &job, parsed(BODY)).unwrap();
    let dest = || match target {
        Some(cal) => Destination::Existing { id: cal.to_owned() },
        None => Destination::New {
            name: "Connected".into(),
            space_ids: vec![ws.into()],
            color: "blue".into(),
        },
    };
    for _ in 0..2 {
        request(
            &mut store.db,
            ws,
            Request::Confirm {
                id: key.clone(),
                destination: dest(),
            },
        )
        .unwrap();
    }
    let captured = db::capture(&store.db, target).unwrap();
    let snapshot = db::prepare(parsed(BODY), captured).unwrap();
    let done = db::publish(&mut store.db, ws, &key, &job, snapshot).unwrap();
    assert_eq!(
        request(&mut store.db, ws, Request::Publish { id: key }).unwrap(),
        done
    );
    done["result"]["calendarId"].as_str().unwrap().to_owned()
}
fn poll(s: &mut Store) -> db::Poll {
    s.db.execute("UPDATE ics_subscriptions SET next_poll=0", [])
        .unwrap();
    db::due(&s.db).unwrap().unwrap()
}
fn refresh(s: &mut Store, body: &str) {
    let p = poll(s);
    let snap = db::prepare(parsed(body), db::capture(&s.db, Some(&p.cal)).unwrap()).unwrap();
    db::success(&mut s.db, &p, Some(snap), Some("v2"), None).unwrap();
}
#[test]
fn sync_lifecycle_and_privacy() {
    use crate::store::work::{Query, Scope};
    let d = tempdir().unwrap();
    let mut s = Store::open(d.path().join("live")).unwrap();
    let ws = workspace(&mut s);
    let cal = fixture(&mut s, &ws, None, "one");
    assert!(db::stage(
        &mut s.db,
        &ws,
        &id(),
        "UTC",
        None,
        &crate::ai::jobs::digest("one")
    )
    .is_err());
    let p = poll(&mut s);
    assert_eq!(p.etag.as_deref(), Some("v1"));
    db::success(&mut s.db, &p, None, None, None).unwrap();
    assert_eq!(poll(&mut s).generation, 1);
    let mut budget = 5000;
    let tx = s.db.unchecked_transaction().unwrap();
    crate::store::ics::expand(&tx, &ws, "2026-03-08", "2026-03-10", "UTC", &mut budget).unwrap();
    tx.commit().unwrap();
    assert_eq!(budget, 5000);
    request(
        &mut s.db,
        &ws,
        Request::Range {
            from: "2026-03-08".into(),
            to: "2026-03-10".into(),
            zone: "UTC".into(),
            after: None,
        },
    )
    .unwrap();
    let before = s.snapshot(&ws).unwrap();
    assert_eq!(before["events"].as_array().unwrap().len(), 3);
    let event = &before["events"][1];
    let uid = &event["id"];
    let note = id();
    mutation(
        &mut s,
        &ws,
        json!({"kind":"linkMeetingNote","noteId":note,"id":uid,"title":"Materials","audio":true}),
    )
    .unwrap();
    for op in [
        json!({"kind":"deleteEvent","id":uid}),
        json!({"kind":"deleteSeries","id":uid}),
        json!({"kind":"setRecurrence","id":uid,"definition":null}),
        json!({"kind":"moveEvent","id":uid,"previousStart":event["start"],"previousEnd":event["end"],"start":"2026-01-01","end":"2026-01-02","allDay":true}),
    ] {
        assert!(mutation(&mut s, &ws, op).is_err());
    }
    let scope = Scope {
        spaces: vec![ws.clone()],
        today: "2026-03-08".into(),
        zone: "UTC".into(),
    };
    let result = Query::parse(&s.db, &scope, "find_meetings", json!({}))
        .unwrap()
        .run(&s.db)
        .unwrap();
    assert_eq!(result["items"], json!([]));
    let moved=BODY.replace("Private","Moved").replace("BEGIN:VEVENT\r\nUID:one","BEGIN:VEVENT\r\nUID:item\r\nRECURRENCE-ID:20260308T023000\r\nDTSTART:20300308T123000\r\nEND:VEVENT\r\nBEGIN:VEVENT\r\nUID:one");
    refresh(&mut s, &moved);
    let latest = s.snapshot(&ws).unwrap();
    assert_eq!(latest["events"][2]["id"], *uid);
    assert_eq!(latest["events"][2]["noteId"], note);
    let old = poll(&mut s);
    db::failure(&s.db, &old, "network", 0).unwrap();
    assert!(db::due(&s.db).unwrap().is_none());
    assert_eq!(s.snapshot(&ws).unwrap()["events"], latest["events"]);
    refresh(&mut s, EMPTY);
    assert_eq!(s.snapshot(&ws).unwrap()["events"], json!([]));
    assert_eq!(s.snapshot(&ws).unwrap()["notes"][0]["id"], note);
    let backup = s.backup(d.path()).unwrap();
    refresh(&mut s, BODY);
    assert_eq!(s.snapshot(&ws).unwrap()["events"][1]["noteId"], note);
    let stale = poll(&mut s);
    assert_eq!(fixture(&mut s, &ws, Some(&cal), "two"), cal);
    assert!(db::success(&mut s.db, &stale, None, None, None).is_err());
    assert_eq!(s.snapshot(&ws).unwrap()["events"][1]["id"], *uid);
    let live = poll(&mut s);
    mutation(&mut s, &ws, json!({"kind":"deleteCalendar","id":cal})).unwrap();
    assert!(db::success(&mut s.db, &live, None, None, None).is_err());
    assert_eq!(s.snapshot(&ws).unwrap()["notes"][0]["id"], note);
    s.restore(&backup).unwrap();
    assert!(db::due(&s.db).unwrap().is_none());
    assert!(s
        .db
        .prepare("SELECT 1 FROM ics_subscriptions WHERE handle IS NULL AND problem='credentials'")
        .unwrap()
        .exists([])
        .unwrap());
    assert_eq!(fixture(&mut s, &ws, Some(&cal), "one"), cal);
    assert_eq!(s.snapshot(&ws).unwrap()["events"][1]["noteId"], note);
}
#[test]
fn strict_snapshot_and_retry() {
    for body in [
        BODY.replace("VERSION:2.0", "VERSION:2.0\r\nMETHOD:REQUEST"),
        BODY.replace("VERSION:2.0", "VERSION:2.0\r\nMETHOD:CANCEL"),
        BODY.replace("BEGIN:VEVENT\r\n", "")
            .replace("END:VEVENT\r\n", ""),
        EMPTY.replace(
            "END:VCALENDAR",
            "BEGIN:VALARM\r\nEND:VALARM\r\nEND:VCALENDAR",
        ),
        BODY.replace("VEVENT", "VEVENT "),
        BODY.replace("VEVENT", "VEVEN"),
        BODY.replace("VEVENT", " VEVENT"),
        BODY.replace("UID:one", "SUMMARY:bad"),
        BODY.replace("END:VEVENT", "END:VTODO"),
        BODY.replace("END:VCALENDAR", ""),
        format!("{BODY}\r\n{EMPTY}"),
    ] {
        assert!(Engine::new().unwrap().parse(&body, "UTC", true).is_err());
    }
    assert_eq!(
        (0..8).map(|i| db::delay(i, 0) / 60).collect::<Vec<_>>(),
        [1, 2, 4, 8, 16, 32, 60, 60]
    );
    assert_eq!(db::delay(0, 999999), 86400);
}

#[test]
fn concurrent_projection_invalidates_capture_and_failed_writes_roll_back() {
    let d = tempdir().unwrap();
    let root = d.path().join("live");
    let mut s = Store::open(root.clone()).unwrap();
    let ws = workspace(&mut s);
    let cal = fixture(&mut s, &ws, None, "one");
    let p = poll(&mut s);
    let old = db::prepare(parsed(EMPTY), db::capture(&s.db, Some(&cal)).unwrap()).unwrap();
    request(
        &mut s.db,
        &ws,
        Request::Range {
            from: "2026-03-08".into(),
            to: "2026-03-11".into(),
            zone: "UTC".into(),
            after: None,
        },
    )
    .unwrap();
    let before = s.snapshot(&ws).unwrap();
    assert!(db::success(&mut s.db, &p, Some(old), None, None).is_err());
    let fresh = db::prepare(
        parsed(&BODY.replace("Once", "Updated")),
        db::capture(&s.db, Some(&cal)).unwrap(),
    )
    .unwrap();
    s.db.execute_batch(
        "CREATE TEMP TRIGGER fail BEFORE UPDATE ON events BEGIN SELECT RAISE(ABORT,'fail');END;",
    )
    .unwrap();
    assert!(db::success(&mut s.db, &p, Some(fresh), None, None).is_err());
    assert_eq!(before, s.snapshot(&ws).unwrap());
    assert!(db::current(&s.db, &p).unwrap());
    let key = id();
    db::stage(
        &mut s.db,
        &ws,
        &key,
        "UTC",
        Some(&cal),
        &crate::ai::jobs::digest("replacement"),
    )
    .unwrap();
    db::fail(&s.db, &ws, &key, "access").unwrap();
    assert!(db::current(&s.db, &p).unwrap());
    db::failure(&s.db, &p, "timeout", 1200).unwrap();
    drop(s);
    let mut s = Store::open(root).unwrap();
    assert!(db::due(&s.db).unwrap().is_none());
    refresh(&mut s, &BODY.replace("Once", "Updated"));
    assert_eq!(s.snapshot(&ws).unwrap()["events"][0]["title"], "Updated");
    let file = id();
    request(
        &mut s.db,
        &ws,
        Request::Stage {
            id: file.clone(),
            filename: "local.ics".into(),
            zone: "UTC".into(),
            body: BODY.into(),
        },
    )
    .unwrap();
    request(&mut s.db, &ws, Request::Prepare { id: file.clone() }).unwrap();
    assert!(request(
        &mut s.db,
        &ws,
        Request::Confirm {
            id: file,
            destination: Destination::Existing { id: cal }
        }
    )
    .is_err());
}
#[test]
fn independent_sources_share_slots_by_workspace_only() {
    let d = tempdir().unwrap();
    let mut s = Store::open(d.path().join("live")).unwrap();
    let ws = workspace(&mut s);
    let other = id();
    mutation(
        &mut s,
        &ws,
        json!({"kind":"workspace","id":other,"name":"Other"}),
    )
    .unwrap();
    let start = std::time::Instant::now();
    for i in 0..8 {
        let cal = fixture(&mut s, &ws, None, &format!("source-{i}"));
        mutation(
            &mut s,
            &ws,
            json!({"kind":"calendar","id":cal,"name":"Shared","spaceIds":[ws,other]}),
        )
        .unwrap();
    }
    for space in [&ws, &other] {
        let result = request(
            &mut s.db,
            space,
            Request::Range {
                from: "2026-03-08".into(),
                to: "2026-03-11".into(),
                zone: "UTC".into(),
                after: None,
            },
        )
        .unwrap();
        assert_eq!(result["changed"], space == &ws);
    }
    let a = s.snapshot(&ws).unwrap();
    assert_eq!(a["events"].as_array().unwrap().len(), 32);
    assert_eq!(a["events"], s.snapshot(&other).unwrap()["events"]);
    let pages: i64 =
        s.db.query_row(
            "SELECT page_count*page_size FROM pragma_page_count,pragma_page_size",
            [],
            |r| r.get(0),
        )
        .unwrap();
    println!(
        "8 sources, 2 workspaces, 32 canonical events: {:?}, {} SQLite bytes",
        start.elapsed(),
        pages
    );
}
