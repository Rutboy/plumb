use super::*;
use crate::ai::Change;
use std::path::Path;
use std::sync::Mutex;

const ZONE: &str = "America/Los_Angeles";
const TODAY: &str = "2026-03-09";
const ORIGIN: &str = "Fixture canonical paragraph.";
const SOURCE_TITLE: &str = "Search fixture source";
const TARGET_TITLE: &str = "Search fixture target";
const PRIVATE_TITLE: &str = "Fixture only in the other workspace";

struct Fixture {
    space: String,
    other_space: String,
    source: String,
    target: String,
    next_day: String,
    journal: String,
    prior_journal: String,
    card: String,
    task: String,
    other_task: String,
    board: String,
    column: String,
    empty_column: String,
    list: String,
}

fn id() -> String {
    Uuid::new_v4().to_string()
}

impl Fixture {
    fn seed(db: &Connection) -> Self {
        let f = Self {
            space: id(),
            other_space: id(),
            source: id(),
            target: id(),
            next_day: id(),
            journal: id(),
            prior_journal: id(),
            card: id(),
            task: id(),
            other_task: id(),
            board: id(),
            column: id(),
            empty_column: id(),
            list: id(),
        };
        let tx = db.unchecked_transaction().unwrap();
        tx.execute(
            "INSERT INTO workspaces(id,name) VALUES(?,'Fixture first workspace'),(?,'Fixture second workspace')",
            params![f.space, f.other_space],
        )
        .unwrap();
        let other_board = id();
        for (folder, space, title, mode) in [
            (&f.board, &f.space, "Fixture first board", "BOARD"),
            (
                &other_board,
                &f.other_space,
                "Fixture second board",
                "BOARD",
            ),
            (&f.list, &f.space, "Fixture list", "LIST"),
        ] {
            tx.execute(
                "INSERT INTO folders(id,workspace_id,name) VALUES(?,?,?)",
                params![folder, space, title],
            )
            .unwrap();
            tx.execute(
                "INSERT INTO folder_preferences(folder_id,view_mode) VALUES(?,?)",
                params![folder, mode],
            )
            .unwrap();
        }
        for (n, column) in [&f.column, &f.empty_column].into_iter().enumerate() {
            tx.execute(
                "INSERT INTO kanban_columns(id,folder_id,name,position) VALUES(?,?,?,?)",
                params![column, f.board, format!("Fixture column {n}"), n as i64],
            )
            .unwrap();
        }
        // On this DST transition the half-open March 8 interval is 08:00Z to
        // 07:00Z. All three rows are controlled independently of the store.
        for (note, title, created, modified) in [
            (
                &f.source,
                SOURCE_TITLE,
                "2026-03-07T22:00:00.001Z",
                "2026-03-08T08:00:00.000Z",
            ),
            (
                &f.target,
                TARGET_TITLE,
                "2026-03-07T22:00:00.000Z",
                "2026-03-09T06:59:59.999Z",
            ),
            (
                &f.next_day,
                "Search fixture next day",
                "2026-03-07T21:59:59.999Z",
                "2026-03-09T07:00:00.000Z",
            ),
        ] {
            tx.execute(
                "INSERT INTO notes(id,workspace_id,title,created_at,modified_at) VALUES(?,?,?,?,?)",
                params![note, f.space, title, created, modified],
            )
            .unwrap();
        }
        let md = format!(
            "{ORIGIN}\n\n[[{TARGET_TITLE}|Primary]] [[{TARGET_TITLE}|Secondary]]\n\n[[2026-03-08|Journal day]]\n\n`[[Ignored code]]`"
        );
        let bindings = json!([
            {"kind":"WIKI","ordinal":0,"targetId":f.target},
            {"kind":"WIKI","ordinal":1,"targetId":f.target}
        ]);
        tx.execute(
            "UPDATE notes SET markdown=?, wiki_bindings=?, revision=1 WHERE id=?",
            params![md, bindings.to_string(), f.source],
        )
        .unwrap();
        for (note, day) in [
            (id(), "2026-03-01"),
            (f.prior_journal.clone(), "2026-03-02"),
            (f.journal.clone(), "2026-03-08"),
            (id(), TODAY),
        ] {
            tx.execute(
                "INSERT INTO notes(id,workspace_id,day,markdown) VALUES(?,?,?,'Fixture Journal text')",
                params![note, f.space, day],
            )
            .unwrap();
        }
        for (note, space, folder, title, task, body) in [
            (
                f.card.clone(),
                &f.space,
                &f.board,
                "Fixture assigned card",
                f.task.clone(),
                "- [ ] Verify first board",
            ),
            (
                id(),
                &f.space,
                &f.board,
                "Fixture unassigned card",
                id(),
                "- [x] Already done",
            ),
            (
                id(),
                &f.other_space,
                &other_board,
                "Fixture second board card",
                f.other_task.clone(),
                "- [ ] Verify second board",
            ),
            (
                id(),
                &f.space,
                &f.list,
                "Fixture list record",
                id(),
                "- [ ] Verify list only",
            ),
        ] {
            let checklist = json!([{"id":task,"plannedDate":"2026-03-08"}]).to_string();
            tx.execute(
                "INSERT INTO notes(id,workspace_id,folder_id,title,markdown,checklist)
                 VALUES(?,?,?,?,?,?)",
                params![note, space, folder, title, body, checklist],
            )
            .unwrap();
        }
        tx.execute(
            "INSERT INTO card_positions VALUES(?,?,?,0)",
            params![f.card, f.board, f.column],
        )
        .unwrap();
        tx.execute(
            "INSERT INTO notes(id,workspace_id,title) VALUES(?,?,?)",
            params![id(), f.other_space, PRIVATE_TITLE],
        )
        .unwrap();
        tx.execute(
            "INSERT INTO notes(id,workspace_id,title) VALUES(?,?,'Fixture imported note')",
            params![id(), f.space],
        )
        .unwrap();
        tx.commit().unwrap();
        f
    }
}

