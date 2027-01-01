use super::*;
use crate::{
    ai::jobs::digest,
    store::{caldav as db, ics_engine::Engine},
};
const PROVIDER: &str = "CALDAV";
fn revision(s: &Store) -> String {
    db::revision(&s.db, PROVIDER).unwrap().unwrap()
}
fn connect(s: &mut Store, ws: &str, identity: &str) -> String {
    connect_provider(s, ws, identity, PROVIDER)
}
fn connect_provider(s: &mut Store, ws: &str, identity: &str, provider: &str) -> String {
    let handle = id();
    s.db.execute("INSERT INTO dav_credentials VALUES(?)", [&handle])
        .unwrap();
    let revision = db::revision(&s.db, provider).unwrap();
    db::connect(
        &mut s.db,
        ws,
        db::Account {
            complete: true,
            provider,
            identity,
            login: "me@example.test",
            origin: "https://example.test",
            handle: &handle,
            revision: revision.as_deref(),
        },
        &[
            db::Calendar {
                key: "one".into(),
                name: "Calendar".into(),
                primary: true,
                capabilities: json!({"create":true}),
            },
            db::Calendar {
                key: "two".into(),
                name: "Other".into(),
                primary: false,
                capabilities: json!({}),
            },
        ],
    )
    .unwrap();
    let data = db::settings(&s.db).unwrap();
    assert!(!data.to_string().contains(&handle));
    let selected = &data["integrations"][0]["selectedCalendarIds"];
    assert_eq!(selected.as_array().unwrap().len(), 1);
    selected[0].as_str().unwrap().to_owned()
}
#[test]
fn yandex_create_receipt_requires_initial_live_dispatch_for_read_only_publication() {
    use db::writes::{self, Admission};
    let dir = tempdir().unwrap();
    let mut store = Store::open(dir.path().join("live")).unwrap();
    let ws = workspace(&mut store);
    let cal = connect_provider(&mut store, &ws, "owner", "YANDEX");
    let request = id();
    let revision = db::revision(&store.db, "YANDEX").unwrap().unwrap();
    let intent = serde_json::from_value::<writes::Intent>(json!({
        "requestId":request,"calendar":cal,"revision":revision,"scope":"instance",
        "day":"2030-01-02","input":{"requestId":request}
    }))
    .unwrap();
    let Admission::Run(mut job) = writes::prepare(&mut store.db, &ws, &intent).unwrap() else {
        panic!()
    };
    let body = format!(
        "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:{}\r\nDTSTART:20300102T090000Z\r\nDTEND:20300102T100000Z\r\nSUMMARY:Meeting\r\nEND:VEVENT\r\nEND:VCALENDAR",
        job.uid
    );
    let (uid, rows) = Engine::new()
        .unwrap()
        .report(&body, "2030-01-01", "2030-03-01", "")
        .unwrap();
    let item = || db::Item {
        uid: uid.clone(),
        rows: rows.clone(),
        href: digest("target"),
        etag: None,
        hash: digest(&body),
    };
    job.href = Some(digest("target"));
    job.dispatch = Some(digest("body"));
    job.sent_at = Some(1);
    assert!(writes::finish_yandex_creation(&mut store.db, &job, item()).is_err());
    writes::sent(&mut store.db, &job).unwrap();
    for (break_proof, restore_proof) in [
        ("phase='unknown'", "phase='sent'"),
        ("lease=0", "lease=unixepoch()+90"),
        ("attempts=2", "attempts=1"),
        ("restored=1", "restored=0"),
    ] {
        store
            .db
            .execute(
                &format!("UPDATE dav_writes SET {break_proof} WHERE request=?"),
                [&request],
            )
            .unwrap();
        assert!(
            writes::finish_yandex_creation(&mut store.db, &job, item()).is_err(),
            "{break_proof}"
        );
        assert_eq!(store.snapshot(&ws).unwrap()["events"], json!([]));
        store
            .db
            .execute(
                &format!("UPDATE dav_writes SET {restore_proof} WHERE request=?"),
                [&request],
            )
            .unwrap();
    }
    let mut forged = item();
    forged.etag = Some("\"1798758186123\"".into());
    assert!(writes::finish_yandex_creation(&mut store.db, &job, forged).is_err());
    writes::finish_yandex_creation(&mut store.db, &job, item()).unwrap();
    assert_eq!(
        writes::status(&store.db, &ws, &request).unwrap()["phase"],
        "confirmed"
    );
    let events = store.snapshot(&ws).unwrap()["events"].clone();
    assert_eq!(events.as_array().unwrap().len(), 1);
    assert_eq!(events[0]["davWrite"], Value::Null);
    assert!(writes::finish_yandex_creation(&mut store.db, &job, item()).is_err());
}
fn item(date: &str) -> db::Item {
    let body=format!("BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:item\r\nDTSTART;VALUE=DATE:{date}\r\nSUMMARY:Meeting\r\nEND:VEVENT\r\nEND:VCALENDAR");
    let (uid, rows) = Engine::new()
        .unwrap()
        .report(&body, "2030-01-01", "2030-03-01", "")
        .unwrap();
    db::Item {
        uid,
        rows,
        href: digest(date),
        etag: Some("W/\"v1\"".into()),
        hash: digest(body),
    }
}
fn window(s: &Store, first: &str, to: &str) -> db::Poll {
    let mut p = db::due(&s.db, PROVIDER).unwrap().unwrap();
    p.from = first.into();
    p.to = to.into();
    s.db.execute(
        "INSERT OR IGNORE INTO dav_windows(calendar_id,first,until_day) VALUES(?,?,?)",
        [&p.cal, first, to],
    )
    .unwrap();
    p
}
#[test]
fn lifecycle_backup_and_fences() {
    let dir = tempdir().unwrap();
    let path = dir.path().join("live");
    let mut s = Store::open(path.clone()).unwrap();
    let ws = workspace(&mut s);
    let cal = connect(&mut s, &ws, "a");
    let other = id();
    mutation(
        &mut s,
        &ws,
        json!({"kind":"workspace","id":other,"name":"Other"}),
    )
    .unwrap();
    mutation(
        &mut s,
        &ws,
        json!({"kind":"calendar","id":cal,"name":"Calendar","color":"red","spaceIds":[ws,other]}),
    )
    .unwrap();
    for space in [&ws, &other] {
        assert!(!db::range(&s.db, space, "2030-01-02", "2030-01-03").unwrap());
    }
    assert_eq!(
        s.db.query_row("SELECT count(*) FROM dav_windows", [], |r| r
            .get::<_, i64>(0))
            .unwrap(),
        1
    );
    let p = window(&s, "2029-12-31", "2030-02-02");
    db::publish(&mut s.db, &p, vec![item("20300102")]).unwrap();
    assert!(db::range(&s.db, &ws, "2030-01-02", "2030-01-03").unwrap());
    assert!(db::publish(&mut s.db, &p, vec![]).is_err());
    let row = s.snapshot(&ws).unwrap()["events"][0].clone();
    assert_eq!(row["readOnly"], true);
    let event = &row["id"];
    assert_eq!(s.snapshot(&other).unwrap()["events"][0]["id"], *event);
    let note = id();
    mutation(
        &mut s,
        &ws,
        json!({"kind":"linkMeetingNote","noteId":note,"id":event,"title":"Materials","audio":true}),
    )
    .unwrap();
    for op in [
        json!({"kind":"deleteEvent","id":event}),
        json!({"kind":"setRecurrence","id":event,"definition":null}),
        json!({"kind":"deleteCalendar","id":cal}),
        json!({"kind":"calendar","id":cal,"name":"Renamed"}),
    ] {
        assert!(mutation(&mut s, &ws, op).is_err());
    }
    assert_eq!(
        s.db.query_row("SELECT count(*) FROM chat_events", [], |r| r
            .get::<_, i64>(0))
            .unwrap(),
        0
    );
    let backup = s.backup(dir.path()).unwrap();
    drop(s);
    let mut s = Store::open(path).unwrap();
    let feb = window(&s, "2030-02-01", "2030-03-01");
    db::publish(&mut s.db, &feb, vec![]).unwrap();
    assert_eq!(s.snapshot(&ws).unwrap()["events"][0]["id"], *event);
    let jan = window(&s, "2030-01-01", "2030-02-01");
    db::publish(&mut s.db, &jan, vec![]).unwrap();
    assert_eq!(s.snapshot(&ws).unwrap()["events"], json!([]));
    let feb = window(&s, "2030-02-01", "2030-03-01");
    db::publish(&mut s.db, &feb, vec![item("20300210")]).unwrap();
    assert_eq!(s.snapshot(&ws).unwrap()["events"][0]["id"], *event);
    assert_eq!(s.snapshot(&ws).unwrap()["events"][0]["noteId"], note);
    let old = window(&s, "2030-02-01", "2030-03-01");
    for selected in [false, true] {
        let rev = revision(&s);
        db::change(&mut s.db, PROVIDER, &rev, Some((&cal, selected, &ws))).unwrap();
        assert_eq!(
            s.snapshot(&ws).unwrap()["events"].as_array().unwrap().len(),
            usize::from(selected)
        );
    }
    db::failure(&mut s.db, &old, "revoked", 0).unwrap();
    assert!(db::due(&s.db, PROVIDER).unwrap().is_some());
    assert_ne!(connect(&mut s, &ws, "b"), cal);
    assert_eq!(s.snapshot(&ws).unwrap()["events"], json!([]));
    assert_eq!(connect(&mut s, &ws, "a"), cal);
    assert_eq!(s.snapshot(&ws).unwrap()["events"][0]["noteId"], note);
    let pending = window(&s, "2030-02-01", "2030-03-01");
    s.restore(&backup).unwrap();
    assert!(!db::current(&s.db, &pending).unwrap());
    assert!(db::due(&s.db, PROVIDER).unwrap().is_none());
    assert_eq!(
        db::settings(&s.db).unwrap()["integrations"][0]["needsReconnect"],
        true
    );
    assert_eq!(s.snapshot(&ws).unwrap()["events"][0]["noteId"], note);
    assert_eq!(connect(&mut s, &ws, "a"), cal);
    let rev = revision(&s);
    db::change(&mut s.db, PROVIDER, &rev, None).unwrap();
    assert_eq!(s.snapshot(&ws).unwrap()["events"], json!([]));
    assert_eq!(connect(&mut s, &ws, "a"), cal);
    assert_eq!(s.snapshot(&ws).unwrap()["events"][0]["noteId"], note);
}
#[test]
fn independent_windows_and_access() {
    let dir = tempdir().unwrap();
    let mut s = Store::open(dir.path().join("live")).unwrap();
    let ws = workspace(&mut s);
    connect(&mut s, &ws, "a");
    let p = db::due(&s.db, PROVIDER).unwrap().unwrap();
    db::failure(&mut s.db, &p, "access", 0).unwrap();
    let next = db::due(&s.db, PROVIDER).unwrap().unwrap();
    assert_ne!(p.from, next.from);
    db::failure(&mut s.db, &next, "vault", 0).unwrap();
    assert!(db::current(&s.db, &next).unwrap());
    assert!(db::due(&s.db, PROVIDER).unwrap().is_none());
    db::failure(&mut s.db, &next, "revoked", 0).unwrap();
    assert!(!db::current(&s.db, &next).unwrap());
}

