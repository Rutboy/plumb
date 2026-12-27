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
    let handle = id();
    s.db.execute("INSERT INTO dav_credentials VALUES(?)", [&handle])
        .unwrap();
    let revision = db::revision(&s.db, PROVIDER).unwrap();
    db::connect(
        &mut s.db,
        ws,
        db::Account {
            provider: PROVIDER,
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
    db::publish(&mut s.db, &p, vec![item("20300102")], &[]).unwrap();
    assert!(db::range(&s.db, &ws, "2030-01-02", "2030-01-03").unwrap());
    assert!(db::publish(&mut s.db, &p, vec![], &[]).is_err());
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
    db::publish(&mut s.db, &feb, vec![], &[]).unwrap();
    assert_eq!(s.snapshot(&ws).unwrap()["events"][0]["id"], *event);
    let jan = window(&s, "2030-01-01", "2030-02-01");
    db::publish(&mut s.db, &jan, vec![], &[]).unwrap();
    assert_eq!(s.snapshot(&ws).unwrap()["events"], json!([]));
    let feb = window(&s, "2030-02-01", "2030-03-01");
    db::publish(&mut s.db, &feb, vec![item("20300210")], &[]).unwrap();
    assert_eq!(s.snapshot(&ws).unwrap()["events"][0]["id"], *event);
    assert_eq!(s.snapshot(&ws).unwrap()["events"][0]["noteId"], note);
    let old = window(&s, "2030-02-01", "2030-03-01");
    for selected in [false, true] {
        let rev = revision(&s);
        db::change(&mut s.db, PROVIDER, &rev, Some((&cal, selected))).unwrap();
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
