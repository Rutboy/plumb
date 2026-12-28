use super::*;
use crate::store::{caldav as dav, work::Query};

fn seed(s: &mut Store) -> (String, String, String) {
    let ws = workspace(&s.db);
    let handle = Uuid::new_v4().to_string();
    s.db.execute("INSERT INTO dav_credentials VALUES(?)", [&handle])
        .unwrap();
    let calendar = |key: &str| dav::Calendar {
        key: key.into(),
        name: format!("Private calendar {key}"),
        primary: true,
        capabilities: json!({"read":true}),
    };
    dav::connect(
        &mut s.db,
        &ws,
        dav::Account {
            complete: true,
            provider: "CALDAV",
            identity: "private-source",
            login: "hidden-user",
            origin: "https://example.test",
            handle: &handle,
            revision: None,
        },
        &[calendar("A"), calendar("B")],
    )
    .unwrap();
    let cal = |key: &str| {
        s.db.query_row(
            "SELECT calendar_id FROM dav_calendars WHERE collection=?",
            [key],
            |r| r.get::<_, String>(0),
        )
        .unwrap()
    };
    let (a, b) = (cal("A"), cal("B"));
    let feed = Uuid::new_v4().to_string();
    s.db.execute(
        "INSERT INTO calendars(id,workspace_id,name) VALUES(?,?,'Private feed')",
        params![feed, ws],
    )
    .unwrap();
    s.db.execute("INSERT INTO ics_subscriptions(calendar_id,fingerprint,zone,revision,generation,last_success,next_poll) VALUES(?,lower(hex(randomblob(32))),'UTC',1,1,1,1)",[&feed]).unwrap();
    let mut ids = vec![];
    for (c, title) in [
        (&a, "VISIBLE_CANARY"),
        (&b, "HIDDEN_CANARY"),
        (&feed, "FEED_CANARY"),
    ] {
        let id = Uuid::new_v4().to_string();
        s.db.execute("INSERT INTO events(id,workspace_id,calendar_id,title,start,end,all_day,location,description) VALUES(?,?,?,?,'2026-03-19','2026-03-20',1,'','')",params![id,ws,c,title]).unwrap();
        ids.push(id);
    }
    select(s, &b, false);
    (a, b, ids[1].clone())
}
fn settings(s: &Store) -> Value {
    dav::settings(&s.db).unwrap()["integrations"][0].clone()
}
fn select(s: &mut Store, c: &str, enabled: bool) {
    let ws = workspace(&s.db);
    let rev = settings(s);
    dav::change(
        &mut s.db,
        "CALDAV",
        rev["revision"].as_str().unwrap(),
        Some((c, enabled, &ws)),
    )
    .unwrap();
}
fn allow(s: &mut Store, cal: &[&str]) {
    let rev = settings(s);
    dav::chat_access(
        &mut s.db,
        "CALDAV",
        rev["revision"].as_str().unwrap(),
        rev["chatRevision"].as_str().unwrap(),
        cal.iter().map(|id| id.to_string()).collect(),
    )
    .unwrap();
}
fn query(s: &Store, run: &str, name: &str, args: Value) -> Query {
    let mut q = Query::parse(&s.db, &context::load(&s.db, run).unwrap(), name, args).unwrap();
    q.bind(&s.db, run).unwrap();
    q
}

