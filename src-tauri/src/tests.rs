use crate::{
    model::{Error, Mutation},
    store::{Store, MIGRATIONS},
};
use rusqlite::Connection;
use serde_json::{json, Value};
use std::fs;
use tempfile::tempdir;
use uuid::Uuid;

fn id() -> String {
    Uuid::new_v4().to_string()
}

fn workspace(store: &mut Store) -> String {
    store.bootstrap("en").unwrap()["workspaces"][0]["id"]
        .as_str()
        .unwrap()
        .to_owned()
}

fn mutation(store: &mut Store, workspace: &str, data: Value) -> crate::model::Result<Value> {
    let request: Mutation = serde_json::from_value(data).expect("valid IPC request");
    store.mutate(workspace, request)
}

#[test]
fn upgrades_first_schema_and_preserves_a_journal_note() {
    let dir = tempdir().unwrap();
    let db = Connection::open(dir.path().join("plumb.sqlite3")).unwrap();
    db.execute_batch(MIGRATIONS[0]).unwrap();
    db.pragma_update(None, "user_version", 1).unwrap();
    let workspace = id();
    let note = id();
    db.execute("INSERT INTO workspaces VALUES (?1,'Old')", [&workspace])
        .unwrap();
    db.execute(
        "INSERT INTO notes(id,workspace_id,day,markdown) VALUES (?1,?2,'2026-01-03','Legacy')",
        [&note, &workspace],
    )
    .unwrap();
    drop(db);
    let mut store = Store::open(dir.path().to_owned()).unwrap();
    assert_eq!(
        store.bootstrap("ru").unwrap()["workspaces"][0]["name"],
        "Old"
    );
    let snapshot = store.snapshot(&workspace).unwrap();
    assert_eq!(snapshot["notes"][0]["markdown"], "Legacy");
    assert_eq!(snapshot["notes"][0]["area"], "notes");
    assert_eq!(store.search(&workspace, "Leg").unwrap(), json!([note]));
}

#[test]
fn writes_survive_restart_and_wrong_revisions_do_not_change_history() {
    let dir = tempdir().unwrap();
    let root = dir.path().to_owned();
    let mut store = Store::open(root.clone()).unwrap();
    let workspace = workspace(&mut store);
    let note = id();
    let create = json!({"kind":"createNote","id":note,"folderId":null,"day":"2026-12-19"});
    assert_eq!(
        mutation(&mut store, &workspace, create.clone()).unwrap(),
        note
    );
    let mut again = create;
    again["id"] = json!(id());
    assert_eq!(mutation(&mut store, &workspace, again).unwrap(), note);
    let save = json!({"kind":"saveNote","id":note,"revision":0,"title":"Заметка","markdown":"Hello #project","tags":["project"],"links":[]});
    assert_eq!(mutation(&mut store, &workspace, save.clone()).unwrap(), 1);
    assert_eq!(mutation(&mut store, &workspace, save).unwrap(), 1);
    assert!(matches!(
        mutation(
            &mut store,
            &workspace,
            json!({"kind":"saveNote","id":note,"revision":0,"title":"Old revision","markdown":"","tags":[],"links":[]})
        ),
        Err(Error::Conflict)
    ));
    drop(store);
    let mut store = Store::open(root).unwrap();
    assert_eq!(
        store
            .history(&workspace, &note)
            .unwrap()
            .as_array()
            .unwrap()
            .len(),
        1
    );
    assert_eq!(store.search(&workspace, "ЗАМЕТ").unwrap(), json!([note]));
    assert_eq!(
        store.snapshot(&workspace).unwrap()["references"][0]["value"],
        "project"
    );
    mutation(
        &mut store,
        &workspace,
        json!({"kind":"trashNote","id":note}),
    )
    .unwrap();
    assert_eq!(store.search(&workspace, "hello").unwrap(), json!([]));
    mutation(
        &mut store,
        &workspace,
        json!({"kind":"restoreNote","id":note}),
    )
    .unwrap();
    assert_eq!(store.search(&workspace, "hello").unwrap(), json!([note]));
}

