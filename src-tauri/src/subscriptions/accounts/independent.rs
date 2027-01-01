//! Opt-in, against the disposable server created by scripts/calendar-drill.py.
use super::*;
use crate::subscriptions::{parse, transport, wire};
use tokio_native_tls::native_tls::Certificate;

fn fixture() -> (String, Certificate) {
    let port: u16 = std::env::var("PLUMB_DRILL_PORT").unwrap().parse().unwrap();
    let pem = std::fs::read(std::env::var_os("PLUMB_DRILL_CA").unwrap()).unwrap();
    (
        format!("https://fixture.example.test:{port}/"),
        Certificate::from_pem(&pem).unwrap(),
    )
}

#[tokio::test]
#[ignore = "requires scripts/calendar-drill.py"]
async fn two_https_feeds() {
    let (base, cert) = fixture();
    transport::TEST_ROOT
        .scope(cert, async {
            let control = transport::normalize(&format!("{base}control.ics")).unwrap();
            let mutable = transport::normalize(&format!("{base}mutable.ics")).unwrap();
            let get = |url| transport::get(url, None, None, || true);
            let read = |response: transport::Response| parse(response.body.unwrap(), "UTC".into());
            let before = read(get(control.clone()).await.unwrap()).await.unwrap();
            let v1 = read(get(mutable.clone()).await.unwrap()).await.unwrap();
            assert!(matches!(get(mutable.clone()).await, Err(("retry", _))));
            assert!(read(get(mutable.clone()).await.unwrap()).await.is_err());
            let v2 = read(get(mutable.clone()).await.unwrap()).await.unwrap();
            assert!(matches!(get(mutable).await, Err(("access", _))));
            assert_eq!(before, read(get(control).await.unwrap()).await.unwrap());
            assert_eq!(before["items"][0]["event"]["title"], "Control");
            let expand = |doc: &Value| {
                let items = doc["items"].as_array().unwrap();
                assert_eq!(items.len(), 3);
                let series = items.iter().find(|i| i["uid"] == "rec").unwrap();
                let rows = Engine::new()
                    .unwrap()
                    .expand(&series.to_string(), "[]", "2027-03-01", "2027-03-06", "UTC")
                    .unwrap();
                assert_eq!(rows.len(), 3);
                rows
            };
            let old = expand(&v1);
            let current = expand(&v2);
            let moved = current.iter().find(|r| r["title"] == "Moved").unwrap();
            let original = old
                .iter()
                .find(|r| r["start"] == "2027-03-02T09:00:00.000Z")
                .unwrap();
            assert!(original["sourceInstanceId"].is_string());
            assert_eq!(moved["sourceInstanceId"], original["sourceInstanceId"]);
            assert_eq!(moved["start"], "2027-03-04T09:00:00.000Z");
            let single = |doc: &Value, uid: &str| {
                doc["items"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .find(|i| i["recurring"] == false && i["uid"] == uid)
                    .unwrap()["event"]["title"]
                    .clone()
            };
            assert_eq!(single(&v1, "removed"), "Before");
            assert_eq!(single(&v2, "added"), "After");
            assert_eq!(single(&v1, "stable"), "Draft");
            assert_eq!(single(&v2, "stable"), "Revised");
        })
        .await;
}

#[tokio::test]
#[ignore = "requires scripts/calendar-drill.py"]
async fn radicale_calendar() {
    let (base, cert) = fixture();
    let client = reqwest::Client::builder()
        .https_only(true)
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .retry(reqwest::retry::never())
        .resolve("fixture.example.test", "127.0.0.1:0".parse().unwrap())
        .add_root_certificate(reqwest::Certificate::from_der(&cert.to_der().unwrap()).unwrap())
        .timeout(Duration::from_secs(10))
        .build()
        .unwrap();
    let run = async {
        let dir = tempfile::tempdir().unwrap();
        let (state, ws) = wire::library(dir.path());
        let secret = Secret {
            provider: "CALDAV".into(),
            login: "tester".into(),
            password: "synthetic-pass".into(),
            server: format!("{base}tester/drill/"),
        };
        connect(&state, &ws, secret, None).await.unwrap();
        let data = db::settings(&state.store().unwrap().db).unwrap();
        let account = &data["integrations"][0];
        let fresh = || uuid::Uuid::new_v4().to_string();
        let request = fresh();
        let mut intent:db::writes::Intent=serde_json::from_value(json!({
                "requestId":request,"calendar":account["selectedCalendarIds"][0],"revision":account["revision"],
                "scope":"instance","day":"2027-03-01","input":{"requestId":request,"date":"2027-03-01",
                "endDate":"2027-03-01","startTime":"09:00","endTime":"10:00","allDay":false,"timeZone":"UTC","title":"First"}
            })).unwrap();
        let events = || state.store().unwrap().snapshot(&ws).unwrap()["events"].clone();
        let created = writer::submit(&state, &ws, &intent).await.unwrap();
        assert_eq!(created["phase"], "confirmed", "{created}");
        assert_eq!(writer::submit(&state, &ws, &intent).await.unwrap(), created);
        let uid: String = state
            .store()
            .unwrap()
            .db
            .query_row(
                "SELECT new_uid FROM dav_writes WHERE request=?",
                [&request],
                |r| r.get(0),
            )
            .unwrap();
        let remote = || {
            client
                .get(format!("{base}tester/drill/{uid}.ics"))
                .basic_auth("tester", Some("synthetic-pass"))
                .send()
        };
        let body = remote()
            .await
            .unwrap()
            .error_for_status()
            .unwrap()
            .text()
            .await
            .unwrap();
        assert!(body.contains(&format!("UID:{uid}")) && body.contains("20270301T090000"));
        let first = events()[0].clone();
        assert_eq!(first["title"], "First");
        let id = first["id"].as_str().unwrap();
        let note = fresh();
        state.store().unwrap().mutate(&ws,serde_json::from_value(json!({"kind":"linkMeetingNote","noteId":note,"id":id,"title":"Materials","audio":true})).unwrap()).unwrap();
        intent.event = Some(id.into());
        intent.expected_etag = Some(first["davWrite"]["etag"].as_str().unwrap().into());
        intent.request_id = fresh();
        intent.input.as_object_mut().unwrap().remove("requestId");
        intent.input["action"] = json!("move");
        intent.input["startTime"] = json!("10:00");
        intent.input["endTime"] = json!("11:00");
        intent.input["seriesTimeChanged"] = json!(true);
        intent.input["acknowledgeGuests"] = json!(false);
        let changed = writer::submit(&state, &ws, &intent).await.unwrap();
        assert_eq!(changed["phase"], "confirmed", "{changed}");
        assert_eq!(writer::submit(&state, &ws, &intent).await.unwrap(), changed);
        let second = events()[0].clone();
        let body = remote()
            .await
            .unwrap()
            .error_for_status()
            .unwrap()
            .text()
            .await
            .unwrap();
        assert!(body.contains(&format!("UID:{uid}")) && body.contains("DTSTART:20270301T100000"));
        assert_eq!(second["id"], id);
        assert_eq!(second["noteId"], note);
        assert_eq!(second["start"], "2027-03-01T10:00:00.000Z");
        intent.expected_etag = Some(second["davWrite"]["etag"].as_str().unwrap().into());
        intent.request_id = fresh();
        intent.input = json!({"action":"delete","acknowledgeGuests":false});
        // Another client wins while the old projection is open. An attempt
        // to delete against stale evidence must stop before any further PUT/DELETE.
        let updated = body.replace("SUMMARY:First", "SUMMARY:Concurrent");
        assert_ne!(body, updated);
        client
            .put(format!("{base}tester/drill/{uid}.ics"))
            .basic_auth("tester", Some("synthetic-pass"))
            .header("If-Match", intent.expected_etag.as_deref().unwrap())
            .header("Content-Type", "text/calendar; charset=utf-8")
            .body(updated)
            .send()
            .await
            .unwrap()
            .error_for_status()
            .unwrap();
        let stale = writer::submit(&state, &ws, &intent).await.unwrap();
        assert_eq!(stale["phase"], "failed", "{stale}");
        assert_eq!(stale["problem"], "conflict", "{stale}");
        assert_eq!(writer::submit(&state, &ws, &intent).await.unwrap(), stale);
        assert!(remote()
            .await
            .unwrap()
            .error_for_status()
            .unwrap()
            .text()
            .await
            .unwrap()
            .contains("SUMMARY:Concurrent"));
        assert_eq!(events()[0]["noteId"], note);

        intent.refresh = true;
        intent.request_id = fresh();
        let read = writer::submit(&state, &ws, &intent).await.unwrap();
        assert_eq!(read["phase"], "confirmed", "{read}");
        let latest = events()[0].clone();
        assert_eq!(latest["id"], id);
        assert_eq!(latest["noteId"], note);
        assert_eq!(latest["title"], "Concurrent");
        assert_ne!(latest["davWrite"]["etag"], second["davWrite"]["etag"]);
        intent.expected_etag = Some(latest["davWrite"]["etag"].as_str().unwrap().into());
        intent.refresh = false;
        intent.request_id = fresh();
        let deleted = writer::submit(&state, &ws, &intent).await.unwrap();
        assert_eq!(deleted["phase"], "confirmed", "{deleted}");
        assert_eq!(writer::submit(&state, &ws, &intent).await.unwrap(), deleted);
        assert_eq!(events(), json!([]));
        assert_eq!(remote().await.unwrap().status().as_u16(), 404);
        assert_eq!(
            state.store().unwrap().snapshot(&ws).unwrap()["notes"][0]["id"],
            note
        );
        // Exercise the same writing service against an independent server
        // for a series and its exceptions, retaining the original occurrence.
        let series_request = fresh();
        intent.request_id = series_request.clone();
        intent.event = None;
        intent.expected_etag = None;
        intent.input = json!({
            "requestId":series_request,"title":"Studio","date":"2027-03-01","endDate":"2027-03-01",
            "startTime":"09:00","endTime":"10:00","allDay":false,"timeZone":"UTC",
            "recurrence":{"version":1,"unit":"DAY","interval":1,"startDate":"2027-03-01"}
        });
        let receipt = writer::submit(&state, &ws, &intent).await.unwrap();
        assert_eq!(receipt["phase"], "confirmed", "{receipt}");
        assert_eq!(writer::submit(&state, &ws, &intent).await.unwrap(), receipt);
        let series_uid: String = state
            .store()
            .unwrap()
            .db
            .query_row(
                "SELECT new_uid FROM dav_writes WHERE request=?",
                [&series_request],
                |r| r.get(0),
            )
            .unwrap();
        assert_ne!(series_uid, uid);
        let read_series = || {
            client
                .get(format!("{base}tester/drill/{series_uid}.ics"))
                .basic_auth("tester", Some("synthetic-pass"))
                .send()
        };
        let data = read_series()
            .await
            .unwrap()
            .error_for_status()
            .unwrap()
            .text()
            .await
            .unwrap();
        assert!(data.contains(&format!("UID:{series_uid}")) && data.contains("RRULE:FREQ=DAILY"));
        let series = events();
        let first = &series[0];
        assert!(series.as_array().unwrap().len() > 30);
        assert_eq!(first["start"], "2027-03-01T09:00:00.000Z");
        let material = fresh();
        state.store().unwrap().mutate(&ws,serde_json::from_value(json!({
            "kind":"linkMeetingNote","noteId":material,"id":first["id"],"title":"Series materials","audio":true
        })).unwrap()).unwrap();
        let audio = crate::tests::silence_wav();
        let file = state
            .store()
            .unwrap()
            .import_bytes("series.wav", &audio)
            .unwrap();
        let minutes = format!("Series minutes /api/note-files/{}", file.id);
        state
            .store()
            .unwrap()
            .mutate(
                &ws,
                serde_json::from_value(json!({
                    "kind":"saveNote","id":material,"revision":0,"title":"Series materials",
                    "markdown":minutes,"tags":[],"links":[]
                }))
                .unwrap(),
            )
            .unwrap();
        intent.event = Some(first["id"].as_str().unwrap().into());
        intent.scope = "series".into();
        intent.request_id = fresh();
        intent.expected_etag = Some(first["davWrite"]["etag"].as_str().unwrap().into());
        intent.input = json!({"action":"move","seriesTimeChanged":true,"title":"Rehearsal",
            "date":"2027-03-01","endDate":"2027-03-01","startTime":"10:30","endTime":"12:00",
            "allDay":false,"timeZone":"UTC","acknowledgeGuests":false});
        let edit = writer::submit(&state, &ws, &intent).await.unwrap();
        assert_eq!(edit["phase"], "confirmed", "{edit}");
        let data = read_series()
            .await
            .unwrap()
            .error_for_status()
            .unwrap()
            .text()
            .await
            .unwrap();
        for field in [
            "SUMMARY:Rehearsal",
            "DTSTART:20270301T103000",
            "DTEND:20270301T120000",
            "RRULE:FREQ=DAILY",
        ] {
            assert!(data.contains(field), "{field}: {data}");
        }
        let edited = events();
        assert_eq!(edited[0]["id"], first["id"]);
        assert_eq!(edited[0]["noteId"], material);
        assert_eq!(edited[0]["start"], "2027-03-01T10:30:00.000Z");
        assert_eq!(edited[0]["end"], "2027-03-01T12:00:00.000Z");
        intent.scope = "instance".into();
        intent.request_id = fresh();
        intent.expected_etag = Some(edited[0]["davWrite"]["etag"].as_str().unwrap().into());
        intent.input["date"] = json!("2027-03-03");
        intent.input["endDate"] = json!("2027-03-03");
        intent.input["startTime"] = json!("14:00");
        intent.input["endTime"] = json!("15:30");
        let moved = writer::submit(&state, &ws, &intent).await.unwrap();
        assert_eq!(moved["phase"], "confirmed", "{moved}");
        let data = read_series()
            .await
            .unwrap()
            .error_for_status()
            .unwrap()
            .text()
            .await
            .unwrap();
        assert!(
            data.contains("RECURRENCE-ID:20270301T103000")
                && data.contains("DTSTART:20270303T140000"),
            "{data}"
        );
        let current = events();
        let mut matches = current
            .as_array()
            .unwrap()
            .iter()
            .filter(|row| row["id"] == first["id"]);
        let row = matches.next().unwrap();
        assert!(matches.next().is_none());
        assert_eq!(row["importKey"], edited[0]["importKey"]);
        assert_eq!(row["start"], "2027-03-03T14:00:00.000Z");
        assert_eq!(row["noteId"], material);
        intent.request_id = fresh();
        intent.expected_etag = Some(row["davWrite"]["etag"].as_str().unwrap().into());
        intent.input = json!({"action":"delete","acknowledgeGuests":false});
        let cancelled = writer::submit(&state, &ws, &intent).await.unwrap();
        assert_eq!(cancelled["phase"], "confirmed", "{cancelled}");
        let data = read_series()
            .await
            .unwrap()
            .error_for_status()
            .unwrap()
            .text()
            .await
            .unwrap();
        assert!(
            data.contains("RECURRENCE-ID:20270301T103000") && data.contains("STATUS:CANCELLED")
        );
        let remaining = events();
        assert!(remaining
            .as_array()
            .unwrap()
            .iter()
            .all(|row| row["id"] != first["id"]));
        intent.scope = "series".into();
        intent.request_id = fresh();
        intent.event = Some(remaining[0]["id"].as_str().unwrap().into());
        intent.expected_etag = Some(remaining[0]["davWrite"]["etag"].as_str().unwrap().into());
        let removed = writer::submit(&state, &ws, &intent).await.unwrap();
        assert_eq!(removed["phase"], "confirmed", "{removed}");
        assert_eq!(writer::submit(&state, &ws, &intent).await.unwrap(), removed);
        assert_eq!(read_series().await.unwrap().status().as_u16(), 404);
        assert_eq!(events(), json!([]));
        let verify_materials = |store: &crate::Store| {
            assert!(store
                .db
                .prepare("SELECT 1 FROM notes WHERE id=? AND deleted_at IS NULL AND markdown=?")
                .unwrap()
                .exists(rusqlite::params![material, minutes])
                .unwrap());
            assert!(store
                .db
                .prepare("SELECT 1 FROM pending_audio_entries WHERE note_id=?")
                .unwrap()
                .exists([&note])
                .unwrap());
            let attachment = store.attachment(&file.id).unwrap();
            assert_eq!(
                std::fs::read(store.root.join("media").join(attachment.filename)).unwrap(),
                audio
            );
        };
        verify_materials(&state.store().unwrap());
        let backup = state.store().unwrap().backup(dir.path()).unwrap();
        drop(state);
        let reopened = crate::Store::open(dir.path().join("library")).unwrap();
        verify_materials(&reopened);
        let mut restored = crate::Store::open(dir.path().join("restored")).unwrap();
        restored.restore(&backup).unwrap();
        verify_materials(&restored);
        assert!(restored.snapshot(&ws).unwrap()["events"]
            .as_array()
            .unwrap()
            .is_empty());
    };
    TEST_SECRETS
        .scope(
            Default::default(),
            writer::TEST_LOCATORS.scope(Default::default(), transport::TEST_ROOT.scope(cert, run)),
        )
        .await;
}