#[test]
fn ceiling_selection_revocation_and_identity() {
    let (_dir, mut s) = library();
    let (a, b, hidden) = seed(&mut s);
    let run = || Uuid::new_v4();
    let start = |s: &Store| admit(&s.db, send(run(), false), Provider::OpenAI).unwrap();
    let old = start(&s);
    allow(&mut s, &[&a]);
    select(&mut s, &b, true);
    let current = start(&s);
    let list = |r: &str, s: &Store| query(s, r, "find_meetings", json!({})).run(&s.db).unwrap();
    assert_eq!(list(&old, &s)["items"], json!([]));
    let page = list(&current, &s);
    assert_eq!(page["items"].as_array().unwrap().len(), 1);
    assert_eq!(page["accuracy"], "PARTIAL");
    assert_eq!(page["scope"], "AUTHORIZED_LOCAL_MEETINGS");
    for (name, args) in [
        ("get_meeting_context", json!({"meetingId":hidden})),
        ("find_meetings", json!({"calendarId":b})),
        (
            "query_work_context",
            json!({"meetingId":hidden,"operation":"MEETING_CONTENT"}),
        ),
        ("find_tasks", json!({"meetingId":hidden})),
    ] {
        assert!(query(&s, &current, name, args).run(&s.db).is_err());
    }
    let count = query(
        &s,
        &current,
        "aggregate_entities",
        json!({"entity":"meeting","hasNote":"no"}),
    );
    assert_eq!(count.run(&s.db).unwrap()["items"][0]["count"], 1);
    let stale = settings(&s);
    allow(&mut s, &[&a, &b]);
    assert!(count.run(&s.db).is_err());
    assert!(dav::chat_access(
        &mut s.db,
        "CALDAV",
        stale["revision"].as_str().unwrap(),
        stale["chatRevision"].as_str().unwrap(),
        vec![]
    )
    .is_err());
    let both = start(&s);
    assert_eq!(list(&both, &s)["items"].as_array().unwrap().len(), 2);
    let rev = settings(&s);
    allow(&mut s, &[&a, &b]);
    assert_eq!(settings(&s)["chatRevision"], rev["chatRevision"]);
    select(&mut s, &b, false);
    select(&mut s, &b, true);
    assert_eq!(settings(&s)["chatCalendarIds"], json!([a]));
    let job = dav::account(&s.db, "CALDAV").unwrap().unwrap();
    dav::catalog_failure(&mut s.db, &job, "timeout", 0).unwrap();
    assert_eq!(list(&start(&s), &s)["items"].as_array().unwrap().len(), 1);
    dav::catalog_failure(&mut s.db, &job, "identity", 0).unwrap();
    dav::catalog_failure(&mut s.db, &job, "timeout", 0).unwrap();
    assert_eq!(settings(&s)["chatCalendarIds"], json!([]));
    assert_eq!(list(&start(&s), &s)["items"], json!([]));
}

#[tokio::test]
async fn outgoing_calendar_data_and_late_revocation() {
    use crate::ai::Change;
    for mode in ["off", "late", "partial", "revoke"] {
        let (dir, mut s) = library();
        let (a, b, _) = seed(&mut s);
        if matches!(mode, "partial" | "revoke") {
            allow(&mut s, &[&a]);
        }
        let provider = Provider::OpenAI;
        let service = Service::fixture(dir.path());
        service
            .configure(Some(Change::Select {
                provider: Some(provider),
            }))
            .await
            .unwrap();
        service
            .configure(Some(Change::Save {
                provider,
                key: "fixture-only-test-key".into(),
            }))
            .await
            .unwrap();
        let id = admit(&s.db, send(Uuid::new_v4(), false), provider).unwrap();
        if mode == "late" {
            allow(&mut s, &[&a]);
        }
        select(&mut s, &b, true);
        let store = std::sync::Arc::new(std::sync::Mutex::new(s));
        let target = store.clone();
        let tool = |key: &str, name: &str, args: Value| json!([{"type":"function_call","name":name,"arguments":args.to_string(),"call_id":key}]);
        let mut script = vec![
            tool("find", "find_meetings", json!({})),
            tool("total", "aggregate_entities", json!({"entity":"meeting"})),
        ];
        let message = |text: &str| json!([{"type":"message","role":"assistant","status":"completed","content":[{"type":"output_text","text":text}]}]);
        if mode != "revoke" {
            if mode == "partial" {
                script.push(message("VISIBLE_CANARY"));
                script.push(message(&json!({"verdicts":[{"blockIndex":0,"status":"supported","support":[{"citationId":"c33","quote":"VISIBLE_CANARY"}]}]}).to_string()));
            } else {
                script.push(message("Local results"));
                script.push(message(
                    &json!({"verdicts":[{"blockIndex":0,"status":"non_factual","support":[]}]})
                        .to_string(),
                ));
            }
        }
        let (address, server) = observed_server(provider, false, None, script, move |n| {
            if mode == "revoke" && n == 1 {
                allow(&mut target.lock().unwrap(), &[]);
            }
        });
        let generation = service.0.lock().unwrap().generation;
        Run {
            store: &store,
            service: &service,
            id: id.clone(),
            generation,
            profile: service.profile().unwrap(),
            mock: Some(address),
            events: None,
        }
        .execute()
        .await;
        let requests = server.join().unwrap();
        let wire = json!(requests).to_string();
        for secret in [
            "HIDDEN_CANARY",
            "FEED_CANARY",
            "Private calendar",
            "hidden-user",
            "private-source",
        ] {
            assert!(!wire.contains(secret));
        }
        assert_eq!(
            wire.contains("VISIBLE_CANARY"),
            matches!(mode, "partial" | "revoke")
        );
        if mode == "partial" {
            assert!(requests[2].to_string().contains("PARTIAL"));
            let mut s = store.lock().unwrap();
            let row = rows(&s.db, &id, i64::MAX).unwrap()[0].clone();
            assert_eq!(row["status"], "completed", "{row}");
            let source = &row["sources"][0];
            assert_eq!(source["title"], "VISIBLE_CANARY", "{row}");
            assert!(context::meeting_source(&s.db, &id, source).is_ok());
            let historical = |s: &Store| {
                s.db.query_row("SELECT answer FROM chat_runs WHERE id=?", [&id], |r| {
                    r.get::<_, String>(0)
                })
                .unwrap()
            };
            let before = historical(&s);
            assert!(before.contains("неполными"));
            allow(&mut s, &[]);
            assert!(context::meeting_source(&s.db, &id, source).is_err());
            assert!(!provider::request(&s.db, &id, provider, false)
                .unwrap()
                .to_string()
                .contains("VISIBLE_CANARY"));
            assert_eq!(historical(&s), before);
        }
        if mode == "revoke" {
            assert_ne!(
                rows(&store.lock().unwrap().db, &id, i64::MAX).unwrap()[0]["status"],
                "completed"
            );
        }
    }
}