fn message(text: &str) -> Value {
    json!([{"type":"message","role":"assistant","status":"completed","content":[{"type":"output_text","text":text}]}])
}

fn tool(name: &str, args: &Value, step: usize) -> Value {
    let schema = crate::store::work::schemas()
        .into_iter()
        .find(|t| t["name"] == name)
        .unwrap();
    let mut full = schema["parameters"]["properties"]
        .as_object()
        .unwrap()
        .keys()
        .map(|field| (field.clone(), Value::Null))
        .collect::<serde_json::Map<_, _>>();
    for (field, value) in args.as_object().unwrap() {
        assert!(full.contains_key(field), "Missing {name}.{field}");
        full.insert(field.clone(), value.clone());
    }
    full.insert("requestedChanges".into(), json!([]));
    json!([{"type":"function_call","name":name,"arguments":json!(full).to_string(),"call_id":format!("read-{step}")}])
}

fn reviewer(support: &[(usize, Value)]) -> Value {
    let proof: Vec<_> = support
        .iter()
        .map(|(index, quote)| {
            let quote = quote
                .as_str()
                .map_or_else(|| quote.to_string(), str::to_owned);
            json!({"citationId":format!("c{}", 33 + index),"quote":quote})
        })
        .collect();
    message(
        &json!({"verdicts":[{"blockIndex":0,"status":"supported","support":proof}],"exactUserRequest":false})
            .to_string(),
    )
}

async fn service(profile: &Path, provider: Provider) -> Service {
    let service = Service::fixture(profile);
    service
        .configure(Some(Change::Select {
            provider: Some(provider),
        }))
        .await
        .unwrap();
    service
        .configure(Some(Change::Save {
            provider,
            key: "loopback-stage4-only".into(),
        }))
        .await
        .unwrap();
    service
}

fn start(store: &Mutex<Store>, scope: &str, prompt: &str, provider: Provider) -> Uuid {
    let run = Uuid::new_v4();
    let mut cmd = send(run, false);
    if let Command::Send {
        text,
        scope: requested_scope,
        today,
        zone,
        ..
    } = &mut cmd
    {
        *text = prompt.into();
        *requested_scope = scope.into();
        *today = TODAY.into();
        *zone = ZONE.into();
    }
    let db = &store.lock().unwrap().db;
    admit(db, cmd, provider).unwrap();
    run
}

async fn execute(
    store: &Mutex<Store>,
    service: &Service,
    run: Uuid,
    address: std::net::SocketAddr,
) {
    let generation = service.0.lock().unwrap().generation;
    Run {
        store,
        service,
        id: run.to_string(),
        generation,
        profile: service.profile().unwrap(),
        speech_profile: service.speech_profile(),
        mock: Some(address),
        events: None,
    }
    .execute()
    .await;
}

fn output(request: &Value, step: usize) -> Value {
    let result = request["input"]
        .as_array()
        .unwrap()
        .iter()
        .find(|entry| {
            entry["type"] == "function_call_output" && entry["call_id"] == format!("read-{step}")
        })
        .unwrap();
    serde_json::from_str(result["output"].as_str().unwrap()).unwrap()
}

struct Scenario<'a> {
    prompt: &'a str,
    scope: &'a str,
    reads: Vec<(&'a str, Value)>,
    summary: &'a str,
    support: Vec<(usize, Value)>,
}

struct Outcome {
    run: Uuid,
    results: Vec<Value>,
    row: Value,
}