#[test]
fn backing_up_and_restoring_includes_attachments_and_excludes_later_changes() {
    let dir = tempdir().unwrap();
    let mut store = Store::open(dir.path().join("live")).unwrap();
    let workspace = workspace(&mut store);
    let backup_parent = dir.path().join("backups");
    fs::create_dir(&backup_parent).unwrap();
    let file = store
        .import_bytes("../report.txt", b"private attachment")
        .unwrap();
    assert_eq!(file.kind, "file");
    let backup = store.backup(&backup_parent).unwrap();
    assert_eq!(
        fs::read(backup.join("media").join(&file.filename)).unwrap(),
        b"private attachment"
    );
    mutation(
        &mut store,
        &workspace,
        json!({"kind":"workspace","id":id(),"name":"Later"}),
    )
    .unwrap();
    let mut restored = Store::open(dir.path().join("restored")).unwrap();
    restored.restore(&backup).unwrap();
    assert_eq!(
        restored.bootstrap("en").unwrap()["workspaces"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    assert_eq!(restored.attachment(&file.id).unwrap().size, 18);
    fs::remove_file(backup.join("media").join(&file.filename)).unwrap();
    assert!(store.restore(&backup).is_err());
    assert_eq!(
        store.bootstrap("en").unwrap()["workspaces"]
            .as_array()
            .unwrap()
            .len(),
        2
    );
}

#[test]
fn invalid_ipc_input_and_cross_workspace_links_are_rejected() {
    assert!(serde_json::from_value::<Mutation>(
        json!({"kind":"deleteNote","id":id(),"path":"ignored"})
    )
    .is_err());
    let dir = tempdir().unwrap();
    let mut store = Store::open(dir.path().to_owned()).unwrap();
    let workspace = workspace(&mut store);
    let board = id();
    let other = id();
    mutation(
        &mut store,
        &workspace,
        json!({"kind":"workspace","id":other,"name":"Other"}),
    )
    .unwrap();
    mutation(
        &mut store,
        &workspace,
        json!({"kind":"board","id":board,"name":"Board"}),
    )
    .unwrap();
    assert!(mutation(
        &mut store,
        &other,
        json!({"kind":"task","id":id(),"boardId":board,"title":"x","status":"todo"})
    )
    .is_err());
    assert!(store.attachment("../../secret").is_err());
}

#[test]
fn updating_an_imported_event_keeps_its_identity_across_reimports() {
    let dir = tempdir().unwrap();
    let mut store = Store::open(dir.path().into()).unwrap();
    let workspace = workspace(&mut store);
    let calendar = id();
    mutation(
        &mut store,
        &workspace,
        json!({"kind":"calendar","id":calendar,"name":"Calendar"}),
    )
    .unwrap();
    let event_id = id();
    let original = json!({
        "id":event_id,"calendarId":calendar,"title":"Imported","start":"2026-03-01",
        "end":"2026-03-02","allDay":true,"location":"","description":"","importKey":"occurrence"
    });
    mutation(
        &mut store,
        &workspace,
        json!({"kind":"importEvents","events":[original]}),
    )
    .unwrap();
    let mut edit = original.clone();
    edit["title"] = json!("Edited locally");
    mutation(&mut store, &workspace, json!({"kind":"event","event":edit})).unwrap();
    let mut duplicate = original.clone();
    duplicate["id"] = json!(id());
    mutation(
        &mut store,
        &workspace,
        json!({"kind":"importEvents","events":[original,duplicate]}),
    )
    .unwrap();
    let snapshot = store.snapshot(&workspace).unwrap();
    let events = snapshot["events"].as_array().unwrap();
    assert_eq!(events.len(), 1);
    assert_eq!(events[0]["id"], event_id);
    assert_eq!(events[0]["title"], "Edited locally");
}

#[test]
fn repeated_completion_keeps_one_successor_with_the_same_anchor() {
    let dir = tempdir().unwrap();
    let mut store = Store::open(dir.path().into()).unwrap();
    let workspace = workspace(&mut store);
    let board = id();
    mutation(
        &mut store,
        &workspace,
        json!({"kind":"board","id":board,"name":"Board"}),
    )
    .unwrap();
    let task = id();
    let first = id();
    let second = id();
    let mut initial = json!({
        "kind":"task","id":task,"boardId":board,"title":"Repeat","status":"done",
        "dueDay":"2026-01-31","recurrence":"monthly","next":{"id":first,"day":"2026-02-28"}
    });
    mutation(&mut store, &workspace, initial.clone()).unwrap();
    initial["status"] = json!("todo");
    initial["next"] = Value::Null;
    mutation(&mut store, &workspace, initial.clone()).unwrap();
    initial["status"] = json!("done");
    initial["next"] = json!({"id":id(),"day":"2026-02-28"});
    mutation(&mut store, &workspace, initial).unwrap();
    mutation(
        &mut store,
        &workspace,
        json!({
            "kind":"task","id":first,"boardId":board,"title":"Repeat","status":"done",
            "dueDay":"2026-02-28","recurrence":"monthly","next":{"id":second,"day":"2026-03-31"}
        }),
    )
    .unwrap();
    let snapshot = store.snapshot(&workspace).unwrap();
    let tasks = snapshot["tasks"].as_array().unwrap();
    assert_eq!(tasks.len(), 3);
    let successor = tasks.iter().find(|row| row["id"] == second).unwrap();
    assert_eq!(successor["dueDay"], "2026-03-31");
    assert_eq!(successor["repeatAnchor"], "2026-01-31");
}

#[test]
fn restores_task_data_from_the_previous_backup_schema() {
    let dir = tempdir().unwrap();
    let backup = dir.path().join("old-backup");
    fs::create_dir_all(backup.join("media")).unwrap();
    let old = Connection::open(backup.join("plumb.sqlite3")).unwrap();
    for sql in &MIGRATIONS[..2] {
        old.execute_batch(sql).unwrap();
    }
    old.pragma_update(None, "user_version", 2).unwrap();
    let workspace = id();
    let board = id();
    old.execute("INSERT INTO workspaces VALUES (?1,'Old')", [&workspace])
        .unwrap();
    old.execute(
        "INSERT INTO boards VALUES (?1,?2,'Board')",
        [&board, &workspace],
    )
    .unwrap();
    let task = id();
    old.execute(
        "INSERT INTO tasks VALUES (?1,?2,?3,'Repeat','done','2026-01-31','monthly')",
        [&task, &workspace, &board],
    )
    .unwrap();
    drop(old);
    let mut store = Store::open(dir.path().join("live")).unwrap();
    store.restore(&backup).unwrap();
    let snapshot = store.snapshot(&workspace).unwrap();
    assert_eq!(snapshot["tasks"][0]["id"], task);
    assert_eq!(snapshot["tasks"][0]["repeatAnchor"], "2026-01-31");
}
