use super::*;
use crate::model::Result;
use crate::store::ics::{request, Destination, Request};

fn stage(store: &mut Store, ws: &str, key: &str, body: &str) -> Result<Value> {
    request(
        &mut store.db,
        ws,
        Request::Stage {
            id: key.into(),
            filename: "example.ics".into(),
            zone: "UTC".into(),
            body: body.into(),
        },
    )
}
fn prepare(store: &mut Store, ws: &str, key: &str, body: &str) -> Value {
    stage(store, ws, key, body).unwrap();
    request(&mut store.db, ws, Request::Prepare { id: key.into() }).unwrap()
}
fn confirm(store: &mut Store, ws: &str, key: &str) -> Result<Value> {
    request(
        &mut store.db,
        ws,
        Request::Confirm {
            id: key.into(),
            destination: Destination::New {
                name: "Local".into(),
                color: "green".into(),
                space_ids: vec![ws.into()],
            },
        },
    )
}
fn publish(store: &mut Store, ws: &str, key: &str) -> Value {
    request(&mut store.db, ws, Request::Publish { id: key.into() }).unwrap()
}
const SOURCE:&str="BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:item\r\nSUMMARY:Plan\r\nDTSTART;TZID=America/New_York:20260307T090000\r\nDURATION:PT1H\r\nRRULE:FREQ=DAILY\r\nEND:VEVENT\r\nBEGIN:VEVENT\r\nUID:one\r\nSUMMARY:Once\r\nDTSTART;VALUE=DATE:20260101\r\nEND:VEVENT\r\nEND:VCALENDAR";
pub(super) fn fixture(store: &mut Store, ws: &str) -> Value {
    let key = id();
    assert_eq!(prepare(store, ws, &key, SOURCE)["state"], "ready");
    confirm(store, ws, &key).unwrap();
    publish(store, ws, &key)
}
#[test]
fn recover_replay_dedup_and_local_exceptions() {
    let dir = tempdir().unwrap();
    let path = dir.path().join("live");
    let mut store = Store::open(path.clone()).unwrap();
    let ws = workspace(&mut store);
    let key = id();
    let before = store.snapshot(&ws).unwrap();
    stage(&mut store, &ws, &key, SOURCE).unwrap();
    drop(store);
    let mut store = Store::open(path.clone()).unwrap();
    let ready = prepare(&mut store, &ws, &key, SOURCE);
    assert_eq!(ready["summary"]["seriesCount"], 1);
    assert_eq!(ready["summary"]["eventCount"], 2);
    assert_eq!(store.snapshot(&ws).unwrap(), before);
    assert!(stage(&mut store, &ws, &key, "changed").is_err());
    confirm(&mut store, &ws, &key).unwrap();
    drop(store);
    let mut store = Store::open(path).unwrap();
    let done = publish(&mut store, &ws, &key);
    assert_eq!(done["result"]["added"], 2);
    let cal = done["result"]["calendarId"].as_str().unwrap().to_owned();
    assert_eq!(publish(&mut store, &ws, &key), done);
    assert_eq!(confirm(&mut store, &ws, &key).unwrap(), done);
    assert_eq!(
        request(&mut store.db, &ws, Request::Cancel { id: key.clone() }).unwrap(),
        done
    );
    let existing = |id: String| Request::Confirm {
        id,
        destination: Destination::Existing { id: cal.clone() },
    };
    assert!(request(&mut store.db, &ws, existing(key)).is_err());
    assert_eq!(
        store.snapshot(&ws).unwrap()["events"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    let range = |s: &mut Store, zone: &str| {
        request(
            &mut s.db,
            &ws,
            Request::Range {
                from: "2030-07-01".into(),
                to: "2030-07-04".into(),
                zone: zone.into(),
                after: None,
            },
        )
        .unwrap()
    };
    assert_eq!(range(&mut store, "UTC")["changed"], true);
    let snapshot = store.snapshot(&ws).unwrap();
    let e = &snapshot["events"][1];
    assert_eq!(e["start"], "2030-07-01T13:00:00.000Z");
    assert!(e["icsSeries"].is_string());
    mutation(&mut store,&ws,json!({"kind":"moveEvent","id":e["id"],"previousStart":e["start"],"previousEnd":e["end"],"start":"2030-05-01","end":"2030-05-02","allDay":true})).unwrap();
    mutation(
        &mut store,
        &ws,
        json!({"kind":"deleteEvent","id":snapshot["events"][2]["id"]}),
    )
    .unwrap();
    for (body, dups, conflicts) in [
        (SOURCE.to_owned(), 2, 0),
        (SOURCE.replace("Plan", "Changed"), 1, 1),
    ] {
        let k = id();
        prepare(&mut store, &ws, &k, &body);
        let check = request(
            &mut store.db,
            &ws,
            Request::Check {
                id: k.clone(),
                target: cal.clone(),
            },
        )
        .unwrap();
        assert_eq!(
            check,
            json!({"added":0,"duplicates":dups,"conflicts":conflicts})
        );
        request(&mut store.db, &ws, existing(k.clone())).unwrap();
        assert_eq!(
            publish(&mut store, &ws, &k)["result"]["conflicts"],
            conflicts
        );
    }
    assert!(mutation(
        &mut store,
        &ws,
        json!({"kind":"setRecurrence","id":e["id"],"definition":{}})
    )
    .is_err());
    let last = &snapshot["events"][3]["id"];
    mutation(
        &mut store,
        &ws,
        json!({"kind":"setRecurrence","id":last,"definition":null}),
    )
    .unwrap();
    request(
        &mut store.db,
        &ws,
        Request::Range {
            from: "2030-07-04".into(),
            to: "2030-07-06".into(),
            zone: "UTC".into(),
            after: None,
        },
    )
    .unwrap();
    assert_eq!(
        store.snapshot(&ws).unwrap()["events"]
            .as_array()
            .unwrap()
            .len(),
        3
    );
    let backup = store.backup(dir.path()).unwrap();
    store.restore(&backup).unwrap();
    assert_eq!(range(&mut store, "Europe/Berlin")["changed"], false);
    let after = store.snapshot(&ws).unwrap();
    assert_eq!(after["events"].as_array().unwrap().len(), 3);
    assert_eq!(after["events"][1]["id"], e["id"]);
    assert_eq!(after["events"][1]["start"], "2030-05-01");
    mutation(&mut store, &ws, json!({"kind":"deleteSeries","id":e["id"]})).unwrap();
    assert_eq!(range(&mut store, "UTC")["changed"], false);
    assert_eq!(
        store.snapshot(&ws).unwrap()["events"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
}

#[test]
fn cancellation_limits_empty_and_rollback() {
    let dir = tempdir().unwrap();
    let mut store = Store::open(dir.path().join("live")).unwrap();
    let ws = workspace(&mut store);
    let before = store.snapshot(&ws).unwrap();
    assert!(stage(&mut store, &ws, &id(), "").is_err());
    assert!(matches!(
        stage(&mut store, &ws, &id(), &"x".repeat(32 * 1024 * 1024 + 1)),
        Err(Error::TooLarge)
    ));
    assert_eq!(prepare(&mut store, &ws, &id(), "broken")["state"], "failed");
    let key = id();
    prepare(&mut store, &ws, &key, SOURCE);
    confirm(&mut store, &ws, &key).unwrap();
    store.db.execute_batch("CREATE TEMP TRIGGER fail BEFORE INSERT ON ics_items BEGIN SELECT RAISE(ABORT,'fail'); END;").unwrap();
    assert!(request(&mut store.db, &ws, Request::Publish { id: key.clone() }).is_err());
    store.db.execute_batch("DROP TRIGGER fail").unwrap();
    request(&mut store.db, &ws, Request::Cancel { id: key.clone() }).unwrap();
    assert_eq!(publish(&mut store, &ws, &key)["state"], "cancelled");
    assert_eq!(store.snapshot(&ws).unwrap(), before);
    let key = id();
    prepare(
        &mut store,
        &ws,
        &key,
        "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nEND:VCALENDAR",
    );
    confirm(&mut store, &ws, &key).unwrap();
    assert_eq!(publish(&mut store, &ws, &key)["result"]["added"], 0);
    assert_eq!(
        store.snapshot(&ws).unwrap()["calendars"]
            .as_array()
            .unwrap()
            .len(),
        2
    );
}

#[test]
fn legacy_keys_changed_target_and_untrusted_restore() {
    let dir = tempdir().unwrap();
    let mut store = Store::open(dir.path().join("live")).unwrap();
    let ws = workspace(&mut store);
    let cal = store.snapshot(&ws).unwrap()["calendars"][0]["id"]
        .as_str()
        .unwrap()
        .to_string();
    let key = id();
    prepare(&mut store, &ws, &key, SOURCE);
    let check = request(
        &mut store.db,
        &ws,
        Request::Check {
            id: key.clone(),
            target: cal.clone(),
        },
    )
    .unwrap();
    assert_eq!(check["added"], 2);
    let old = id();
    mutation(&mut store,&ws,json!({"kind":"importEvents","events":[{"id":old,"calendarId":cal,"title":"Edited legacy","allDay":true,"start":"2026-03-08","end":"2026-03-09","location":"","description":"","importKey":"[\"item\",\"1772974800\"]"}]})).unwrap();
    request(
        &mut store.db,
        &ws,
        Request::Confirm {
            id: key.clone(),
            destination: Destination::Existing { id: cal },
        },
    )
    .unwrap();
    let result = publish(&mut store, &ws, &key);
    assert_eq!(result["result"]["conflicts"], 1);
    assert_eq!(result["result"]["added"], 1);
    let snapshot = store.snapshot(&ws).unwrap();
    assert_eq!(snapshot["events"][1]["id"], old);
    assert_eq!(snapshot["events"][1]["title"], "Edited legacy");
    assert_eq!(
        snapshot["events"][1]["importKey"],
        "[\"item\",\"1772974800\"]"
    );
    store
        .db
        .execute("UPDATE ics_instances SET source_time='{}'", [])
        .unwrap();
    assert!(store.backup(dir.path()).is_err());
}

#[test]
fn large_native_document_and_paged_ranges() {
    let dir = tempdir().unwrap();
    let mut store = Store::open(dir.path().join("live")).unwrap();
    let ws = workspace(&mut store);
    let mut body = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\n".to_string();
    for n in 0..5000 {
        let rule = if n < 130 {
            "RRULE:FREQ=DAILY;COUNT=2\r\n"
        } else {
            ""
        };
        body.push_str(&format!("BEGIN:VEVENT\r\nUID:item{n}\r\nSUMMARY:Plan\r\nDTSTART:20260307T090000Z\r\nDURATION:PT1H\r\n{rule}END:VEVENT\r\n"));
    }
    body.push_str("END:VCALENDAR");
    let key = id();
    let doc = prepare(&mut store, &ws, &key, &body);
    assert_eq!(doc["summary"]["eventCount"], 5000);
    confirm(&mut store, &ws, &key).unwrap();
    publish(&mut store, &ws, &key);
    let range = |s: &mut Store, after| {
        request(
            &mut s.db,
            &ws,
            Request::Range {
                from: "2026-03-07".into(),
                to: "2026-03-09".into(),
                zone: "UTC".into(),
                after,
            },
        )
        .unwrap()
    };
    let first = range(&mut store, None);
    assert_eq!(first["complete"], false);
    let next = range(&mut store, Some(first["after"].as_str().unwrap().into()));
    assert_eq!(next["complete"], true);
    assert_eq!(
        store
            .db
            .query_row("SELECT count(*) FROM events", [], |r| r.get::<_, i64>(0))
            .unwrap(),
        5130
    );
}

#[test]
fn floating_time_in_chat_and_shared_workspace_keeps_one_uuid() {
    use crate::store::work::{Query, Scope};
    let dir = tempdir().unwrap();
    let mut store = Store::open(dir.path().join("live")).unwrap();
    let ws = workspace(&mut store);
    let other = id();
    mutation(
        &mut store,
        &ws,
        json!({"kind":"workspace","id":other,"name":"Other"}),
    )
    .unwrap();
    let key = id();
    let body="BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:private-id@mail.invalid\r\nSUMMARY:Floating\r\nDTSTART:20270101T003000\r\nDURATION:PT1H\r\nRRULE:FREQ=DAILY;COUNT=3\r\nEND:VEVENT\r\nEND:VCALENDAR";
    prepare(&mut store, &ws, &key, body);
    request(
        &mut store.db,
        &ws,
        Request::Confirm {
            id: key.clone(),
            destination: Destination::New {
                name: "Test".into(),
                space_ids: vec![ws.clone(), other.clone()],
                color: "blue".into(),
            },
        },
    )
    .unwrap();
    publish(&mut store, &ws, &key);
    let scope = Scope {
        spaces: vec![ws.clone(), other.clone()],
        today: "2027-01-01".into(),
        zone: "Europe/Moscow".into(),
    };
    let query = |args| Query::parse(&store.db, &scope, "find_meetings", args).unwrap();
    assert_eq!(query(json!({})).run(&store.db).unwrap()["complete"], false);
    let mut q = query(json!({"from":"2027-01-01","to":"2027-01-01"}));
    q.interval = Some(
        json!({"timeMin":"2026-12-31T21:00:00.000Z","timeMax":"2027-01-01T21:00:00.000Z","seriesStamp":q.series_stamp(&store.db).unwrap()}),
    );
    let mut virtual_range = q.clone();
    virtual_range.interval.as_mut().unwrap()["batches"] = json!([[], []]);
    let preview = virtual_range.run(&store.db).unwrap();
    assert_eq!(preview["items"].as_array().unwrap().len(), 1);
    assert_eq!(preview["items"][0]["computed"], true);
    assert_eq!(preview["items"][0]["start"], "2026-12-31T21:30:00.000Z");
    assert!(!store
        .db
        .prepare("SELECT 1 FROM ics_instances")
        .unwrap()
        .exists([])
        .unwrap());
    let tx = store.db.unchecked_transaction().unwrap();
    let mut budget = 5000;
    for (space, zone) in [(&ws, "UTC"), (&other, "Europe/Moscow")] {
        assert!(crate::store::ics::expand(
            &tx,
            space,
            "2027-01-01",
            "2027-01-02",
            zone,
            &mut budget
        )
        .unwrap());
    }
    tx.commit().unwrap();
    assert_eq!(budget, 4999);
    let output = q.run(&store.db).unwrap();
    assert_eq!(output["items"].as_array().unwrap().len(), 1);
    assert_eq!(output["items"][0]["start"], "2026-12-31T21:30:00.000Z");
    assert!(!output.to_string().contains("private-id"));
    let before = store.snapshot(&ws).unwrap();
    let other_event = store.snapshot(&other).unwrap()["events"][0].clone();
    assert_eq!(before["events"][0]["id"], other_event["id"]);
    assert_eq!(
        other_event["importKey"],
        "[\"private-id@mail.invalid\",\"floating:2027-01-01T00:30:00\"]"
    );
}

#[test]
fn accepts_full_size_file_without_staging_it_in_backup() {
    let dir = tempdir().unwrap();
    let mut store = Store::open(dir.path().join("live")).unwrap();
    let ws = workspace(&mut store);
    let id = id();
    let mut body = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nX-LOCAL:".to_owned();
    let tail="\r\nBEGIN:VEVENT\r\nUID:edge\r\nDTSTART:20261202T090000Z\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n";
    body.push_str(&"a".repeat(32 * 1024 * 1024 - body.len() - tail.len()));
    body.push_str(tail);
    assert_eq!(body.len(), 32 * 1024 * 1024);
    stage(&mut store, &ws, &id, &body).unwrap();
    let snapshot = store.backup(dir.path()).unwrap();
    let db = Connection::open(snapshot.join("plumb.sqlite3")).unwrap();
    assert_eq!(
        db.query_row("SELECT count(*) FROM calendar_imports", [], |r| r
            .get::<_, i64>(0))
            .unwrap(),
        0
    );
    let ready = request(&mut store.db, &ws, Request::Prepare { id: id.clone() }).unwrap();
    assert_eq!(ready["summary"]["eventCount"], 1);
    store
        .db
        .execute("UPDATE calendar_imports SET created=unixepoch()-86401", [])
        .unwrap();
    request(&mut store.db, &ws, Request::Status { id: None }).unwrap();
    assert!(store.db.prepare("SELECT 1 FROM calendar_imports WHERE state='cancelled' AND document IS NULL AND body IS NULL").unwrap().exists([]).unwrap());
}

#[test]
fn explicit_import_replacement_preserves_exceptions_and_tombstones() {
    let dir = tempdir().unwrap();
    let mut s = Store::open(dir.path().join("live")).unwrap();
    let ws = workspace(&mut s);
    let source=SOURCE.replace("FREQ=DAILY","FREQ=DAILY;BYDAY=MO,TU,WE,TH,FR,SA,SU\r\nRDATE;TZID=America/New_York:20260316T090000\r\nEXDATE;TZID=America/New_York:20260312T090000")
        .replace("END:VCALENDAR","BEGIN:VEVENT\r\nUID:item\r\nRECURRENCE-ID;TZID=America/New_York:20260318T090000\r\nSTATUS:CANCELLED\r\nEND:VEVENT\r\nBEGIN:VEVENT\r\nUID:item\r\nRECURRENCE-ID;TZID=America/New_York:20260319T090000\r\nDTSTART;TZID=America/New_York:20260319T130000\r\nDURATION:PT1H\r\nSUMMARY:Moved\r\nEND:VEVENT\r\nEND:VCALENDAR");
    let key = id();
    assert_eq!(prepare(&mut s, &ws, &key, &source)["state"], "ready");
    confirm(&mut s, &ws, &key).unwrap();
    publish(&mut s, &ws, &key);
    request(
        &mut s.db,
        &ws,
        Request::Range {
            from: "2026-03-07".into(),
            to: "2026-03-12".into(),
            zone: "UTC".into(),
            after: None,
        },
    )
    .unwrap();
    let snap = s.snapshot(&ws).unwrap();
    let events = &snap["events"];
    let anchor = &events[1];
    let series = &anchor["icsSeries"];
    assert_eq!(anchor["start"], "2026-03-07T14:00:00.000Z");
    assert_eq!(events[2]["start"], "2026-03-08T13:00:00.000Z");
    let note = id();
    mutation(&mut s,&ws,json!({"kind":"linkMeetingNote","noteId":note,"id":anchor["id"],"title":"Minutes","audio":true})).unwrap();
    mutation(
        &mut s,
        &ws,
        json!({"kind":"deleteEvent","id":events[3]["id"]}),
    )
    .unwrap();
    let change = json!({"kind":"setRecurrence","id":anchor["id"],"definition":{"title":"Plan","details":{},"allDay":false,"timeZone":"America/New_York","startTime":"09:00","endTime":"10:00","endDayOffset":0,"rule":{"version":1,"unit":"DAY","interval":2,"startDate":"2026-03-07"}}});
    let mut bad = change.clone();
    bad["definition"]["rule"]["startDate"] = json!("2026-03-08");
    assert!(mutation(&mut s, &ws, bad).is_err());
    for _ in 0..2 {
        mutation(&mut s, &ws, change.clone()).unwrap();
    }
    let after = s.snapshot(&ws).unwrap();
    assert_eq!(after["series"].as_array().unwrap().len(), 1);
    assert_eq!(after["series"][0]["id"], *series);
    assert_eq!(after["series"][0]["revision"], 1);
    assert_eq!(after["events"][1]["noteId"], note);
    let live = after["events"].as_array().unwrap();
    assert!(live.iter().any(|e| e["title"] == "Moved"));
    assert!(!live.iter().any(|e| e["id"] == events[2]["id"]));
    for day in ["2026-03-09", "2026-03-18"] {
        assert!(s
            .db
            .prepare("SELECT 1 FROM meeting_slots WHERE slot=? AND event_id IS NULL")
            .unwrap()
            .exists([day])
            .unwrap());
    }
    let backup = s.backup(dir.path()).unwrap();
    s.restore(&backup).unwrap();
    let mut edited = s.snapshot(&ws).unwrap()["events"][1].clone();
    assert!(edited["importKey"].is_null());
    for key in ["readOnly", "davWrite", "icsSeries", "sourceTime"] {
        edited.as_object_mut().unwrap().remove(key);
    }
    edited["noteId"] = Value::Null;
    edited["title"] = json!("Revised");
    mutation(&mut s, &ws, json!({"kind":"event","event":edited})).unwrap();
    assert_eq!(s.snapshot(&ws).unwrap()["events"][1]["title"], "Revised");
    mutation(
        &mut s,
        &ws,
        json!({"kind":"setRecurrence","id":anchor["id"],"definition":null}),
    )
    .unwrap();
    mutation(
        &mut s,
        &ws,
        json!({"kind":"deleteSeries","id":anchor["id"]}),
    )
    .unwrap();
    assert_eq!(s.snapshot(&ws).unwrap()["notes"][0]["id"], note);
}

#[test]
fn imported_seed_wall_minutes_preserve_seconds_and_second_fold() {
    for fold in [false, true] {
        let dir = tempdir().unwrap();
        let mut s = Store::open(dir.path().join("live")).unwrap();
        let ws = workspace(&mut s);
        let source = SOURCE
            .replace("America/New_York", "Asia/Kathmandu")
            .replace("090000", "090030")
            .replace("PT1H", "PT1H12S");
        let key = id();
        prepare(&mut s, &ws, &key, &source);
        confirm(&mut s, &ws, &key).unwrap();
        let cal = publish(&mut s, &ws, &key)["result"]["calendarId"]
            .as_str()
            .unwrap()
            .to_owned();
        request(
            &mut s.db,
            &ws,
            Request::Range {
                from: "2026-03-07".into(),
                to: "2026-03-09".into(),
                zone: "UTC".into(),
                after: None,
            },
        )
        .unwrap();
        let seed = s.snapshot(&ws).unwrap()["events"][1].clone();
        assert_eq!(seed["start"], "2026-03-07T03:15:30.000Z");
        let (zone, date, a, b) = if fold {
            mutation(&mut s,&ws,json!({"kind":"moveEvent","id":seed["id"],"previousStart":seed["start"],"previousEnd":seed["end"],"timeZone":"America/New_York","start":"2026-11-01T06:15:00.000Z","end":"2026-11-01T06:45:00.000Z","allDay":false})).unwrap();
            ("America/New_York", "2026-11-01", "01:15", "01:45")
        } else {
            ("Asia/Kathmandu", "2026-03-07", "09:00", "10:00")
        };
        let note = id();
        mutation(&mut s,&ws,json!({"kind":"linkMeetingNote","noteId":note,"id":seed["id"],"title":"Minutes","audio":true})).unwrap();
        let file = s.import_bytes("meeting.wav", b"RIFF1234WAVEdata").unwrap();
        let body = format!("Minutes /api/note-files/{}", file.id);
        mutation(&mut s,&ws,json!({"kind":"saveNote","id":note,"revision":0,"title":"Audio","markdown":body,"tags":[],"links":[]})).unwrap();
        let selected = |s: &mut Store| {
            s.snapshot(&ws).unwrap()["events"]
                .as_array()
                .unwrap()
                .iter()
                .find(|e| e["id"] == seed["id"])
                .unwrap()
                .clone()
        };
        let before = selected(&mut s);
        let change = json!({"kind":"setRecurrence","id":seed["id"],"definition":{"title":"Plan","details":{},"allDay":false,"timeZone":zone,"startTime":a,"endTime":b,"endDayOffset":0,"rule":{"version":1,"unit":"DAY","interval":1,"startDate":date}}});
        for (field, value) in [
            ("startTime", json!("01:14")),
            ("endTime", json!("11:00")),
            ("endDayOffset", json!(1)),
            ("timeZone", json!("UTC")),
        ] {
            let mut invalid = change.clone();
            invalid["definition"][field] = value;
            assert!(mutation(&mut s, &ws, invalid).is_err());
        }
        for _ in 0..2 {
            mutation(&mut s, &ws, change.clone()).unwrap();
        }
        let backup = s.backup(dir.path()).unwrap();
        s.restore(&backup).unwrap();
        let after = selected(&mut s);
        for k in ["id", "start", "end", "timeZone", "noteId"] {
            assert_eq!(after[k], before[k]);
        }
        assert_eq!(after["noteId"], note);
        assert_eq!(
            fs::read(
                s.root
                    .join("media")
                    .join(s.attachment(&file.id).unwrap().filename)
            )
            .unwrap(),
            b"RIFF1234WAVEdata"
        );
        assert_eq!(s.snapshot(&ws).unwrap()["notes"][0]["markdown"], body);
        assert_eq!(s.snapshot(&ws).unwrap()["series"][0]["revision"], 1);
        assert!(s
            .db
            .prepare("SELECT 1 FROM meeting_slots WHERE slot=? AND exception")
            .unwrap()
            .exists([date])
            .unwrap());
        if !fold {
            assert_eq!(
                s.snapshot(&ws).unwrap()["events"][2]["start"],
                "2026-03-08T03:15:00.000Z"
            );
        }
        let retry = id();
        prepare(&mut s, &ws, &retry, &source);
        assert_eq!(
            request(
                &mut s.db,
                &ws,
                Request::Check {
                    id: retry.clone(),
                    target: cal.clone()
                }
            )
            .unwrap()["duplicates"],
            2
        );
        request(
            &mut s.db,
            &ws,
            Request::Confirm {
                id: retry.clone(),
                destination: Destination::Existing { id: cal },
            },
        )
        .unwrap();
        assert_eq!(publish(&mut s, &ws, &retry)["result"]["added"], 0);
        assert_eq!(selected(&mut s), after);
    }
}

#[test]
fn imported_same_day_collision_is_atomic() {
    let dir = tempdir().unwrap();
    let mut s = Store::open(dir.path().join("live")).unwrap();
    let ws = workspace(&mut s);
    let key = id();
    let source = SOURCE.replace(
        "FREQ=DAILY",
        "FREQ=DAILY\r\nRDATE;TZID=America/New_York:20260307T120000",
    );
    prepare(&mut s, &ws, &key, &source);
    confirm(&mut s, &ws, &key).unwrap();
    publish(&mut s, &ws, &key);
    request(
        &mut s.db,
        &ws,
        Request::Range {
            from: "2026-03-07".into(),
            to: "2026-03-08".into(),
            zone: "UTC".into(),
            after: None,
        },
    )
    .unwrap();
    let snap = s.snapshot(&ws).unwrap();
    assert_eq!(snap["events"].as_array().unwrap().len(), 3);
    for e in &snap["events"].as_array().unwrap()[1..] {
        mutation(&mut s,&ws,json!({"kind":"linkMeetingNote","noteId":id(),"id":e["id"],"title":"Minutes","audio":true})).unwrap();
    }
    let before = s.snapshot(&ws).unwrap();
    let change = json!({"kind":"setRecurrence","id":snap["events"][1]["id"],"definition":{"allDay":false,"timeZone":"America/New_York","startTime":"09:00","endTime":"10:00","endDayOffset":0,"rule":{"version":1,"unit":"DAY","interval":1,"startDate":"2026-03-07"}}});
    for _ in 0..2 {
        assert!(matches!(
            mutation(&mut s, &ws, change.clone()),
            Err(crate::model::Error::Conflict)
        ));
        assert_eq!(s.snapshot(&ws).unwrap(), before);
    }
}