async fn search(
    store: &Mutex<Store>,
    service: &Service,
    provider: Provider,
    s: Scenario<'_>,
) -> Outcome {
    let run = start(store, s.scope, s.prompt, provider);
    let mut script: Vec<_> = s
        .reads
        .iter()
        .enumerate()
        .map(|(step, (name, args))| tool(name, args, step))
        .collect();
    script.push(message(s.summary));
    if !s.support.is_empty() {
        script.push(reviewer(&s.support));
    }
    let (address, server) = scripted_server(provider, false, None, script);
    execute(store, service, run, address).await;
    let requests = server.join().unwrap();
    let first = &requests[0];
    assert!(first["instructions"].as_str().unwrap().contains(ZONE));
    assert!(first["instructions"].as_str().unwrap().contains(TODAY));
    assert!(first["input"].to_string().contains(s.prompt));
    let tools = first["tools"].as_array().unwrap();
    for (name, args) in &s.reads {
        let schema = tools.iter().find(|schema| schema["name"] == *name).unwrap();
        assert_eq!(schema["strict"], true);
        let parameters = &schema["parameters"];
        assert_eq!(parameters["additionalProperties"], false);
        assert!(
            parameters["required"].as_array().unwrap().len()
                == parameters["properties"].as_object().unwrap().len()
        );
        for key in args.as_object().unwrap().keys() {
            assert!(parameters["required"]
                .as_array()
                .unwrap()
                .contains(&json!(key)));
        }
        assert!(parameters["required"]
            .as_array()
            .unwrap()
            .contains(&json!("requestedChanges")));
    }
    let final_request = &requests[s.reads.len()];
    let results: Vec<_> = (0..s.reads.len())
        .map(|index| output(final_request, index))
        .collect();
    let db = &store.lock().unwrap().db;
    let row = rows(db, &run.to_string(), i64::MAX).unwrap().remove(0);
    assert_eq!(row["status"], "completed", "{}", s.prompt);
    if !s.support.is_empty() {
        let review = requests.last().unwrap();
        let audit: Value =
            serde_json::from_str(review["input"][0]["content"].as_str().unwrap()).unwrap();
        assert_eq!(audit["purpose"], "private_research");
        assert_eq!(audit["timeZone"], ZONE);
        assert_eq!(audit["today"], TODAY);
        assert_eq!(audit["question"], s.prompt);
        assert_eq!(
            audit["tools"]
                .as_array()
                .unwrap()
                .iter()
                .filter(|v| v["type"] == "function_call_output")
                .count(),
            results.len()
        );
        assert!(
            row["answer"].as_str().unwrap().contains(s.summary),
            "Missing summary for {}: {}. Evidence: {:?}",
            s.prompt,
            row["answer"],
            s.support
        );
        let raw: String = db
            .query_row(
                "SELECT proof FROM chat_proofs WHERE run=?",
                [run.to_string()],
                |r| r.get(0),
            )
            .unwrap();
        let proof: Value = serde_json::from_str(&raw).unwrap();
        for ((name, args), read) in s.reads.iter().zip(proof["reads"].as_array().unwrap()) {
            assert_eq!(read["name"], *name);
            for (key, value) in args.as_object().unwrap() {
                assert_eq!(&read["args"][key], value);
            }
            assert!(read["hash"].is_string());
        }
        context::prove(
            db,
            &run.to_string(),
            &run.to_string(),
            &Default::default(),
            true,
        )
        .unwrap();
    }
    Outcome { run, results, row }
}