#[test]
fn providers_with_identical_keys_are_independent_across_restart() {
    use crate::store::subscriptions as feeds;
    let dir = tempdir().unwrap();
    let path = dir.path().join("live");
    let mut store = Store::open(path.clone()).unwrap();
    let ws = workspace(&mut store);
    let generic = connect(&mut store, &ws, "same-source");
    let handle = id();
    store
        .db
        .execute("INSERT INTO dav_credentials VALUES(?)", [&handle])
        .unwrap();
    db::connect(
        &mut store.db,
        &ws,
        db::Account {
            complete: true,
            provider: "YANDEX",
            identity: "same-source",
            login: "person@company.test",
            origin: "https://caldav.yandex.ru",
            handle: &handle,
            revision: None,
        },
        &[db::Calendar {
            key: "one".into(),
            name: "Calendar".into(),
            primary: false,
            capabilities: json!({}),
        }],
    )
    .unwrap();
    let feed = super::subscriptions::fixture(&mut store, &ws, None, "independent");
    drop(store);
    let mut store = Store::open(path).unwrap();
    let integrations = db::settings(&store.db).unwrap();
    assert_eq!(integrations["integrations"].as_array().unwrap().len(), 2);
    let mut yandex = db::due(&store.db, "YANDEX").unwrap().unwrap();
    let other = window(&store, "2030-01-01", "2030-02-01");
    assert_eq!(other.cal, generic);
    assert_ne!(other.cal, yandex.cal);
    assert_eq!(other.collection, yandex.collection);
    yandex.from = other.from.clone();
    yandex.to = other.to.clone();
    store
        .db
        .execute(
            "INSERT INTO dav_windows(calendar_id,first,until_day) VALUES(?,?,?)",
            [&yandex.cal, &yandex.from, &yandex.to],
        )
        .unwrap();
    for poll in [&other, &yandex] {
        db::publish(&mut store.db, poll, vec![item("20300102")]).unwrap();
    }
    let snapshot = store.snapshot(&ws).unwrap();
    let matches: Vec<_> = snapshot["events"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|row| row["title"] == "Meeting")
        .collect();
    assert_eq!(matches.len(), 2);
    assert_ne!(matches[0]["id"], matches[1]["id"]);
    let pending = window(&store, "2030-02-01", "2030-03-01");
    let denied = db::due(&store.db, "YANDEX").unwrap().unwrap();
    db::failure(&mut store.db, &denied, "retry", 1200).unwrap();
    assert!(db::due(&store.db, "YANDEX").unwrap().is_none());
    assert!(db::current(&store.db, &pending).unwrap());
    db::publish(&mut store.db, &pending, vec![]).unwrap();
    store
        .db
        .execute(
            "UPDATE ics_subscriptions SET next_poll=0 WHERE calendar_id=?",
            [&feed],
        )
        .unwrap();
    let due = feeds::due(&store.db).unwrap().unwrap();
    assert_eq!(due.cal, feed);
    feeds::success(&mut store.db, &due, None, None, None).unwrap();
    let interval: i64 = store
        .db
        .query_row(
            "SELECT next_poll-last_success FROM ics_subscriptions WHERE calendar_id=?",
            [&feed],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(interval, 900);
    db::change(&mut store.db, "YANDEX", &denied.revision, None).unwrap();
    assert!(db::publish(&mut store.db, &denied, vec![]).is_err());
    let remaining = store.snapshot(&ws).unwrap();
    let events = remaining["events"].as_array().unwrap();
    assert!(events.iter().any(|e| e["calendarId"] == generic));
    assert!(events.iter().any(|e| e["calendarId"] == feed));
    assert!(!events.iter().any(|e| e["calendarId"] == yandex.cal));
}

#[test]
fn scheduler_covers_both_utc_windows_and_only_refreshes_expired_periods() {
    let dir = tempdir().unwrap();
    let mut store = Store::open(dir.path().join("live")).unwrap();
    let ws = workspace(&mut store);
    connect(&mut store, &ws, "a");
    let dates: (String, String, String) = store
        .db
        .query_row(
            "SELECT date('now','-30 days'),date('now','+30 days'),date('now','+90 days')",
            [],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .unwrap();
    let first = db::due(&store.db, PROVIDER).unwrap().unwrap();
    assert_eq!((&first.from, &first.to), (&dates.0, &dates.1));
    db::publish(&mut store.db, &first, vec![]).unwrap();
    let second = db::due(&store.db, PROVIDER).unwrap().unwrap();
    assert_eq!((&second.from, &second.to), (&dates.1, &dates.2));
    db::publish(&mut store.db, &second, vec![]).unwrap();
    assert!(db::due(&store.db, PROVIDER).unwrap().is_none());
    let far = ("2101-07-12", "2101-07-13");
    for _ in 0..2 {
        assert!(!db::range(&store.db, &ws, far.0, far.1).unwrap());
    }
    let pending = db::due(&store.db, PROVIDER).unwrap().unwrap();
    assert_eq!(pending.from, "2101-06-30");
    assert_eq!(pending.to, "2101-08-02");
    db::publish(&mut store.db, &pending, vec![]).unwrap();
    assert!(db::range(&store.db, &ws, far.0, far.1).unwrap());
    assert!(db::due(&store.db, PROVIDER).unwrap().is_none());
    store
        .db
        .execute(
            "UPDATE dav_windows SET confirmed=unixepoch()-300 WHERE first=?",
            [&first.from],
        )
        .unwrap();
    let refresh = db::due(&store.db, PROVIDER).unwrap().unwrap();
    assert_eq!(refresh.from, first.from);
    db::publish(&mut store.db, &refresh, vec![]).unwrap();
    assert!(db::due(&store.db, PROVIDER).unwrap().is_none());
    store
        .db
        .execute(
            "UPDATE dav_windows SET confirmed=unixepoch()-300 WHERE first=?",
            [&pending.from],
        )
        .unwrap();
    assert!(db::due(&store.db, PROVIDER).unwrap().is_none());
    assert!(!db::range(&store.db, &ws, far.0, far.1).unwrap());
    assert_eq!(
        db::due(&store.db, PROVIDER).unwrap().unwrap().from,
        pending.from
    );
}

#[test]
fn revoked_account_hides_all_spaces_and_fences_old_backups() {
    let dir = tempdir().unwrap();
    let mut store = Store::open(dir.path().join("live")).unwrap();
    let ws = workspace(&mut store);
    let cal = connect(&mut store, &ws, "owner");
    let other = id();
    mutation(
        &mut store,
        &ws,
        json!({"kind":"workspace","id":other,"name":"Other"}),
    )
    .unwrap();
    mutation(
        &mut store,
        &ws,
        json!({"kind":"calendar","id":cal,"name":"Calendar","color":"red","spaceIds":[ws,other]}),
    )
    .unwrap();
    let report = window(&store, "2030-01-01", "2030-02-01");
    db::publish(&mut store.db, &report, vec![item("20300102")]).unwrap();
    let event = store.snapshot(&ws).unwrap()["events"][0]["id"].clone();
    let note = id();
    mutation(
        &mut store,
        &ws,
        json!({"kind":"linkMeetingNote","noteId":note,"id":event,"title":"Materials","audio":true}),
    )
    .unwrap();
    let file = store.import_bytes("meeting.wav", b"RIFF0000WAVE").unwrap();
    let before = store.backup(dir.path()).unwrap();
    let next = window(&store, "2030-01-01", "2030-02-01");
    db::failure(&mut store.db, &next, "revoked", 0).unwrap();
    let hidden = |s: &Store| {
        let media = s.attachment(&file.id).unwrap();
        assert_eq!(
            std::fs::read(s.root.join("media").join(media.filename)).unwrap(),
            b"RIFF0000WAVE"
        );
        for space in [&ws, &other] {
            let read = s.snapshot(space).unwrap();
            assert_eq!(read["events"], json!([]));
            assert_eq!(read["meetingNotes"], json!([]));
            assert!(!read["calendars"]
                .as_array()
                .unwrap()
                .iter()
                .any(|c| c["id"] == cal));
        }
        assert_eq!(s.snapshot(&ws).unwrap()["notes"][0]["id"], note);
        assert!(s
            .db
            .prepare("SELECT 1 FROM pending_audio_entries WHERE note_id=?")
            .unwrap()
            .exists([&note])
            .unwrap());
        assert!(!s
            .db
            .prepare("SELECT 1 FROM dav_windows WHERE calendar_id=?")
            .unwrap()
            .exists([&cal])
            .unwrap());
    };
    hidden(&store);
    assert!(mutation(
        &mut store,
        &ws,
        json!({"kind":"linkMeetingNote","noteId":id(),"id":event,"title":"Denied","audio":true})
    )
    .is_err());
    let after = store.backup(dir.path()).unwrap();
    let mut fresh = Store::open(dir.path().join("copy")).unwrap();
    fresh.restore(&before).unwrap();
    assert_eq!(fresh.snapshot(&ws).unwrap()["events"][0]["id"], event);
    fresh.restore(&after).unwrap();
    hidden(&fresh);
    store.restore(&before).unwrap();
    hidden(&store);
    assert_eq!(connect(&mut store, &ws, "owner"), cal);
    assert_eq!(store.snapshot(&ws).unwrap()["events"], json!([]));
    let unrelated = window(&store, "2030-02-01", "2030-03-01");
    db::publish(&mut store.db, &unrelated, vec![]).unwrap();
    store.restore(&before).unwrap();
    hidden(&store);
    assert_eq!(connect(&mut store, &ws, "owner"), cal);
    let confirmed = window(&store, "2030-01-01", "2030-02-01");
    db::publish(&mut store.db, &confirmed, vec![item("20300102")]).unwrap();
    let returned = store.snapshot(&ws).unwrap();
    assert_eq!(returned["events"][0]["id"], event);
    assert_eq!(returned["events"][0]["noteId"], note);
}

#[test]
fn revoked_account_epoch_also_covers_collections_absent_at_revocation() {
    let dir = tempdir().unwrap();
    let mut s = Store::open(dir.path().join("live")).unwrap();
    let ws = workspace(&mut s);
    let first = connect(&mut s, &ws, "owner");
    let one = s.backup(dir.path()).unwrap();
    let settings = db::settings(&s.db).unwrap();
    let second = settings["integrations"][0]["calendars"]
        .as_array()
        .unwrap()
        .iter()
        .find(|c| c["name"] == "Other")
        .unwrap()["id"]
        .as_str()
        .unwrap();
    let rev = revision(&s);
    db::change(&mut s.db, PROVIDER, &rev, Some((second, true, &ws))).unwrap();
    let rev = revision(&s);
    db::change(&mut s.db, PROVIDER, &rev, Some((&first, false, &ws))).unwrap();
    let p = window(&s, "2030-01-01", "2030-02-01");
    assert_eq!(p.cal, second);
    db::publish(&mut s.db, &p, vec![item("20300102")]).unwrap();
    let two = s.backup(dir.path()).unwrap();
    s.restore(&one).unwrap();
    connect(&mut s, &ws, "owner");
    let denied = db::due(&s.db, PROVIDER).unwrap().unwrap();
    db::failure(&mut s.db, &denied, "revoked", 0).unwrap();
    connect(&mut s, &ws, "owner");
    s.restore(&two).unwrap();
    assert_eq!(s.snapshot(&ws).unwrap()["events"], json!([]));
    assert_eq!(
        db::settings(&s.db).unwrap()["integrations"][0]["error"],
        "revoked"
    );
}

#[test]
fn conflicting_denials_across_devices() {
    for reason in ["denied", "revoked"] {
        let dir = tempdir().unwrap();
        let mut a = Store::open(dir.path().join("a")).unwrap();
        let mut b = Store::open(dir.path().join("b")).unwrap();
        let ws = workspace(&mut a);
        let deny = |s: &mut Store| {
            let p = window(s, "2030-01-01", "2030-02-01");
            db::failure(&mut s.db, &p, reason, 0).unwrap();
        };
        let refresh = |s: &mut Store| {
            connect(s, &ws, "owner");
            assert_eq!(s.snapshot(&ws).unwrap()["events"], json!([]));
            let p = window(s, "2030-01-01", "2030-02-01");
            db::publish(&mut s.db, &p, vec![item("20300102")]).unwrap();
        };
        connect(&mut a, &ws, "owner");
        deny(&mut a);
        refresh(&mut a);
        let event = a.snapshot(&ws).unwrap()["events"][0]["id"].clone();
        let note = id();
        mutation(&mut a,&ws,json!({"kind":"linkMeetingNote","noteId":note,"id":event,"title":"Materials","audio":true})).unwrap();
        let old = a.backup(dir.path()).unwrap();
        b.restore(&old).unwrap();
        assert_eq!(b.snapshot(&ws).unwrap()["events"][0]["id"], event);
        connect(&mut b, &ws, "owner");
        deny(&mut b);
        a.restore(&b.backup(dir.path()).unwrap()).unwrap();
        a.restore(&old).unwrap();
        assert_eq!(a.snapshot(&ws).unwrap()["events"], json!([]));
        refresh(&mut a);
        assert_eq!(a.snapshot(&ws).unwrap()["events"][0]["noteId"], note);
    }
}

#[test]
fn dav_write_fences_restore_restart_and_duplicate_requests() {
    use db::writes::{self, Admission};
    let dir = tempdir().unwrap();
    let root = dir.path().join("live");
    let mut store = Store::open(root.clone()).unwrap();
    let ws = workspace(&mut store);
    let cal = connect(&mut store, &ws, "owner");
    let before = store.backup(dir.path()).unwrap();
    let poll = window(&store, "2030-01-01", "2030-02-01");
    let make = || {
        let request = id();
        serde_json::from_value::<writes::Intent>(
            json!({"requestId":request,"revision":poll.revision,"scope":"instance","calendar":cal,
           "day":"2030-01-02","input":{"requestId":request,"title":"PRIVATE-DRAFT"}}),
        )
        .unwrap()
    };
    let intent = make();
    assert!(writes::prepare(&mut store.db, &id(), &intent).is_err());
    let Admission::Run(mut job) = writes::prepare(&mut store.db, &ws, &intent).unwrap() else {
        panic!()
    };
    assert!(!db::current(&store.db, &poll).unwrap());
    assert!(
        matches!(writes::prepare(&mut store.db,&ws,&make()).unwrap(),Admission::Prior(v) if v["problem"]=="busy")
    );
    let prepared = store.backup(dir.path()).unwrap();
    job.href = Some(digest("target"));
    job.dispatch = Some(digest("body"));
    job.sent_at = Some(1);
    writes::sent(&mut store.db, &job).unwrap();
    assert!(writes::sent(&mut store.db, &job).is_err());
    let sent = store.backup(dir.path()).unwrap();
    assert!(!std::fs::read(sent.join("plumb.sqlite3"))
        .unwrap()
        .windows(13)
        .any(|s| s == b"PRIVATE-DRAFT"));
    drop(store);
    let mut live = Store::open(root).unwrap();
    assert_eq!(
        writes::status(&live.db, &ws, &job.id).unwrap()["phase"],
        "unknown"
    );
    let mut other = Store::open(dir.path().join("portable")).unwrap();
    other.restore(&prepared).unwrap();
    assert_eq!(
        writes::status(&other.db, &ws, &job.id).unwrap()["phase"],
        "failed"
    );
    for snapshot in [&sent, &before, &prepared] {
        live.restore(snapshot).unwrap();
        assert!(!writes::current(&live.db, &job).unwrap());
        assert!(writes::finish(&mut live.db, &job, None).is_err());
        assert!(
            matches!(writes::prepare(&mut live.db,&ws,&intent).unwrap(),Admission::Prior(v) if v["phase"]=="unknown")
        );
        connect(&mut live, &ws, "owner");
        live.db.execute("UPDATE dav_writes SET due=0", []).unwrap();
        let recovery = writes::recovery(&mut live.db, PROVIDER).unwrap().unwrap();
        assert!(recovery.restored);
        assert!(writes::sent(&mut live.db, &recovery).is_err());
        assert!(writes::finish(&mut live.db, &recovery, None).is_err());
    }
}

#[test]
fn dav_write_rejects_stale_workspace_credential_selection_and_revocation() {
    use db::writes::{self, Admission};
    for mode in [
        "workspace",
        "credentials",
        "selection",
        "access",
        "identity",
        "missing_vault",
    ] {
        let dir = tempdir().unwrap();
        let mut s = Store::open(dir.path().join("live")).unwrap();
        let ws = workspace(&mut s);
        let cal = connect(&mut s, &ws, "owner");
        let rev = revision(&s);
        let token = db::settings(&s.db).unwrap()["integrations"][0]["chatRevision"]
            .as_str()
            .unwrap()
            .to_string();
        db::chat_access(&mut s.db, PROVIDER, &rev, &token, vec![cal.clone()]).unwrap();
        let request = id();
        let revision = revision(&s);
        let intent=serde_json::from_value::<writes::Intent>(json!({"requestId":request,"revision":revision,"scope":"instance","calendar":cal,"day":"2030-01-02","input":{"requestId":request}})).unwrap();
        let Admission::Run(job) = writes::prepare(&mut s.db, &ws, &intent).unwrap() else {
            panic!()
        };
        match mode {
            "workspace" => {
                let other = id();
                mutation(
                    &mut s,
                    &ws,
                    json!({"kind":"workspace","id":other,"name":"Other"}),
                )
                .unwrap();
                mutation(&mut s,&ws,json!({"kind":"calendar","id":cal,"name":"Calendar","color":"red","spaceIds":[ws,other]})).unwrap();
            }
            "credentials" => {
                connect(&mut s, &ws, "owner");
            }
            "selection" => {
                db::change(&mut s.db, PROVIDER, &revision, Some((&cal, false, &ws))).unwrap()
            }
            "identity" => writes::failure(&mut s.db, &job, "identity", 0, false).unwrap(),
            "missing_vault" => writes::failure(&mut s.db, &job, "credentials", 0, false).unwrap(),
            _ => writes::failure(&mut s.db, &job, "revoked", 0, false).unwrap(),
        }
        if mode != "workspace" {
            assert_eq!(
                db::settings(&s.db).unwrap()["integrations"][0]["chatCalendarIds"],
                json!([])
            );
        }
        assert!(!writes::current(&s.db, &job).unwrap());
        assert!(writes::sent(&mut s.db, &job).is_err());
    }
}

#[test]
fn dav_write_discovery_withdrawal_survives_automatic_catalog() {
    use db::writes::{self, Admission};
    let dir = tempdir().unwrap();
    let mut store = Store::open(dir.path().join("live")).unwrap();
    let ws = workspace(&mut store);
    let cal = connect(&mut store, &ws, "owner");
    let request = id();
    let intent=serde_json::from_value::<writes::Intent>(json!({"requestId":request,"revision":revision(&store),"scope":"instance","calendar":cal,"day":"2030-01-02","input":{"requestId":request}})).unwrap();
    let Admission::Run(job) = writes::prepare(&mut store.db, &ws, &intent).unwrap() else {
        panic!()
    };
    assert!(writes::narrow(&store.db, &job, &json!({"known":true,"create":false})).unwrap());
    assert!(!writes::current(&store.db, &job).unwrap());
    let account = db::account(&store.db, PROVIDER).unwrap().unwrap();
    db::refresh(
        &mut store.db,
        &account,
        &[db::Calendar {
            key: "one".into(),
            name: "Calendar".into(),
            primary: true,
            capabilities: json!({"known":true,"create":true}),
        }],
        true,
        None,
        false,
    )
    .unwrap();
    let right = |s: &Store| {
        s.snapshot(&ws).unwrap()["calendars"]
            .as_array()
            .unwrap()
            .iter()
            .find(|c| c["id"] == cal)
            .unwrap()["dav"]["rights"]["create"]
            .clone()
    };
    assert_eq!(right(&store), false);
    connect(&mut store, &ws, "owner");
    assert_eq!(right(&store), true);
}

#[test]
fn idle_recovery_does_not_contend_with_settings_writer() {
    let dir = tempdir().unwrap();
    let mut store = Store::open(dir.path().join("live")).unwrap();
    let lock = Connection::open(store.root.join("plumb.sqlite3")).unwrap();
    lock.execute_batch("BEGIN IMMEDIATE").unwrap();
    store
        .db
        .busy_timeout(std::time::Duration::from_millis(10))
        .unwrap();
    for provider in [PROVIDER, "YANDEX"] {
        assert!(db::writes::recovery(&mut store.db, provider)
            .unwrap()
            .is_none());
    }
    lock.execute_batch("ROLLBACK").unwrap();
}

#[test]
fn dav_receipt_fences_late_delivery_and_sqlite_admission_failure() {
    use db::writes::{self, Admission};
    let dir = tempdir().unwrap();
    let root = dir.path().join("live");
    let mut store = Store::open(root.clone()).unwrap();
    let ws = workspace(&mut store);
    let calendar = connect(&mut store, &ws, "owner");
    let rev = revision(&store);
    let intent = || {
        let request = id();
        serde_json::from_value::<writes::Intent>(json!({"requestId":request,"revision":rev,"scope":"instance","calendar":calendar,"day":"2030-01-02","input":{"requestId":request,"title":"draft"}})).unwrap()
    };
    let mut large = intent();
    large.input["title"] = json!("a".repeat(100_001));
    let refused = writes::receipt(&mut store.db, &ws, &large).unwrap();
    assert_eq!(refused["problem"], "limit");
    assert!(
        matches!(writes::prepare(&mut store.db,&ws,&large).unwrap(),Admission::Prior(v) if v==refused)
    );
    let mut lost = intent();
    let before = store.backup(dir.path()).unwrap();
    store.db.execute_batch("CREATE TEMP TRIGGER fail_write BEFORE INSERT ON dav_writes BEGIN SELECT RAISE(ABORT,'disk'); END;").unwrap();
    assert!(writes::prepare(&mut store.db, &ws, &lost).is_err());
    assert!(writes::receipt(&mut store.db, &ws, &lost).is_err());
    store.db.execute_batch("DROP TRIGGER fail_write").unwrap();
    let blocked = writes::receipt(&mut store.db, &ws, &lost).unwrap();
    assert_eq!(blocked["phase"], "failed");
    assert_eq!(blocked["problem"], "notAccepted");
    assert!(
        matches!(writes::prepare(&mut store.db,&ws,&lost).unwrap(),Admission::Prior(v) if v==blocked)
    );
    assert!(writes::receipt(&mut store.db, &id(), &lost).is_err());
    let accepted = intent();
    assert!(matches!(
        writes::prepare(&mut store.db, &ws, &accepted).unwrap(),
        Admission::Run(_)
    ));
    assert_eq!(
        writes::receipt(&mut store.db, &ws, &accepted).unwrap()["phase"],
        "prepared"
    );
    assert!(
        matches!(writes::prepare(&mut store.db,&ws,&accepted).unwrap(),Admission::Prior(v) if v["phase"]=="prepared")
    );
    drop(store);
    let mut store = Store::open(root).unwrap();
    assert_eq!(
        writes::receipt(&mut store.db, &ws, &accepted).unwrap()["phase"],
        "failed"
    );
    store.restore(&before).unwrap();
    assert!(
        matches!(writes::prepare(&mut store.db,&ws,&lost).unwrap(),Admission::Prior(v) if v==blocked)
    );
    lost.input["title"] = json!("changed");
    assert!(writes::prepare(&mut store.db, &ws, &lost).is_err());
    assert!(writes::receipt(&mut store.db, &ws, &lost).is_err());
}

#[test]
fn chat_grants_do_not_survive_withdrawal_reconnect_or_backup() {
    let dir = tempdir().unwrap();
    let mut s = Store::open(dir.path().join("live")).unwrap();
    let ws = workspace(&mut s);
    let id = connect(&mut s, &ws, "owner");
    let grant = |s: &mut Store| {
        let old = db::settings(&s.db).unwrap()["integrations"][0].clone();
        db::chat_access(
            &mut s.db,
            PROVIDER,
            old["revision"].as_str().unwrap(),
            old["chatRevision"].as_str().unwrap(),
            vec![id.clone()],
        )
        .unwrap();
        assert_eq!(
            db::settings(&s.db).unwrap()["integrations"][0]["chatCalendarIds"],
            json!([id])
        );
    };
    let closed = |s: &Store| {
        assert_eq!(
            db::settings(&s.db).unwrap()["integrations"][0]["chatCalendarIds"],
            json!([])
        )
    };
    closed(&s);
    grant(&mut s);
    let backup = s.backup(dir.path()).unwrap();
    let poll = db::due(&s.db, PROVIDER).unwrap().unwrap();
    db::failure(&mut s.db, &poll, "denied", 0).unwrap();
    closed(&s);
    connect(&mut s, &ws, "owner");
    closed(&s);
    grant(&mut s);
    connect(&mut s, &ws, "owner");
    closed(&s);
    grant(&mut s);
    s.restore(&backup).unwrap();
    closed(&s);
    connect(&mut s, &ws, "owner");
    closed(&s);
    grant(&mut s);
    let job = db::account(&s.db, PROVIDER).unwrap().unwrap();
    db::catalog_failure(&mut s.db, &job, "revoked", 0).unwrap();
    closed(&s);
}
