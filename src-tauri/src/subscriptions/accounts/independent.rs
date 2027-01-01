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
                assert_eq!(items.len(), 2);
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
            let single = |doc: &Value| {
                doc["items"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .find(|i| i["recurring"] == false)
                    .unwrap()["event"]["title"]
                    .clone()
            };
            assert_eq!(single(&v1), "Before");
            assert_eq!(single(&v2), "After");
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
        let deleted = writer::submit(&state, &ws, &intent).await.unwrap();
        assert_eq!(deleted["phase"], "confirmed", "{deleted}");
        assert_eq!(events(), json!([]));
        assert_eq!(remote().await.unwrap().status().as_u16(), 404);
        assert_eq!(
            state.store().unwrap().snapshot(&ws).unwrap()["notes"][0]["id"],
            note
        );
    };
    TEST_SECRETS
        .scope(
            Default::default(),
            writer::TEST_LOCATORS.scope(Default::default(), transport::TEST_ROOT.scope(cert, run)),
        )
        .await;
}