fn ids(result: &Value) -> Vec<&str> {
    result["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|item| item["id"].as_str().unwrap())
        .collect()
}

fn opens(store: &Mutex<Store>, result: &Outcome, note: &str, space: &str) {
    let db = &store.lock().unwrap().db;
    let destination = change(
        db,
        Command::Source {
            run: result.run,
            index: 0,
        },
    )
    .unwrap();
    assert_eq!(destination["note"], note);
    assert_eq!(destination["spaceId"], space);
}

fn reported(scenario: &str, result: &Outcome) -> Value {
    json!({
        "scenario":scenario,
        "run":result.run,
        "observed":result.results,
        "answer":result.row["answer"],
        "sources":result.row["sources"],
    })
}

pub(crate) async fn stage4_search_acceptance(mut store: Store, profile: &Path) -> Vec<Value> {
    store.bootstrap("en").unwrap();
    change(&store.db, Command::Web { enabled: false }).unwrap();
    let f = Fixture::seed(&store.db);
    let store = Mutex::new(store);
    let provider = Provider::OpenAI;
    let service = service(profile, provider).await;
    let mut report = Vec::new();

    let result = search(
        &store,
        &service,
        provider,
        Scenario {
            prompt: "Show my most recently created notes.",
            scope: &f.space,
            reads: vec![
                (
                    "find_entities",
                    json!({"entity":"note","query":"Search fixture","sort":"created_desc","limit":2}),
                ),
                ("read_note_content", json!({"noteId":f.source})),
            ],
            summary: "The newest note contains the fixture paragraph.",
            support: vec![(2, json!(ORIGIN))],
        },
    ).await;
    let found = &result.results[0];
    assert_eq!(ids(found), [&f.source, &f.target]);
    assert_eq!(found["items"][0]["createdAt"], "2026-03-07T22:00:00.001Z");
    assert_eq!(found["items"][1]["createdAt"], "2026-03-07T22:00:00.000Z");
    assert_eq!(found["hasMore"], true);
    assert_eq!(found["complete"], false);
    assert!(found["nextCursor"].is_string());
    assert!(result.results[1]["items"][0]["text"]
        .as_str()
        .unwrap()
        .starts_with(ORIGIN));
    opens(&store, &result, &f.source, &f.space);
    report.push(reported("latest-created-with-reopen", &result));

    let result = search(
        &store, &service, provider,
        Scenario {
            prompt: "Show my notes modified yesterday.",
            scope: &f.space,
            reads: vec![("find_entities", json!({"entity":"note","query":"Search fixture","modifiedFrom":"2026-03-08","modifiedBefore":TODAY,"sort":"updated_desc"}))],
            summary: "The target and source notes were modified yesterday in that order.",
            support: vec![
                (0, json!({"title":TARGET_TITLE,"updatedAt":"2026-03-09T06:59:59.999Z"})),
                (1, json!({"title":SOURCE_TITLE,"updatedAt":"2026-03-08T08:00:00.000Z"})),
            ],
        },
    ).await;
    assert_eq!(ids(&result.results[0]), [&f.target, &f.source]);
    assert_eq!(result.results[0]["complete"], true);
    opens(&store, &result, &f.target, &f.space);
    report.push(reported("updated-previous-local-day", &result));

    let result = search(
        &store, &service, provider,
        Scenario {
            prompt: "Show last week's Journal entries.",
            scope: &f.space,
            reads: vec![("find_entities", json!({"entity":"journal","journalFrom":"2026-03-02","journalBefore":TODAY,"sort":"date_desc"}))],
            summary: "There are Journal entries on March 8 and March 2.",
            support: vec![(0,json!({"day":"2026-03-08"})), (1,json!({"day":"2026-03-02"}))],
        },
    ).await;
    assert_eq!(ids(&result.results[0]), [&f.journal, &f.prior_journal]);
    assert_eq!(result.results[0]["complete"], true);
    opens(&store, &result, &f.journal, &f.space);
    report.push(reported("journal-civil-range", &result));

    for (prompt, name, args, kind, expected) in [
        (
            "Which notes link to the target note?",
            "incoming-wiki",
            json!({"noteId":f.target,"direction":"incoming"}),
            "WIKI",
            vec![(&f.target, 0), (&f.target, 1)],
        ),
        (
            "Which entries does the source note link to?",
            "outgoing-wiki-and-journal",
            json!({"noteId":f.source,"direction":"outgoing"}),
            "WIKI",
            vec![(&f.target, 0), (&f.target, 1), (&f.journal, 2)],
        ),
        (
            "Which notes link to my March 8 Journal entry?",
            "incoming-journal",
            json!({"spaceId":f.space,"day":"2026-03-08","direction":"incoming"}),
            "DATE",
            vec![(&f.journal, 2)],
        ),
    ] {
        let direction = args["direction"].clone();
        let summary = match name {
            "incoming-wiki" => "The source note links to the target twice.",
            "outgoing-wiki-and-journal" => {
                "The source note links to the target twice and the Journal once."
            }
            _ => "The source note links to the March 8 Journal entry.",
        };
        let result = search(
            &store, &service, provider,
            Scenario {
                prompt,
                scope: &f.space,
                reads: vec![("get_entity_connections", args)],
                summary,
                support: expected.iter().enumerate().map(|(i, (target, ordinal))| (i,
                    json!({"connection":{"direction":direction,"ordinal":ordinal,"resolved":true,
                        "source":{"id":f.source},"target":{"id":target}}})
                )).collect(),
            },
        ).await;
        let items = result.results[0]["items"].as_array().unwrap();
        assert_eq!(items.len(), expected.len());
        assert_eq!(items[0]["connection"]["type"], kind);
        for (item, (target, ordinal)) in items.iter().zip(expected) {
            assert_eq!(item["id"], f.source);
            assert_eq!(item["connection"]["target"]["id"], *target);
            assert_eq!(item["connection"]["ordinal"], ordinal);
            assert_eq!(item["connection"]["direction"], direction);
            assert_eq!(item["connection"]["resolved"], true);
            assert_eq!(
                item["connection"]["label"],
                ["Primary", "Secondary", "Journal day"][ordinal],
            );
        }
        opens(&store, &result, &f.source, &f.space);
        report.push(reported(name, &result));
    }

    let result = search(
        &store,
        &service,
        provider,
        Scenario {
            prompt: "Show overdue tasks on all boards.",
            scope: "ALL_SPACES",
            reads: vec![("find_tasks", json!({"status":"OVERDUE","boardOnly":true}))],
            summary: "Verify first board and Verify second board are overdue.",
            support: vec![
                (0, json!({"status":"OPEN","effectiveDate":"2026-03-08"})),
                (1, json!({"status":"OPEN","effectiveDate":"2026-03-08"})),
            ],
        },
    )
    .await;
    let mut actual = ids(&result.results[0]);
    actual.sort_unstable();
    let mut expected = [&f.task, &f.other_task];
    expected.sort_unstable();
    assert_eq!(actual, expected);
    assert_eq!(result.results[0]["complete"], true);
    report.push(reported("overdue-on-active-boards", &result));

    let result = search(
        &store,
        &service,
        provider,
        Scenario {
            prompt: "How many board cards are there across my workspaces?",
            scope: "ALL_SPACES",
            reads: vec![(
                "aggregate_entities",
                json!({"entity":"card","boardOnly":true,"groupBy":"column","limit":1}),
            )],
            summary: "There are three cards on the active boards.",
            support: vec![(0, json!({"accuracy":"EXACT","count":3}))],
        },
    )
    .await;
    let cards = &result.results[0];
    assert_eq!(cards["items"].as_array().unwrap().len(), 1);
    assert_eq!(cards["items"][0]["count"], 3);
    assert_eq!(cards["accuracy"], "EXACT");
    assert_eq!(cards["hasMore"], true);
    assert_eq!(result.row["sources"][0]["kind"], "aggregate");
    report.push(reported("board-count-before-group-page", &result));

    let result = search(
        &store, &service, provider,
        Scenario {
            prompt: "How many Search fixture notes changed each day this month?",
            scope: &f.space,
            reads: vec![("aggregate_entities", json!({"entity":"note","query":"Search fixture","groupBy":"period","modifiedFrom":"2026-03-01","modifiedBefore":"2026-04-01"}))],
            summary: "Two notes changed on March 8 and one note changed on March 9.",
            support: vec![(1,json!({"group":"2026-03-08","count":2,"accuracy":"EXACT"})),(2,json!({"group":"2026-03-09","count":1,"accuracy":"EXACT"}))],
        },
    ).await;
    let items = result.results[0]["items"].as_array().unwrap();
    assert_eq!(items.len(), 3);
    assert_eq!(items[0]["count"], 3);
    assert_eq!(items[1]["group"], "2026-03-08");
    assert_eq!(items[1]["count"], 2);
    assert_eq!(items[2]["group"], "2026-03-09");
    assert_eq!(items[2]["count"], 1);
    report.push(reported("daily-modification-counts", &result));

    let result = search(
        &store,
        &service,
        provider,
        Scenario {
            prompt: "Find notes from outside the selected workspace.",
            scope: &f.space,
            reads: vec![(
                "find_entities",
                json!({"entity":"note","spaceId":f.other_space,"sort":"updated_desc"}),
            )],
            summary: "I found a note in another workspace.",
            support: vec![],
        },
    )
    .await;
    assert_eq!(
        result.results[0],
        json!({"status":"invalid_arguments_or_unavailable","complete":false}),
    );
    assert_eq!(result.row["sources"], json!([]));
    assert!(!result.row["answer"]
        .as_str()
        .unwrap()
        .contains(PRIVATE_TITLE));
    assert!(result.row["answer"]
        .as_str()
        .unwrap()
        .contains("lookup did not run"));
    report.push(reported("scope-cannot-expand", &result));

    // Exercise the product mutation, including preservation of the card's position.
    let set_mode = |mode: &str| {
        store
            .lock()
            .unwrap()
            .mutate(
                &f.space,
                serde_json::from_value(json!({"kind":"folderView","id":f.board,"viewMode":mode}))
                    .unwrap(),
            )
            .unwrap();
    };
    set_mode("LIST");
    let list = search(
        &store,
        &service,
        provider,
        Scenario {
            prompt: "Which open tasks in Fixture first board have no active column, and how many?",
            scope: &f.space,
            reads: vec![
                ("find_tasks", json!({"folderId":f.board,"status":"OPEN"})),
                (
                    "aggregate_entities",
                    json!({"entity":"task","folderId":f.board,"status":"OPEN","groupBy":"column"}),
                ),
            ],
            summary: "One open task has no active column: Verify first board.",
            support: vec![
                (
                    0,
                    json!({"text":"Verify first board","columnId":null,"status":"OPEN"}),
                ),
                (2, json!({"group":null,"count":1,"accuracy":"EXACT"})),
            ],
        },
    )
    .await;
    for read in &list.results {
        assert_eq!(read["accuracy"], "EXACT");
        assert_eq!(read["complete"], true);
        assert!(!read.to_string().contains(&f.column));
    }
    assert_eq!(ids(&list.results[0]), [&f.task]);
    let task = &list.results[0]["items"][0];
    assert_eq!(task["noteId"], f.card);
    assert_eq!(task.get("columnId"), Some(&Value::Null));
    let groups = list.results[1]["items"].as_array().unwrap();
    assert_eq!(groups.len(), 2);
    assert_eq!(groups[0]["count"], 1);
    assert_eq!(groups[1].get("group"), Some(&Value::Null));
    assert_eq!(groups[1]["count"], 1);
    assert_eq!(list.row["sources"][0]["id"], f.task);
    assert_eq!(list.row["sources"][1]["kind"], "aggregate");
    opens(&store, &list, &f.card, &f.space);
    report.push(reported("list-task-without-active-column", &list));

    set_mode("BOARD");
    let board = search(
        &store, &service, provider,
        Scenario {
            prompt: "Which open task is in Fixture column 0 on Fixture first board?",
            scope: &f.space,
            reads: vec![
                ("query_work_context", json!({"operation":"BOARD_TASKS","folderId":f.board,"columnId":f.column,"status":"OPEN"})),
                ("aggregate_entities", json!({"entity":"task","boardOnly":false,"folderId":f.board,"status":"OPEN","groupBy":"column"})),
            ],
            summary: "Fixture column 0 contains one open task, Verify first board.",
            support: vec![
                (0, json!({"text":"Verify first board","columnId":f.column,"status":"OPEN"})),
                (2, json!({"group":f.column,"label":"Fixture column 0","count":1,"accuracy":"EXACT"})),
            ],
        },
    ).await;
    assert_eq!(ids(&board.results[0]), [&f.task]);
    assert_eq!(board.results[0]["items"][0]["columnId"], f.column);
    let groups = board.results[1]["items"].as_array().unwrap();
    assert_eq!(groups.len(), 2);
    assert_eq!(groups[0]["count"], 1);
    assert_eq!(groups[1]["group"], f.column);
    assert_eq!(groups[1]["count"], 1);
    assert_eq!(board.row["sources"][0]["id"], f.task);
    opens(&store, &board, &f.card, &f.space);
    // Previous facts are stale, but the original task remains navigable.
    let previous = list.run.to_string();
    assert_eq!(
        context::prove(
            &store.lock().unwrap().db,
            &previous,
            &previous,
            &Default::default(),
            true
        ),
        Err(Error::Changed)
    );
    opens(&store, &list, &f.card, &f.space);
    report.push(reported("restored-board-task", &board));
    report
}

#[tokio::test]
async fn stage4_searches_pass_through_native_provider_and_sources() {
    let (dir, store) = library();
    let report = crate::ai::chat::stage4_search_acceptance(store, dir.path()).await;
    assert_eq!(report.len(), 12);
}

#[derive(Clone, Copy, Debug)]
enum Mutation {
    Edit,
    InsertBeyondPage,
    Delete,
    Move,
    Link,
    ViewMode,
    TaskMode,
    GroupMode,
    Column,
    Scope,
}

impl Mutation {
    fn apply(self, db: &Connection, f: &Fixture, run: Uuid) {
        let changed = match self {
            Self::Edit => db.execute(
                "UPDATE notes SET markdown='Changed after inference',revision=revision+1 WHERE id=?",
                [&f.source],
            ),
            Self::InsertBeyondPage => db.execute(
                "INSERT INTO notes(id,workspace_id,title,created_at,modified_at)
                 VALUES(?,?,'Search fixture another old note','2025-01-01T10:00:00.000Z',
                 '2025-01-01T10:00:00.000Z')",
                params![id(), f.space],
            ),
            Self::Delete => db.execute("DELETE FROM notes WHERE id=?", [&f.source]),
            Self::Move => db.execute(
                "UPDATE notes SET workspace_id=? WHERE id=?",
                params![f.other_space, f.source],
            ),
            Self::Link => db.execute(
                "UPDATE notes SET wiki_bindings='[]',revision=revision+1 WHERE id=?",
                [&f.source],
            ),
            Self::ViewMode | Self::TaskMode | Self::GroupMode => db.execute(
                "UPDATE folder_preferences SET view_mode='LIST' WHERE folder_id=?",
                [&f.board],
            ),
            Self::Column => db.execute(
                "UPDATE card_positions SET column_id=? WHERE column_id=?",
                params![f.empty_column, f.column],
            ),
            Self::Scope => db.execute(
                "UPDATE chat_scope SET scope=?,revision=revision+1 WHERE conversation=?",
                params![f.other_space, run.to_string()],
            ),
        }
        .unwrap();
        assert_eq!(changed, 1, "{self:?}");
    }
}

#[tokio::test]
async fn edited_search_evidence_stops_publication_including_a_match_beyond_the_page() {
    use std::sync::Arc;
    for mutation in [
        Mutation::Edit,
        Mutation::InsertBeyondPage,
        Mutation::Delete,
        Mutation::Move,
        Mutation::Link,
        Mutation::ViewMode,
        Mutation::TaskMode,
        Mutation::GroupMode,
        Mutation::Column,
        Mutation::Scope,
    ] {
        let (dir, store) = library();
        let fixture = Arc::new(Fixture::seed(&store.db));
        let store = Arc::new(Mutex::new(store));
        // The OpenAI path is covered by the search matrix.
        let provider = Provider::OpenRouter;
        let service = service(dir.path(), provider).await;
        let run = start(
            &store,
            &fixture.space,
            "Show the most recent matching record.",
            provider,
        );
        let (name, args, quote) = match mutation {
            Mutation::Link => (
                "get_entity_connections",
                json!({"noteId":fixture.target,"direction":"incoming","limit":1}),
                json!({"connection":{"source":{"id":fixture.source},"target":{"id":fixture.target}}}),
            ),
            Mutation::TaskMode => (
                "find_tasks",
                json!({"query":"Verify first board"}),
                json!({"text":"Verify first board","columnId":fixture.column}),
            ),
            Mutation::GroupMode => (
                "aggregate_entities",
                json!({"entity":"task","groupBy":"column","limit":1}),
                json!({"count":2,"accuracy":"EXACT"}),
            ),
            Mutation::Column | Mutation::ViewMode => (
                "find_entities",
                json!({"entity":"card","boardOnly":true,"columnId":fixture.column}),
                json!({"title":"Fixture assigned card"}),
            ),
            _ => (
                "find_entities",
                json!({"entity":"note","query":"Search fixture","sort":"created_desc","limit":1}),
                json!({"title":SOURCE_TITLE}),
            ),
        };
        let script = vec![
            tool(name, &args, 0),
            message("This result must never reach the user."),
            reviewer(&[(0, quote)]),
        ];
        let before_reply = {
            let store = Arc::clone(&store);
            let fixture = Arc::clone(&fixture);
            move |step| {
                // Invalidate after native dispatch of the review. Publication
                // has to check the original scoped result again even then.
                if step == 2 {
                    mutation.apply(&store.lock().unwrap().db, &fixture, run);
                }
            }
        };
        let (address, server) = observed_server(provider, false, None, script, before_reply);
        execute(&store, &service, run, address).await;
        let requests = server.join().unwrap();
        assert_eq!(requests.len(), 3);
        assert!(output(&requests[1], 0)["items"]
            .as_array()
            .is_some_and(|v| !v.is_empty()));
        let initial = output(&requests[1], 0);
        if matches!(mutation, Mutation::GroupMode) {
            // The total on page one survives. Only the groups behind it change.
            assert_eq!(initial["hasMore"], true);
            assert_eq!(initial["items"][0]["count"], 2);
        } else if matches!(mutation, Mutation::TaskMode) {
            assert_eq!(initial["items"][0]["columnId"], fixture.column);
        }
        let db = &store.lock().unwrap().db;
        let row = rows(db, &run.to_string(), i64::MAX).unwrap().remove(0);
        assert_eq!(row["error"], "CHANGED", "{mutation:?}: {row}");
        assert_eq!(row["status"], "failed", "{mutation:?}");
        assert_eq!(row["answer"], "", "{mutation:?}");
        assert_eq!(row["sources"], json!([]), "{mutation:?}");
        assert!(context::proof_digest(db, &run.to_string())
            .unwrap()
            .is_none());
    }
}

#[tokio::test]
async fn mixed_coverage_can_cite_the_dated_subset_without_a_total() {
    let (dir, store) = library();
    let fixture = Fixture::seed(&store.db);
    let provider = Provider::OpenAI;
    let service = service(dir.path(), provider).await;
    let store = Mutex::new(store);
    let result = search(
        &store,&service,provider,
        Scenario {
            prompt: "How many notes with known dates changed on March 8?",
            scope: &fixture.space,
            reads: vec![("aggregate_entities", json!({"entity":"note","groupBy":"period","modifiedFrom":"2026-03-08","modifiedBefore":TODAY}))],
            summary: "Among notes with known dates, two changed on March 8.",
            support: vec![(0,json!({"group":"2026-03-08","knownCount":2,"accuracy":"PARTIAL"}))],
        },
    ).await;
    assert!(result.results[0]["items"][0]["count"].is_null());
    assert_eq!(result.results[0]["items"][1]["knownCount"], 2);
    assert_eq!(result.row["sources"][0]["kind"], "aggregate");
    assert!(result.row["answer"]
        .as_str()
        .unwrap()
        .contains("Some notes have unknown dates."));
}

#[tokio::test]
async fn unknown_dates_have_no_numeric_citation_and_the_host_explains_coverage() {
    let (dir, store) = library();
    let fixture = Fixture::seed(&store.db);
    let provider = Provider::OpenAI;
    let service = service(dir.path(), provider).await;
    let store = Mutex::new(store);
    let run = start(
        &store,
        &fixture.space,
        "How many imported fixture notes changed in March?",
        provider,
    );
    let script = vec![
        tool(
            "aggregate_entities",
            &json!({"entity":"note","query":"Fixture imported note","modifiedFrom":"2026-03-01","modifiedBefore":"2026-04-01","groupBy":"period"}),
            0,
        ),
        message("Zero imported fixture notes changed in March."),
        reviewer(&[(0, json!({"count":null}))]),
    ];
    let (address, server) = scripted_server(provider, false, None, script);
    execute(&store, &service, run, address).await;
    let requests = server.join().unwrap();
    let response = output(&requests[1], 0);
    assert_eq!(response["accuracy"], "PARTIAL");
    assert_eq!(response["coverageLimit"], "UNKNOWN_DATES");
    assert_eq!(response["complete"], false);
    assert_eq!(response["items"][0]["count"], Value::Null);
    assert_eq!(response["items"][0]["citationId"], Value::Null);
    let db = &store.lock().unwrap().db;
    let row = rows(db, &run.to_string(), i64::MAX).unwrap().remove(0);
    assert_eq!(row["status"], "completed", "{row}");
    assert_eq!(row["sources"], json!([]));
    let answer = row["answer"].as_str().unwrap();
    assert!(answer.contains("Some notes have unknown dates."));
    assert!(!answer.contains("Zero imported"));
}

#[tokio::test]
async fn source_limit_marks_the_truncated_page_and_keeps_citations_bounded() {
    let (dir, store) = library();
    let space = workspace(&store.db);
    for n in 0..55 {
        store
            .db
            .execute(
                "INSERT INTO notes(id,workspace_id,title,created_at,modified_at)
             VALUES(?,? ,?,'2026-03-07T21:59:59.999Z','2026-03-08T08:00:00.000Z')",
                params![id(), space, format!("Fixture budget record {n:02}")],
            )
            .unwrap();
    }
    let provider = Provider::OpenAI;
    let service = service(dir.path(), provider).await;
    let store = Mutex::new(store);
    let run = start(&store, &space, "Find the fixture budget records.", provider);
    let mut script: Vec<_> = ["Fixture", "Fixture budget", "Fixture budget record"]
        .into_iter()
        .enumerate()
        .map(|(step, query)| {
            tool(
                "find_entities",
                &json!({"entity":"note","query":query,"sort":"created_desc","limit":20}),
                step,
            )
        })
        .collect();
    script.push(message(
        "This is an incomplete list of fixture budget records.",
    ));
    script.push(reviewer(&[(47, json!("Fixture budget record"))]));
    let (address, server) = scripted_server(provider, false, None, script);
    execute(&store, &service, run, address).await;
    let requests = server.join().unwrap();
    let result = output(&requests[3], 2);
    assert_eq!(result["items"].as_array().unwrap().len(), 8);
    assert_eq!(result["items"][7]["citationId"], "c80");
    assert_eq!(result["complete"], false);
    assert_eq!(result["hasMore"], false);
    assert_eq!(result["accuracy"], "PARTIAL");
    assert_eq!(result["nextCursor"], Value::Null);
    assert_eq!(result["coverageLimit"], "source_limit");
    let db = &store.lock().unwrap().db;
    let row = rows(db, &run.to_string(), i64::MAX).unwrap().remove(0);
    assert_eq!(row["status"], "completed", "{row}");
    assert_eq!(row["sources"].as_array().unwrap().len(), 1);
    assert!(row["answer"]
        .as_str()
        .unwrap()
        .contains("reached its source limit"));
}

#[tokio::test]
async fn incompatible_proof_preserves_history_and_sources_respect_updated_scope() {
    let (dir, store) = library();
    let f = Fixture::seed(&store.db);
    let provider = Provider::OpenAI;
    let service = service(dir.path(), provider).await;
    let store = Mutex::new(store);
    let result = search(
        &store,
        &service,
        provider,
        Scenario {
            prompt: "Show my latest matching note.",
            scope: "ALL_SPACES",
            reads: vec![(
                "find_entities",
                json!({"entity":"note","query":"Search fixture source","sort":"created_desc"}),
            )],
            summary: "The source note was created first among these results.",
            support: vec![(
                0,
                json!({"title":SOURCE_TITLE,"createdAt":"2026-03-07T22:00:00.001Z"}),
            )],
        },
    )
    .await;
    drop(store);
    let id = result.run.to_string();
    let store = Store::open(dir.path().join("live")).unwrap();
    let db = &store.db;
    let previous = rows(db, &id, i64::MAX).unwrap().remove(0);
    assert_eq!(previous["sources"][0]["id"], f.source);
    assert_eq!(context::load(db, &id).unwrap().zone, ZONE);
    assert_eq!(context::load(db, &id).unwrap().today, TODAY);
    // Simulate a pre-upgrade digest for an incompatible result envelope.
    db.execute(
        "UPDATE chat_proofs SET proof=json_set(proof,'$.reads[0].hash','older incompatible digest') WHERE run=?",
        [&id],
    ).unwrap();
    assert_eq!(
        context::prove(db, &id, &id, &Default::default(), true),
        Err(Error::Changed)
    );
    let request = provider::request(db, &id, provider, false).unwrap();
    assert!(request["input"]
        .to_string()
        .contains("Earlier evidence unavailable"));
    assert!(!request["input"]
        .to_string()
        .contains("was created first among these results"));
    assert_eq!(
        rows(db, &id, i64::MAX).unwrap()[0]["answer"],
        previous["answer"]
    );
    assert_eq!(
        change(
            db,
            Command::Source {
                run: result.run,
                index: 0
            }
        )
        .unwrap()["note"],
        f.source
    );

    context::select(db, &id, &f.other_space, 1, true).unwrap();
    assert_eq!(
        change(
            db,
            Command::Source {
                run: result.run,
                index: 0
            }
        ),
        Err(Error::Changed)
    );
    assert_eq!(
        rows(db, &id, i64::MAX).unwrap()[0]["answer"],
        previous["answer"]
    );
}

#[test]
fn retry_after_restart_freezes_the_original_civil_time() {
    let (dir, store) = library();
    let space = workspace(&store.db);
    let provider = Provider::OpenAI;
    let prompt = "Show yesterday's modified notes.";
    let original = start(&Mutex::new(store), &space, prompt, provider);
    let store = Store::open(dir.path().join("live")).unwrap();
    let db = &store.db;
    assert_eq!(
        rows(db, &original.to_string(), i64::MAX).unwrap()[0]["status"],
        "interrupted"
    );
    let retry = Uuid::new_v4();
    let mut cmd = send(retry, false);
    if let Command::Send {
        id,
        after,
        retry,
        text,
        scope,
        revision,
        epoch,
        zone,
        today,
        ..
    } = &mut cmd
    {
        *id = Some(original);
        *after = Some(original);
        *retry = true;
        *text = prompt.into();
        *scope = space;
        *revision = 1;
        *epoch = 1;
        *zone = "Pacific/Auckland".into();
        *today = "2026-03-10".into();
    }
    admit(db, cmd, provider).unwrap();
    let scope = context::load(db, &retry.to_string()).unwrap();
    assert_eq!(scope.zone, ZONE);
    assert_eq!(scope.today, TODAY);
}