#[test]
fn shared_calendar_ceiling_and_empty_window() {
    let (_dir, mut s) = library();
    let (a, _, _) = seed(&mut s);
    let secondary = Uuid::new_v4().to_string();
    s.db.execute("INSERT INTO workspaces VALUES(?,'Second')", [&secondary])
        .unwrap();
    allow(&mut s, &[&a]);
    let start = || admit(&s.db, send(Uuid::new_v4(), false), Provider::OpenAI).unwrap();
    let earlier = start();
    s.db.execute(
        "INSERT INTO calendar_links(calendar_id,workspace_id) VALUES(?,?)",
        params![a, secondary],
    )
    .unwrap();
    let latest = start();
    let observed = query(&s, &latest, "find_meetings", json!({}));
    assert_eq!(
        observed.run(&s.db).unwrap()["items"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    let scoped = |run: &str| {
        query(&s, run, "find_meetings", json!({"spaceId":secondary}))
            .run(&s.db)
            .unwrap()
    };
    assert_eq!(scoped(&earlier)["items"], json!([]));
    assert_eq!(scoped(&latest)["items"].as_array().unwrap().len(), 1);
    let mut empty = query(
        &s,
        &latest,
        "aggregate_entities",
        json!({"entity":"meeting","from":"2040-03-19","to":"2040-03-19"}),
    );
    empty.interval = Some(
        json!({"batches":[[],[]],"timeMin":"2040-03-19T00:00:00.000Z","timeMax":"2040-03-20T00:00:00.000Z","seriesStamp":empty.series_stamp(&s.db).unwrap()}),
    );
    let result = empty.run(&s.db).unwrap();
    assert_eq!(result["items"][0]["count"], 0);
    assert_eq!(result["accuracy"], "PARTIAL");
    assert_eq!(result["complete"], false);
    s.db.execute(
        "DELETE FROM calendar_links WHERE workspace_id=?",
        [&secondary],
    )
    .unwrap();
    assert!(observed.run(&s.db).is_err());
    let limited = start();
    s.db.execute(
        "INSERT INTO calendar_links(calendar_id,workspace_id) VALUES(?,?)",
        params![a, secondary],
    )
    .unwrap();
    let evidence = context::Evidence {
        ceiling: limited,
        ..Default::default()
    };
    assert!(!evidence.covers(&s.db, &latest).unwrap());
}
