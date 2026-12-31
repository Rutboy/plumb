use super::*;
use crate::store::Store;

const HOME: &str = "10000000-0000-4000-8000-000000000001";
const OTHER: &str = "10000000-0000-4000-8000-000000000002";

fn id(n: u32) -> String {
    format!("00000000-0000-4000-8000-{n:012x}")
}

fn library() -> (tempfile::TempDir, Store, Scope) {
    let temp = tempfile::tempdir().unwrap();
    let store = Store::open(temp.path().join("live")).unwrap();
    for (space, name) in [(HOME, "Home"), (OTHER, "Other")] {
        store
            .db
            .execute("INSERT INTO workspaces VALUES(?1,?2)", params![space, name])
            .unwrap();
    }
    let scope = Scope {
        spaces: vec![HOME.into()],
        zone: "America/New_York".into(),
        today: "2024-03-12".into(),
    };
    (temp, store, scope)
}

fn run(store: &Store, scope: &Scope, name: &str, args: Value) -> Result<Value> {
    Query::parse(&store.db, scope, name, args)?.run(&store.db)
}

fn ids(result: &Value) -> Vec<String> {
    result["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|record| record["id"].as_str().unwrap().to_string())
        .collect()
}

fn note(db: &Connection, n: u32, title: &str, created: Option<&str>, updated: Option<&str>) {
    db.execute(
        "INSERT INTO notes(id,workspace_id,title,created_at,modified_at) VALUES(?1,?2,?3,?4,?5)",
        params![id(n), HOME, title, created, updated],
    )
    .unwrap();
}

#[test]
fn note_date_filters_intersect_on_local_dst_days_and_never_fill_missing_dates() {
    let (_temp, store, scope) = library();
    let a = "2024-03-10T05:00:00.000Z";
    let b = "2024-03-11T03:59:59.999Z";
    let outside = "2024-03-11T04:00:00.000Z";
    let prior = "2024-03-10T04:59:59.999Z";
    for (n, created, updated) in [(1, a, b), (2, a, a), (3, outside, b), (4, prior, b)] {
        note(&store.db, n, "Roadmap", Some(created), Some(updated));
    }
    note(&store.db, 5, "Roadmap", None, Some(b));
    note(&store.db, 6, "Roadmap", None, Some(outside));
    note(&store.db, 7, "Other project", None, None);
    note(&store.db, 8, "Literal 100% complete", Some(a), Some(a));
    let mut args = json!({
        "entity":"note", "query":"ROAD", "createdFrom":"2024-03-10", "createdBefore":"2024-03-11",
        "modifiedFrom":"2024-03-10", "modifiedBefore":"2024-03-11", "sort":"created_desc",
    });
    let found = run(&store, &scope, "find_entities", args.clone()).unwrap();
    assert_eq!(ids(&found), [id(1), id(2)]);
    assert_eq!(found["coverageLimit"], "UNKNOWN_DATES");
    assert_eq!(found["accuracy"], "PARTIAL");
    assert_eq!(found["complete"], false);
    assert_eq!(found["items"][0]["createdAt"], a);
    assert_eq!(found["items"][0]["updatedAt"], b);
    assert_eq!(found["items"][0]["localDate"], "2024-03-10");

    args["sort"] = json!("updated_desc");
    assert_eq!(
        ids(&run(&store, &scope, "find_entities", args.clone()).unwrap()),
        [id(1), id(2)]
    );
    // The strict aggregate schema does not declare a sort field.
    assert!(run(&store, &scope, "aggregate_entities", args.clone()).is_err());
    args.as_object_mut().unwrap().remove("sort");
    let incomplete = run(&store, &scope, "aggregate_entities", args).unwrap();
    assert!(incomplete["items"][0]["count"].is_null());

    let exact = run(
        &store,
        &scope,
        "aggregate_entities",
        json!({"entity":"note","query":"road","modifiedFrom":"2024-03-10","modifiedBefore":"2024-03-11","groupBy":"period"}),
    )
    .unwrap();
    assert_eq!(exact["accuracy"], "EXACT");
    assert_eq!(exact["items"][0]["count"], 5);
    assert_eq!(exact["items"][1]["count"], 5);
    assert_eq!(exact["items"][1]["group"], "2024-03-10");
    assert_eq!(
        ids(&run(&store, &scope, "find_entities", json!({"query":"100%"})).unwrap()),
        [id(8)]
    );

    let sorted = run(
        &store,
        &scope,
        "find_entities",
        json!({"entity":"note","query":"road","sort":"created_desc"}),
    )
    .unwrap();
    assert_eq!(ids(&sorted), [id(3), id(1), id(2), id(4), id(5), id(6)]);
    let unfiltered = run(&store, &scope, "find_entities", json!({"noteId":id(7)})).unwrap();
    assert_eq!(ids(&unfiltered), [id(7)]);
    assert!(unfiltered["items"][0]["createdAt"].is_null());
    assert!(unfiltered["items"][0]["updatedAt"].is_null());
    let periods = run(
        &store,
        &scope,
        "aggregate_entities",
        json!({"entity":"note","groupBy":"period"}),
    )
    .unwrap();
    assert_eq!(periods["coverageLimit"], "UNKNOWN_DATES");
    assert!(periods["items"][1]["group"].is_null());
    assert!(periods["items"][0]["count"].is_null());
    assert!(periods["items"][1]["knownCount"].is_null());
    assert_eq!(periods["items"][2]["group"], "2024-03-10");
    assert_eq!(periods["items"][2]["knownCount"], 6);
    assert!(periods["items"][2]["count"].is_null());
    assert_eq!(
        ids(&run(
            &store,
            &scope,
            "find_entities",
            json!({"entity":"note","query":"road","limit":1})
        )
        .unwrap()),
        [id(6)]
    );

    let fallback_open = "2024-11-03T04:00:00.000Z";
    let fallback_last = "2024-11-04T04:59:59.999Z";
    let fallback_closed = "2024-11-04T05:00:00.000Z";
    for (n, time) in [
        (9, fallback_open),
        (10, fallback_last),
        (11, fallback_closed),
    ] {
        note(&store.db, n, "Fall", Some(time), Some(time));
    }
    assert_eq!(
        ids(&run(&store, &scope, "find_entities", json!({
            "entity":"note", "modifiedFrom":"2024-11-03", "modifiedBefore":"2024-11-04", "sort":"updated_desc"
        })).unwrap()),
        [id(10), id(9)]
    );
    for args in [
        json!({"entity":"journal","createdFrom":"2024-03-10"}),
        json!({"entity":"note","journalBefore":"2024-03-10"}),
        json!({"entity":"note","createdFrom":"2024-02-30"}),
        json!({"modifiedFrom":"2024-03-10","modifiedBefore":"2024-03-10"}),
        json!({"sort":"date_desc","createdFrom":"2024-03-10"}),
        json!({"boardOnly":"true"}),
        json!({"entity":"note","day":"2024-03-10","createdFrom":"2024-03-10"}),
        json!({"entity":"card","day":"2024-03-10"}),
    ] {
        assert!(run(&store, &scope, "find_entities", args).is_err());
    }
}

#[test]
fn journal_ranges_are_civil_and_cursors_bind_scope_zone_filters_and_full_result() {
    let (_temp, store, mut scope) = library();
    scope.spaces.push(OTHER.into());
    for (n, space, day) in [
        (1, HOME, "2023-12-31"),
        (2, HOME, "2024-01-01"),
        (3, HOME, "2024-02-29"),
        (4, OTHER, "2024-02-29"),
        (5, HOME, "2024-03-01"),
    ] {
        store.db.execute("INSERT INTO notes(id,workspace_id,day,markdown) VALUES(?1,?2,?3,'Synthetic journal')", params![id(n), space, day]).unwrap();
    }
    note(&store.db, 6, "Ordinary note", None, None);
    assert_eq!(
        ids(&run(
            &store,
            &scope,
            "find_entities",
            json!({"journalFrom":"2023-12-31","limit":1})
        )
        .unwrap()),
        [id(5)]
    );
    let args = json!({
        "entity":"journal","journalFrom":"2023-12-31","journalBefore":"2024-03-01",
        "sort":"date_desc","limit":2
    });
    let first = run(&store, &scope, "find_entities", args.clone()).unwrap();
    assert_eq!(ids(&first), [id(3), id(4)]);
    assert_eq!(first["hasMore"], true);
    assert_eq!(first["complete"], false);
    let mut next = args.clone();
    let token = first["nextCursor"].as_str().unwrap();
    next["cursor"] = json!(token);
    let second = run(&store, &scope, "find_entities", next.clone()).unwrap();
    assert_eq!(ids(&second), [id(2), id(1)]);
    assert_eq!(second["hasMore"], false);
    assert_eq!(second["nextCursor"], Value::Null);
    assert_eq!(first["selectionDigest"], second["selectionDigest"]);

    let single_scope = Scope {
        spaces: vec![HOME.into()],
        today: scope.today.clone(),
        zone: scope.zone.clone(),
    };
    assert!(run(&store, &single_scope, "find_entities", next.clone()).is_err());
    assert!(run(
        &store,
        &single_scope,
        "find_entities",
        json!({"spaceId":OTHER})
    )
    .is_err());
    let mut bad = next.clone();
    bad["limit"] = json!(1);
    assert!(run(&store, &scope, "find_entities", bad.clone()).is_err());
    bad = next.clone();
    bad["journalFrom"] = json!("2023-12-30");
    assert!(run(&store, &scope, "find_entities", bad.clone()).is_err());
    bad = next.clone();
    bad["cursor"] = json!(token.replacen("1:2:", "1:1:", 1));
    assert!(run(&store, &scope, "find_entities", bad.clone()).is_err());
    bad["cursor"] = json!(1);
    assert!(run(&store, &scope, "find_entities", bad).is_err());
    scope.zone = "Asia/Tokyo".into();
    assert!(run(&store, &scope, "find_entities", next.clone()).is_err());
    let same_dates = run(&store, &scope, "find_entities", args.clone()).unwrap();
    assert_eq!(ids(&same_dates), ids(&first));
    scope.zone = "America/New_York".into();

    // A changed match beyond page one invalidates both replay and its cursor.
    store
        .db
        .execute(
            "UPDATE notes SET markdown='Changed',revision=revision+1 WHERE id=?1",
            [id(1)],
        )
        .unwrap();
    let modified = run(&store, &scope, "find_entities", args).unwrap();
    assert_eq!(ids(&modified), ids(&first));
    assert_ne!(modified["selectionDigest"], first["selectionDigest"]);
    assert!(run(&store, &scope, "find_entities", next).is_err());

    let total = run(
        &store,
        &scope,
        "aggregate_entities",
        json!({
            "entity":"journal","journalFrom":"2024-02-29","groupBy":"period","limit":10
        }),
    )
    .unwrap();
    assert_eq!(total["items"][0]["count"], 3);
    assert_eq!(total["items"][1]["count"], 2);
    assert_eq!(total["items"][1]["group"], "2024-02-29");
    assert_eq!(total["items"][2]["count"], 1);
    assert_eq!(total["items"][2]["group"], "2024-03-01");
    let empty = run(
        &store,
        &scope,
        "find_entities",
        json!({
            "entity":"journal","journalFrom":"2024-02-27","journalBefore":"2024-02-29"
        }),
    )
    .unwrap();
    assert_eq!(ids(&empty), Vec::<String>::new());
    assert_eq!(empty["complete"], true);
}

#[test]
fn live_board_filters_intersect_and_keep_empty_columns_and_unassigned_cards() {
    let (_temp, store, scope) = library();
    let db = &store.db;
    for (n, space, mode) in [
        (101, HOME, "BOARD"),
        (102, HOME, "LIST"),
        (103, OTHER, "BOARD"),
    ] {
        db.execute(
            "INSERT INTO folders(id,workspace_id,name) VALUES(?1,?2,?3)",
            params![id(n), space, format!("Folder {n}")],
        )
        .unwrap();
        db.execute(
            "INSERT INTO folder_preferences(folder_id,view_mode) VALUES(?1,?2)",
            params![id(n), mode],
        )
        .unwrap();
    }
    for (n, folder) in [(201, 101), (202, 101), (203, 102)] {
        db.execute(
            "INSERT INTO kanban_columns VALUES(?1,?2,?3,0)",
            params![id(n), id(folder), format!("Column {n}")],
        )
        .unwrap();
    }
    for (n, space, folder) in [
        (1, HOME, 101),
        (2, HOME, 101),
        (3, HOME, 102),
        (4, OTHER, 103),
    ] {
        db.execute(
            "INSERT INTO notes(id,workspace_id,folder_id,title,markdown,checklist,modified_at)
            VALUES(?1,?2,?3,'Card','- [ ] Ship now',?4,'2024-03-12T08:00:00.000Z')",
            params![
                id(n),
                space,
                id(folder),
                json!([{"id":id(300+n),"plannedDate":"2024-03-11"}]).to_string()
            ],
        )
        .unwrap();
    }
    for (note, folder, column) in [(1, 101, 201), (3, 102, 203)] {
        db.execute(
            "INSERT INTO card_positions VALUES(?1,?2,?3,1)",
            params![id(note), id(folder), id(column)],
        )
        .unwrap();
    }
    for (n, area, trashed) in [
        (6, "archive", false),
        (7, "templates", false),
        (8, "notes", true),
    ] {
        db.execute(
            "INSERT INTO notes(id,workspace_id,area,deleted_at,title) VALUES(?1,?2,?3,?4,'Card')",
            params![
                id(n),
                HOME,
                area,
                trashed.then_some("2024-03-11T00:00:00.000Z")
            ],
        )
        .unwrap();
    }
    db.execute(
        "INSERT INTO notes(id,workspace_id,day,title) VALUES(?1,?2,'2024-03-11','Card')",
        params![id(9), HOME],
    )
    .unwrap();
    let board_filter = json!({"entity":"note","boardOnly":true});
    let cards = run(&store, &scope, "find_entities", board_filter.clone()).unwrap();
    assert_eq!(ids(&cards), [id(1), id(2)]);
    let unassigned = run(
        &store,
        &scope,
        "find_entities",
        json!({"entity":"note","boardOnly":true,"unassigned":true}),
    )
    .unwrap();
    assert_eq!(ids(&unassigned), [id(2)]);
    assert!(unassigned["items"][0]["columnId"].is_null());
    let columns = run(
        &store,
        &scope,
        "aggregate_entities",
        json!({"entity":"note","boardOnly":true,"groupBy":"column"}),
    )
    .unwrap();
    let groups = columns["items"]
        .as_array()
        .unwrap()
        .iter()
        .skip(1)
        .map(|row| (row["group"].clone(), row["count"].clone()))
        .collect::<Vec<_>>();
    assert_eq!(columns["items"][0]["count"], 2);
    assert_eq!(
        groups,
        [
            (Value::Null, json!(1)),
            (json!(id(201)), json!(1)),
            (json!(id(202)), json!(0))
        ]
    );
    let filters = json!({"boardOnly":true,"columnId":id(201),"status":"OVERDUE","from":"2024-03-11","to":"2024-03-11","query":"SHIP"});
    let tasks = run(&store, &scope, "find_tasks", filters.clone()).unwrap();
    assert_eq!(ids(&tasks), [id(301)]);
    let mut task_totals = filters;
    task_totals["entity"] = json!("task");
    assert_eq!(
        run(&store, &scope, "aggregate_entities", task_totals).unwrap()["items"][0]["count"],
        1
    );
    let period = run(&store, &scope, "aggregate_entities", json!({
        "entity":"note","boardOnly":true,"groupBy":"period","modifiedFrom":"2024-03-12","modifiedBefore":"2024-03-13"
    })).unwrap();
    assert_eq!(period["items"][1]["group"], "2024-03-12");
    assert_eq!(period["items"][1]["count"], 2);
    let prior_stamp = cards["selectionDigest"].clone();
    db.execute(
        "UPDATE folder_preferences SET view_mode='LIST' WHERE folder_id=?1",
        [id(101)],
    )
    .unwrap();
    let empty = run(&store, &scope, "find_entities", board_filter.clone()).unwrap();
    assert!(ids(&empty).is_empty());
    assert_ne!(empty["selectionDigest"], prior_stamp);
    db.execute(
        "UPDATE folder_preferences SET view_mode='BOARD' WHERE folder_id=?1",
        [id(102)],
    )
    .unwrap();
    assert_eq!(
        ids(&run(&store, &scope, "find_entities", board_filter).unwrap()),
        [id(3)]
    );
}

#[test]
fn structured_queries_cross_legacy_candidate_and_result_limits() {
    use std::time::Instant;
    let (_temp, store, scope) = library();
    let db = &store.db;
    db.execute(
        "INSERT INTO folders(id,workspace_id,name) VALUES(?1,?2,'Active')",
        params![id(50000), HOME],
    )
    .unwrap();
    db.execute(
        "INSERT INTO folder_preferences(folder_id,view_mode) VALUES(?1,'BOARD')",
        [id(50000)],
    )
    .unwrap();
    db.execute("WITH RECURSIVE seq(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM seq WHERE n<32050)
        INSERT INTO notes(id, workspace_id, title, folder_id, markdown, checklist, modified_at)
        SELECT printf('00000000-0000-4000-8000-%012x',n), ?1, iif(n>=32048,'Late pick','Bulk note'), iif(n>=32048,?2,NULL),
        iif(n>=32048,'- [ ] Ship','- [ ] Bulk'),
        json_array(json_object('id',printf('00000000-0000-4000-8000-%012x',n+100000),'plannedDate','2024-03-10')),
        '2024-03-10T05:00:00.000Z' FROM seq", params![HOME,id(50000)]).unwrap();
    let start = Instant::now();
    let count = run(&store, &scope, "aggregate_entities", json!({
        "entity":"note","modifiedFrom":"2024-03-10","modifiedBefore":"2024-03-11","groupBy":"period","limit":2
    })).unwrap();
    println!(
        "32,050 note rows, complete filtered period count in {:?}",
        start.elapsed()
    );
    assert_eq!(count["accuracy"], "EXACT");
    assert_eq!(count["items"][0]["count"], 32_050);
    assert_eq!(count["items"][1]["count"], 32_050);
    let start = Instant::now();
    let late = run(
        &store,
        &scope,
        "find_entities",
        json!({"entity":"note","query":"Late pick"}),
    )
    .unwrap();
    println!(
        "Three literal title matches after 32,047 earlier IDs in {:?}",
        start.elapsed()
    );
    assert_eq!(ids(&late), [id(32048), id(32049), id(32050)]);
    assert_eq!(late["complete"], true);
    let start = Instant::now();
    let tasks = run(
        &store,
        &scope,
        "find_tasks",
        json!({"boardOnly":true,"status":"OVERDUE","query":"Ship"}),
    )
    .unwrap();
    println!(
        "Three overdue tasks on the sole board in {:?}",
        start.elapsed()
    );
    assert_eq!(ids(&tasks), [id(132048), id(132049), id(132050)]);
    let board_count = run(
        &store,
        &scope,
        "aggregate_entities",
        json!({"entity":"task","boardOnly":true,"status":"OVERDUE","query":"Ship"}),
    )
    .unwrap();
    assert_eq!(board_count["items"][0]["count"], 3);
}
