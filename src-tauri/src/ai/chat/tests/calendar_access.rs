use super::*;
use crate::store::{caldav as dav, work::Query};

fn seed(s: &mut Store) -> (String, String, String) {
    let ws = workspace(&s.db);
    let handle = Uuid::new_v4().to_string();
    s.db.execute("INSERT INTO dav_credentials VALUES(?)", [&handle])
        .unwrap();
    let calendar = |key: &str| dav::Calendar {
        key: key.into(),
        name: if key == "A" {
            "Permission fixture A".into()
        } else {
            format!("Private calendar {key}")
        },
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
    for operation in ["MEETING_CONTENT", "MEETINGS_TASKS"] {
        let linked = query(
            &s,
            &current,
            "query_work_context",
            json!({"meetingId":page["items"][0]["id"],"operation":operation}),
        )
        .run(&s.db)
        .unwrap();
        assert_eq!(linked["accuracy"], "PARTIAL");
        assert_eq!(linked["coverageLimit"], "EXTERNAL_COVERAGE_UNKNOWN");
        let mixed = query(
            &s,
            &current,
            "query_work_context",
            json!({"meetingIds":[page["items"][0]["id"],hidden],"operation":operation}),
        )
        .run(&s.db)
        .unwrap();
        assert_eq!(mixed["scope"], "NO_AUTHORIZED_MEETINGS");
        assert_eq!(mixed["items"], json!([]));
    }
    for (name, args) in [
        ("get_meeting_context", json!({"meetingId":hidden})),
        ("find_meetings", json!({"calendarId":b})),
        (
            "query_work_context",
            json!({"meetingId":hidden,"operation":"MEETING_CONTENT"}),
        ),
        ("find_tasks", json!({"meetingId":hidden})),
    ] {
        let result = query(&s, &current, name, args).run(&s.db);
        if name == "find_tasks" {
            assert!(result.is_err());
        } else {
            let page = result.unwrap();
            assert_eq!(page["items"], json!([]));
            assert_eq!(page["accessLimit"], "EXTERNAL_SOURCE_OPT_IN_REQUIRED");
            assert!(!page.to_string().contains(&hidden));
        }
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
    for mode in [
        "off",
        "denied",
        "empty_cache",
        "late",
        "partial",
        "revoke",
        "withdraw_before_publish",
    ] {
        let (dir, mut s) = library();
        let (a, b, hidden) = seed(&mut s);
        if matches!(
            mode,
            "empty_cache" | "partial" | "revoke" | "withdraw_before_publish"
        ) {
            allow(&mut s, &[&a]);
        }
        if mode == "empty_cache" {
            s.db.execute("DELETE FROM events WHERE calendar_id=?", [&a])
                .unwrap();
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
        let source = if matches!(mode, "denied" | "empty_cache") {
            "EXTERNAL"
        } else {
            "ANY"
        };
        let mut script = vec![
            tool("find", "find_meetings", json!({"source":source})),
            tool(
                "total",
                "aggregate_entities",
                json!({"entity":"meeting","source":source}),
            ),
        ];
        let message = |text: &str| json!([{"type":"message","role":"assistant","status":"completed","content":[{"type":"output_text","text":text}]}]);
        if mode != "revoke" {
            if matches!(mode, "partial" | "withdraw_before_publish") {
                script.push(message("VISIBLE_CANARY"));
                script.push(message(&json!({"verdicts":[{"blockIndex":0,"status":"supported","support":[{"citationId":"c33","quote":"VISIBLE_CANARY"}]}]}).to_string()));
            } else {
                script.push(message("Встреч вообще нет."));
                script.push(message(
                    &json!({"verdicts":[{"blockIndex":0,"status":"non_factual","support":[]}]})
                        .to_string(),
                ));
            }
        }
        let (address, server) = observed_server(provider, false, None, script, move |n| {
            if (mode == "revoke" && n == 1) || (mode == "withdraw_before_publish" && n == 3) {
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
            speech_profile: service.speech_profile(),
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
            wire.contains("Permission fixture A"),
            matches!(mode, "partial" | "revoke" | "withdraw_before_publish")
        );
        assert!(!requests[0].to_string().contains("Permission fixture A"));
        assert_eq!(
            wire.contains("VISIBLE_CANARY"),
            matches!(mode, "partial" | "revoke" | "withdraw_before_publish")
        );
        if matches!(mode, "empty_cache" | "denied") {
            let denied = mode == "denied";
            let row = rows(&store.lock().unwrap().db, &id, i64::MAX).unwrap()[0].clone();
            assert_eq!(row["calendarAccessNotice"], denied);
            let answer = row["answer"].as_str().unwrap();
            assert!(!answer.contains("вообще нет"));
            assert!(
                answer.contains(if denied {
                    "недоступны"
                } else {
                    "неполными"
                }),
                "{answer}"
            );
            for request in &requests[1..3] {
                assert!(request.to_string().contains(if denied {
                    "NO_AUTHORIZED_MEETINGS"
                } else {
                    "AUTHORIZED_LOCAL_MEETINGS"
                }));
                assert!(!request
                    .to_string()
                    .contains("invalid_arguments_or_unavailable"));
            }
        }
        if matches!(mode, "off" | "late") {
            for request in &requests[1..3] {
                assert!(request.to_string().contains("LOCAL_MEETINGS_ONLY"));
            }
            let row = rows(&store.lock().unwrap().db, &id, i64::MAX).unwrap()[0].clone();
            assert_eq!(row["calendarAccessNotice"], true, "{row}");
            assert!(row["answer"].as_str().unwrap().contains("локальн"));
            assert!(!row["answer"].as_str().unwrap().contains("вообще нет"));
        }
        if mode == "partial" {
            assert!(requests[2].to_string().contains("PARTIAL"));
            let conversation = Uuid::parse_str(&id).unwrap();
            let follow = Uuid::new_v4();
            {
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
                assert!(context::check_action(&s.db, &id, &json!({})).is_ok());
                // Simulate a pre-upgrade mixed run. Older complete task reads
                // and meeting counts did not include a selection digest.
                let current: String =
                    s.db.query_row("SELECT proof FROM chat_proofs WHERE run=?", [&id], |r| {
                        r.get(0)
                    })
                    .unwrap();
                let tasks = query(&s, &id, "find_tasks", json!({}));
                let old_tasks = json!({"accuracy":"EXACT","items":[],"nextCursor":null,
                    "complete":true,"ambiguousTitles":false});
                let read = json!({"name":"find_tasks","args":{},"interval":null,
                    "calendarProof":tasks.calendar_proof,"hash":crate::ai::jobs::digest(old_tasks.to_string())});
                let mut total = query(
                    &s,
                    &id,
                    "aggregate_entities",
                    json!({"entity":"meeting","source":"ANY"}),
                )
                .run(&s.db)
                .unwrap();
                total.as_object_mut().unwrap().remove("selectionDigest");
                s.db.execute("UPDATE chat_proofs SET proof=json_set(proof,'$.reads[#]',json(?1),'$.reads[1].hash',?2) WHERE run=?3",
                    params![read.to_string(),crate::ai::jobs::digest(total.to_string()),id]).unwrap();
                assert!(context::meeting_source(&s.db, &id, source).is_ok());
                assert!(context::prove(&s.db, &id, &id, &Default::default(), true).is_err());
                let note = Uuid::new_v4().to_string();
                s.db.execute(
                    "INSERT INTO notes(id,workspace_id,title,markdown,checklist)
                     VALUES(?,?,'Added','- [ ] Changed',?)",
                    params![
                        note,
                        workspace(&s.db),
                        json!([{"id":Uuid::new_v4().to_string()}]).to_string()
                    ],
                )
                .unwrap();
                assert!(context::meeting_source(&s.db, &id, source).is_err());
                s.db.execute("DELETE FROM notes WHERE id=?", [&note])
                    .unwrap();
                assert!(context::meeting_source(&s.db, &id, source).is_ok());
                allow(&mut s, &[]);
                assert!(context::meeting_source(&s.db, &id, source).is_err());
                // Also retain the original revocation test on the current proof.
                s.db.execute(
                    "UPDATE chat_proofs SET proof=? WHERE run=?",
                    params![current, id],
                )
                .unwrap();
                assert!(context::check_action(&s.db, &id, &json!({})).is_err());
                assert!(context::meeting_source(&s.db, &id, source).is_err());
                assert!(!provider::request(&s.db, &id, provider, false)
                    .unwrap()
                    .to_string()
                    .contains("VISIBLE_CANARY"));
                assert_eq!(historical(&s), before);
                admit(
                    &s.db,
                    attachments::next_turn(
                        conversation,
                        conversation,
                        follow,
                        "Покажи продолжение",
                        false,
                    ),
                    provider,
                )
                .unwrap();
            }
            // The provider asks for the hidden UUID directly after withdrawal.
            // Neither the previous assistant message nor tool data may survive.
            let continuation = attachments::scripted_run(
                &store,
                &service,
                follow,
                vec![
                    tool("hidden", "get_meeting_context", json!({"meetingId":hidden})),
                    message("Источник недоступен."),
                ],
            )
            .await;
            let wire = json!(continuation).to_string();
            assert!(wire.contains("EXTERNAL_SOURCE_OPT_IN_REQUIRED"));
            assert!(!wire.contains("invalid_arguments_or_unavailable"));
            assert!(wire.contains("Earlier evidence unavailable"));
            for marker in [
                "Permission fixture A",
                "VISIBLE_CANARY",
                "HIDDEN_CANARY",
                "FEED_CANARY",
                "Private calendar",
                "hidden-user",
                "private-source",
            ] {
                assert!(!wire.contains(marker), "{marker} disclosed");
            }
        }
        if matches!(mode, "revoke" | "withdraw_before_publish") {
            let run = rows(&store.lock().unwrap().db, &id, i64::MAX).unwrap()[0].clone();
            assert!(!run.to_string().contains("VISIBLE_CANARY"));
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
    assert_eq!(result["emptySelection"], true);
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

#[test]
fn filtered_sources_intervals_and_virtual_series_are_scoped() {
    let (_dir, mut s) = library();
    let (a, b, _) = seed(&mut s);
    allow(&mut s, &[&a]);
    select(&mut s, &b, true);
    let ws = workspace(&s.db);
    let local = Uuid::new_v4().to_string();
    let series = Uuid::new_v4().to_string();
    s.db.execute(
        "INSERT INTO calendars(id,workspace_id,name) VALUES(?,?,'Local')",
        params![local, ws],
    )
    .unwrap();
    s.db.execute("INSERT INTO events(id,workspace_id,calendar_id,title,start,end,all_day,location,description) VALUES(?,?,?,'Morning','2026-03-19T07:00:00Z','2026-03-19T08:00:00Z',0,'Room','Plan')",params![Uuid::new_v4().to_string(),ws,local]).unwrap();
    let mut cmd = send(Uuid::new_v4(), false);
    if let Command::Send { zone, today, .. } = &mut cmd {
        *zone = "Europe/Moscow".into();
        *today = "2026-03-19".into();
    }
    let run = admit(&s.db, cmd, Provider::OpenAI).unwrap();
    let find = |a| query(&s, &run, "find_meetings", a);
    let native = find(json!({"source":"NATIVE"})).run(&s.db).unwrap();
    assert_eq!(native["accuracy"], "EXACT");
    assert_eq!(native["items"].as_array().unwrap().len(), 1);
    assert_eq!(native["items"][0]["durationMinutes"], 60.0);
    let total = query(
        &s,
        &run,
        "aggregate_entities",
        json!({"entity":"meeting","source":"NATIVE"}),
    )
    .run(&s.db)
    .unwrap();
    assert_eq!(total["items"][0]["count"], 1);
    assert_eq!(total["accuracy"], "EXACT");
    for source in ["EXTERNAL", "CALDAV"] {
        let r = find(json!({"source":source})).run(&s.db).unwrap();
        assert_eq!(r["accuracy"], "PARTIAL");
        assert_eq!(r["items"].as_array().unwrap().len(), 1);
        assert_eq!(r["items"][0]["provider"], "CALDAV");
        assert_eq!(r["items"][0]["calendarName"], "Permission fixture A");
        assert!(!r.to_string().contains("Private calendar B"));
    }
    let unavailable = find(json!({"source":"YANDEX"})).run(&s.db).unwrap();
    assert_eq!(unavailable["items"], json!([]));
    assert_eq!(
        unavailable["accessLimit"],
        "EXTERNAL_SOURCE_OPT_IN_REQUIRED"
    );
    let unknown = query(
        &s,
        &run,
        "aggregate_entities",
        json!({"entity":"meeting","source":"EXTERNAL","groupBy":"recurring"}),
    )
    .run(&s.db)
    .unwrap();
    assert_eq!(unknown["items"][1]["group"], "UNKNOWN");
    let filter = find(json!({"source":"EXTERNAL","recurrence":"NON_RECURRING"}))
        .run(&s.db)
        .unwrap();
    assert_eq!(filter["recurrenceLimit"], "EXTERNAL_RECURRENCE_UNKNOWN");
    assert_eq!(filter["items"], json!([]));
    let aggregate = query(
        &s,
        &run,
        "aggregate_entities",
        json!({"entity":"meeting","source":"ANY"}),
    );
    assert_eq!(aggregate.run(&s.db).unwrap()["items"][0]["count"], 2);
    assert_eq!(
        find(json!({"period":"UPCOMING_WEEK"})).window,
        Some(("2026-03-19".into(), "2026-03-25".into()))
    );
    assert_eq!(
        find(json!({"period":"PAST_WEEK"})).window,
        Some(("2026-03-12".into(), "2026-03-18".into()))
    );
    for (end, count) in [
        ("2026-03-19T10:00:00+03:00", 0),
        ("2026-03-19T10:01:00+03:00", 1),
    ] {
        let mut q = find(json!({"source":"NATIVE","start":"2026-03-19T09:00:00+03:00","end":end}));
        q.interval = Some(json!({"seriesStamp":q.series_stamp(&s.db).unwrap(),"batches":[[]]}));
        assert_eq!(
            q.run(&s.db).unwrap()["items"].as_array().unwrap().len(),
            count
        );
    }
    let definition = json!({"title":"Virtual","allDay":true,"startTime":"00:00","endTime":"00:00","endDayOffset":1,"timeZone":"UTC","rule":{"version":1,"unit":"DAY","interval":1,"startDate":"2026-03-01"}});
    s.db.execute(
        "INSERT INTO meeting_series(id,calendar_id,definition) VALUES(?,?,?)",
        params![series, local, definition.to_string()],
    )
    .unwrap();
    let incomplete = aggregate.run(&s.db).unwrap();
    assert!(incomplete["items"][0]["count"].is_null());
    assert!(incomplete["emptySelection"].is_null());
    let mut q = query(
        &s,
        &run,
        "get_meeting_context",
        json!({"seriesId":series,"slot":"2026-03-19"}),
    );
    q.interval = Some(
        json!({"seriesStamp":q.series_stamp(&s.db).unwrap(),"batches":[[{"seriesId":series,"revision":1,"slot":"2026-03-19","start":"2026-03-19","end":"2026-03-20"}]]}),
    );
    // A computed source has no physical event to fall back to. Its old
    // proof must still match when the entire reply fits on one page.
    let response = q.run(&s.db).unwrap();
    assert!(response.get("selectionDigest").is_none());
    assert!(response["nextCursor"].is_null());
    let virtual_row = response["items"][0].clone();
    assert_eq!(virtual_row["computed"], true);
    assert_eq!(virtual_row["rule"], definition["rule"]);
    assert_eq!(virtual_row["recurring"], true);
    assert_eq!(virtual_row["slot"], "2026-03-19");
    assert!(!s
        .db
        .prepare("SELECT 1 FROM meeting_slots WHERE series_id=?")
        .unwrap()
        .exists([&series])
        .unwrap());
    s.db.execute(
        "INSERT INTO meeting_slots(series_id,slot,exception) VALUES(?,'2026-03-19',1)",
        [&series],
    )
    .unwrap();
    assert!(q.run(&s.db).is_err());
}

#[test]
fn protected_links_do_not_turn_note_or_memory_into_calendar_access() {
    let (_dir, mut s) = library();
    let (a, b, hidden) = seed(&mut s);
    allow(&mut s, &[&a]);
    select(&mut s, &b, true);
    let allowed: String =
        s.db.query_row("SELECT id FROM events WHERE calendar_id=?", [&a], |r| {
            r.get(0)
        })
        .unwrap();
    let note = Uuid::new_v4().to_string();
    s.db.execute("INSERT INTO notes(id,workspace_id,title,markdown) VALUES(?,?,'Independent','Independent text')",params![note,workspace(&s.db)]).unwrap();
    for event in [&allowed, &hidden] {
        s.db.execute(
            "INSERT INTO meeting_notes VALUES(?,?)",
            params![event, note],
        )
        .unwrap();
    }
    let mut cmd = send(Uuid::new_v4(), false);
    let request = "Запомни сведения из встречи";
    if let Command::Send { text, .. } = &mut cmd {
        *text = request.into();
    }
    let id = admit(&s.db, cmd, Provider::OpenAI).unwrap();
    let links = query(&s, &id, "get_entity_connections", json!({"noteId":note}));
    let page = links.run(&s.db).unwrap();
    assert!(page.to_string().contains(&allowed));
    assert!(!page.to_string().contains(&hidden));
    assert!(!page.to_string().contains("HIDDEN_CANARY"));
    let mut e = context::Evidence {
        conversation: id.clone(),
        ceiling: id.clone(),
        ..Default::default()
    };
    memory::start(&s.db, &id, request, &mut e, &mut json!({"input":[]})).unwrap();
    e.reads
        .push((links, crate::ai::jobs::digest(page.to_string())));
    let args = json!({"requestJson":json!({"action":"save","quote":"VISIBLE_CANARY"}).to_string()});
    assert_eq!(
        memory::handle(&s.db, &mut e, &args, "copy"),
        Err(Error::Changed)
    );
    assert!(!s
        .db
        .prepare("SELECT 1 FROM memory_facts")
        .unwrap()
        .exists([])
        .unwrap());
    allow(&mut s, &[]);
    assert_eq!(e.check(&s.db), Err(Error::Changed));
    let next = admit(&s.db, send(Uuid::new_v4(), false), Provider::OpenAI).unwrap();
    let ordinary = query(&s, &next, "read_note_content", json!({"noteId":note}))
        .run(&s.db)
        .unwrap()
        .to_string();
    assert!(ordinary.contains("Independent text"));
    assert!(!ordinary.contains(&allowed) && !ordinary.contains(&hidden));
}

#[test]
fn scope_without_grants_is_independent_of_hidden_sources() {
    let (_dir, mut s) = library();
    let run = admit(&s.db, send(Uuid::new_v4(), false), Provider::OpenAI).unwrap();
    let pages = |s: &Store, run: &str| {
        ["ANY", "EXTERNAL", "CALDAV", "YANDEX", "NATIVE"].map(|source| {
            let find = query(s, run, "find_meetings", json!({"source":source}))
                .run(&s.db)
                .unwrap();
            let agg = query(
                s,
                run,
                "aggregate_entities",
                json!({"source":source,"entity":"meeting"}),
            )
            .run(&s.db)
            .unwrap();
            if source == "NATIVE" {
                assert_eq!(find["accuracy"], "EXACT");
                assert_eq!(agg["items"][0]["count"], 0);
                assert_eq!(agg["accuracy"], "EXACT");
                assert!(agg["accessLimit"].is_null());
            } else {
                for page in [&find, &agg] {
                    assert_eq!(page["accuracy"], "PARTIAL");
                    assert_eq!(page["complete"], false);
                    assert_eq!(page["accessLimit"], "EXTERNAL_SOURCE_OPT_IN_REQUIRED");
                    assert!(page["coverageLimit"].is_null());
                }
                if source == "ANY" {
                    assert_eq!(agg["scope"], "LOCAL_MEETINGS_ONLY");
                    assert_eq!(agg["items"][0]["count"], 0);
                } else {
                    assert_eq!(agg["scope"], "NO_AUTHORIZED_MEETINGS");
                    assert_eq!(agg["items"], json!([]));
                }
            }
            (find, agg)
        })
    };
    let before = pages(&s, &run);
    let (_, _, hidden) = seed(&mut s);
    let after = admit(&s.db, send(Uuid::new_v4(), false), Provider::OpenAI).unwrap();
    assert_eq!(before, pages(&s, &after));
    for (name, args) in [
        ("get_meeting_context", json!({})),
        ("query_work_context", json!({"operation":"MEETINGS_TASKS"})),
        ("query_work_context", json!({"operation":"MEETING_CONTENT"})),
    ] {
        let direct = |id: &str| {
            let mut args = args.clone();
            args["meetingId"] = json!(id);
            query(&s, &after, name, args).run(&s.db).unwrap()
        };
        let page = direct(&hidden);
        assert_eq!(page, direct(&Uuid::new_v4().to_string()));
        assert_eq!(page["items"], json!([]));
        assert_eq!(page["accessLimit"], "EXTERNAL_SOURCE_OPT_IN_REQUIRED");
    }
}
