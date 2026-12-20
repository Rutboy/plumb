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
fn creates_a_titled_wiki_note_without_an_empty_predecessor() {
    let dir = tempdir().unwrap();
    let mut store = Store::open(dir.path().to_owned()).unwrap();
    let workspace = workspace(&mut store);
    let note = id();
    assert_eq!(
        mutation(
            &mut store,
            &workspace,
            json!({"kind":"createNote","id":note,"folderId":null,"day":null,"title":"Ideas"}),
        )
        .unwrap(),
        note
    );
    let snapshot = store.snapshot(&workspace).unwrap();
    assert_eq!(snapshot["notes"][0]["title"], "Ideas");
    assert_eq!(snapshot["notes"][0]["revision"], 0);
    assert_eq!(store.history(&workspace, &note).unwrap(), json!([]));
    assert!(matches!(
        mutation(
            &mut store,
            &workspace,
            json!({"kind":"createNote","id":id(),"day":null,"title":" "}),
        ),
        Err(Error::Invalid)
    ));
    assert_eq!(
        store.snapshot(&workspace).unwrap()["notes"],
        snapshot["notes"]
    );
}

#[test]
fn wiki_title_rename_rewrites_bound_sources_atomically_and_preserves_history() {
    let dir = tempdir().unwrap();
    let mut store = Store::open(dir.path().to_owned()).unwrap();
    let workspace = workspace(&mut store);
    let other_workspace = id();
    mutation(
        &mut store,
        &workspace,
        json!({"kind":"workspace","id":other_workspace,"name":"Other"}),
    )
    .unwrap();
    let target = id();
    let duplicate = id();
    let source = id();
    let journal = id();
    let foreign = id();
    for (space, note, day) in [
        (&workspace, &target, None),
        (&workspace, &duplicate, None),
        (&workspace, &source, None),
        (&workspace, &journal, Some("2026-03-01")),
        (&other_workspace, &foreign, None),
    ] {
        mutation(
            &mut store,
            space,
            json!({"kind":"createNote","id":note,"day":day,"title":"План"}),
        )
        .unwrap();
    }
    let regular_body =
        "🙂\r\n- [ ] Обсудить [[План|Архитектура]] и [[План]] #work\r\n\r\n`[[План]]`";
    let journal_body = "Сегодня [[План]]";
    let binding = json!({"kind":"WIKI","ordinal":0,"targetId":target});
    let bindings = json!([binding, {"kind":"WIKI","ordinal":1,"targetId":duplicate}]);
    for (note, body, tags, wiki_bindings) in [
        (&source, regular_body, json!(["work"]), bindings.clone()),
        (&journal, journal_body, json!([]), json!([binding])),
    ] {
        mutation(
            &mut store,
            &workspace,
            json!({"kind":"saveNote","id":note,"revision":0,"title":"План","markdown":body,"tags":tags,"links":["план"],"wikiBindings":wiki_bindings}),
        )
        .unwrap();
    }
    let edit = |body: &str, expected: &str, replacement: &str| {
        let from = body.find(expected).unwrap();
        json!({"ordinal":0,"from":from,"to":from+expected.len(),"expected":expected,"replacement":replacement})
    };
    let regular_patch = json!({"id":source,"revision":1,"links":["план","стратегия"],"edits":[edit(regular_body,"[[План|Архитектура]]","[[Стратегия|Архитектура]]")]});
    let journal_patch = json!({"id":journal,"revision":1,"links":["стратегия"],"edits":[edit(journal_body,"[[План]]","[[Стратегия]]")]});
    let rename = |token, sources| json!({"kind":"saveNote","id":target,"revision":0,"title":"Стратегия","markdown":"","tags":[],"links":[],"wikiRename":{"token":token,"sources":sources}});
    let first = store.snapshot(&workspace).unwrap();
    let first_token = store.wiki_rename_snapshot(&workspace).unwrap()["wikiRenameToken"].clone();
    let mut foreign_patch = journal_patch.clone();
    foreign_patch["id"] = json!(foreign);
    assert!(matches!(
        mutation(
            &mut store,
            &workspace,
            rename(first_token, json!([regular_patch, foreign_patch])),
        ),
        Err(Error::Missing)
    ));
    assert_eq!(store.snapshot(&workspace).unwrap()["notes"], first["notes"]);
    assert_eq!(
        store.snapshot(&workspace).unwrap()["references"],
        first["references"]
    );
    assert_eq!(
        store
            .history(&workspace, &source)
            .unwrap()
            .as_array()
            .unwrap()
            .len(),
        1
    );
    let token = store.wiki_rename_snapshot(&workspace).unwrap()["wikiRenameToken"].clone();
    let mut stale = journal_patch.clone();
    stale["revision"] = json!(0);
    assert!(matches!(
        mutation(
            &mut store,
            &workspace,
            rename(token, json!([regular_patch, stale]))
        ),
        Err(Error::Conflict)
    ));
    assert_eq!(store.snapshot(&workspace).unwrap()["notes"], first["notes"]);
    let token = store.wiki_rename_snapshot(&workspace).unwrap()["wikiRenameToken"].clone();
    let external = Connection::open(dir.path().join("plumb.sqlite3")).unwrap();
    external
        .execute("UPDATE notes SET title='Другой' WHERE id=?1", [&duplicate])
        .unwrap();
    assert!(matches!(
        mutation(
            &mut store,
            &workspace,
            rename(token, json!([regular_patch, journal_patch]))
        ),
        Err(Error::Conflict)
    ));
    let token = store.wiki_rename_snapshot(&workspace).unwrap()["wikiRenameToken"].clone();
    assert_eq!(
        mutation(
            &mut store,
            &workspace,
            rename(token, json!([regular_patch, journal_patch]))
        )
        .unwrap(),
        1,
    );
    drop(store);
    let store = Store::open(dir.path().to_owned()).unwrap();
    let snapshot = store.snapshot(&workspace).unwrap();
    let changed = |id: &str| {
        snapshot["notes"]
            .as_array()
            .unwrap()
            .iter()
            .find(|row| row["id"] == id)
            .unwrap()
    };
    assert_eq!(changed(&target)["title"], "Стратегия");
    assert_eq!(
        changed(&source)["markdown"],
        regular_body.replacen("[[План|Архитектура]]", "[[Стратегия|Архитектура]]", 1)
    );
    assert_eq!(changed(&source)["wikiBindings"], bindings);
    assert_eq!(changed(&journal)["markdown"], "Сегодня [[Стратегия]]");
    assert_eq!(
        store.history_snapshot(&workspace, &source, 1).unwrap()["markdown"],
        regular_body
    );
    assert_eq!(
        store.history_snapshot(&workspace, &journal, 1).unwrap()["markdown"],
        journal_body
    );
    assert!(snapshot["references"]
        .as_array()
        .unwrap()
        .contains(&json!({"noteId":source,"kind":"tag","value":"work"})));
    assert!(snapshot["references"]
        .as_array()
        .unwrap()
        .contains(&json!({"noteId":source,"kind":"wiki","value":"стратегия"})));
}

#[test]
fn wiki_bindings_follow_note_versions_without_rewriting_markdown() {
    let dir = tempdir().unwrap();
    let mut store = Store::open(dir.path().to_owned()).unwrap();
    let workspace = workspace(&mut store);
    let other_workspace = id();
    mutation(
        &mut store,
        &workspace,
        json!({"kind":"workspace","id":other_workspace,"name":"Other"}),
    )
    .unwrap();
    let source = id();
    let target = id();
    let foreign = id();
    for (space, note) in [
        (&workspace, &source),
        (&workspace, &target),
        (&other_workspace, &foreign),
    ] {
        mutation(
            &mut store,
            space,
            json!({"kind":"createNote","id":note,"day":null,"title":"Idea"}),
        )
        .unwrap();
    }
    let authored = "[[Idea]] and [[Idea]]\r\n\r\n";
    let binding = json!({"kind":"WIKI","ordinal":1,"targetId":target});
    let save = |revision, bindings| json!({"kind":"saveNote","id":source,"revision":revision,"title":"Idea","markdown":authored,"tags":[],"links":["idea"],"wikiBindings":bindings});
    assert_eq!(
        mutation(&mut store, &workspace, save(0, json!([binding]))).unwrap(),
        1
    );
    assert_eq!(
        mutation(&mut store, &workspace, save(1, json!([binding]))).unwrap(),
        1
    );
    assert!(matches!(
        mutation(
            &mut store,
            &workspace,
            save(
                1,
                json!([{ "kind":"WIKI", "ordinal":0, "targetId":foreign }])
            )
        ),
        Err(Error::Invalid)
    ));
    assert!(matches!(
        mutation(&mut store, &workspace, save(1, json!([binding, binding]))),
        Err(Error::Invalid)
    ));
    assert_eq!(
        mutation(&mut store, &workspace, save(1, json!([]))).unwrap(),
        2
    );
    drop(store);

    let mut store = Store::open(dir.path().to_owned()).unwrap();
    let archive = store.history_snapshot(&workspace, &source, 1).unwrap();
    assert_eq!(archive["markdown"], authored);
    assert_eq!(archive["wikiBindings"], json!([binding]));
    assert_eq!(
        mutation(
            &mut store,
            &workspace,
            save(2, archive["wikiBindings"].clone())
        )
        .unwrap(),
        3
    );
    let snapshot = store.snapshot(&workspace).unwrap();
    let saved = snapshot["notes"]
        .as_array()
        .unwrap()
        .iter()
        .find(|note| note["id"] == source)
        .unwrap();
    assert_eq!(saved["markdown"], authored);
    assert_eq!(saved["wikiBindings"], json!([binding]));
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
fn history_pages_keep_a_stable_cursor_and_load_only_the_selected_snapshot() {
    let dir = tempdir().unwrap();
    let mut store = Store::open(dir.path().to_owned()).unwrap();
    let workspace = workspace(&mut store);
    let note = id();
    mutation(
        &mut store,
        &workspace,
        json!({"kind":"createNote","id":note,"folderId":null,"day":null}),
    )
    .unwrap();
    for revision in 0..56 {
        mutation(
            &mut store,
            &workspace,
            json!({"kind":"saveNote","id":note,"revision":revision,"title":"Note","markdown":format!("Stored {}\r\n", revision + 1),"tags":[],"links":[]}),
        )
        .unwrap();
    }

    let first = store.history_page(&workspace, &note, None).unwrap();
    let rows = first["revisions"].as_array().unwrap();
    assert_eq!(rows.len(), 50);
    assert_eq!(rows[0]["revision"], 55);
    assert!(rows.iter().all(|row| row.get("markdown").is_none()));
    let cursor = first["nextCursor"].as_i64().unwrap();
    assert_eq!(cursor, 6);
    mutation(
        &mut store,
        &workspace,
        json!({"kind":"saveNote","id":note,"revision":56,"title":"Later edit","markdown":"new","tags":[],"links":[]}),
    )
    .unwrap();

    let tail = store.history_page(&workspace, &note, Some(cursor)).unwrap();
    let revisions: Vec<i64> = tail["revisions"]
        .as_array()
        .unwrap()
        .iter()
        .map(|row| row["revision"].as_i64().unwrap())
        .collect();
    assert_eq!(revisions, [5, 4, 3, 2, 1, 0]);
    assert!(tail["nextCursor"].is_null());
    let version = store.history_snapshot(&workspace, &note, 5).unwrap();
    assert_eq!(version["markdown"], "Stored 5\r\n");
    assert_eq!(version["title"], "Note");
    assert!(matches!(
        store.history_snapshot(&id(), &note, 5),
        Err(Error::Missing)
    ));
    assert!(matches!(
        store.history_page(&workspace, &note, Some(-1)),
        Err(Error::Invalid)
    ));
}

#[test]
fn exports_canonical_markdown_without_writing_into_the_library() {
    let dir = tempdir().unwrap();
    let root = dir.path().join("live");
    let mut store = Store::open(root.clone()).unwrap();
    let workspace = workspace(&mut store);
    let note = id();
    mutation(
        &mut store,
        &workspace,
        json!({"kind":"createNote","id":note,"folderId":null,"day":"2026-01-03"}),
    )
    .unwrap();
    let original = "# Запись\r\n\r\n- [ ]  Original spacing\r\n";
    mutation(
        &mut store,
        &workspace,
        json!({"kind":"saveNote","id":note,"revision":0,"title":"Legacy title","markdown":original,"tags":[],"links":[]}),
    )
    .unwrap();

    let (title, markdown, russian) = store.note_export(&workspace, &note).unwrap();
    assert_eq!(crate::markdown_filename(&title, russian), "2026-01-03.md");
    assert_eq!(crate::markdown_filename("CON.foo?", false), "_CON.foo.md");
    assert!(matches!(
        store.note_export(&id(), &note),
        Err(Error::Missing)
    ));
    let download_name = "journal.md";
    let target = dir.path().join(download_name);
    fs::write(&target, b"older export").unwrap();
    let download = store
        .write_note_download(dir.path(), download_name, markdown.as_bytes())
        .unwrap();
    assert_eq!(download.file_name().unwrap(), "journal (1).md");
    assert_eq!(fs::read(&download).unwrap(), original.as_bytes());
    assert_eq!(fs::read(&target).unwrap(), b"older export");
    assert!(matches!(
        store.write_note_download(&root, download_name, markdown.as_bytes()),
        Err(Error::Invalid)
    ));
    assert!(matches!(
        store.write_note_download(dir.path(), "../elsewhere.md", markdown.as_bytes()),
        Err(Error::Invalid)
    ));
    assert_eq!(store.note_export(&workspace, &note).unwrap().1, original);
}

#[test]
fn native_file_drop_routes_main_window_coordinates_and_consumes_an_opaque_ticket() {
    let dir = tempdir().unwrap();
    let library = dir.path().join("live");
    let state = super::AppState {
        store: Store::open(library.clone()).unwrap().into(),
        close_guard: false.into(),
        dropped_files: Default::default(),
    };
    let source = dir.path().join("synthetic.txt");
    let authored = b"Synthetic Explorer drop";
    fs::write(&source, authored).unwrap();
    let event = tauri::WindowEvent::DragDrop(tauri::DragDropEvent::Drop {
        paths: vec![source],
        position: tauri::PhysicalPosition::new(72.0, 100.0),
    });

    assert!(state.record_file_drop("other", &event, 1.0).is_none());
    let leave = tauri::WindowEvent::DragDrop(tauri::DragDropEvent::Leave);
    assert!(state.record_file_drop("main", &leave, 1.0).is_none());
    let native = state.record_file_drop("main", &event, 1.0).unwrap();
    assert_eq!(
        serde_json::to_value(&native).unwrap(),
        json!({"ticket":native.ticket,"x":72.0,"y":100.0})
    );
    assert_eq!(fs::read_dir(library.join("media")).unwrap().count(), 0);
    let appkit = state.record_file_drop("main", &event, 2.0).unwrap();
    assert_eq!((appkit.x, appkit.y), (144.0, 200.0));

    let mut imported = state.import_file_drop(&native.ticket, false).unwrap();
    assert_eq!(imported.len(), 1);
    let attachment = imported.pop().unwrap();
    assert_eq!(
        (attachment.name.as_str(), attachment.kind.as_str()),
        ("synthetic.txt", "file")
    );
    assert_eq!(
        fs::read(library.join("media").join(&attachment.filename)).unwrap(),
        authored
    );
    assert!(matches!(
        state.import_file_drop(&native.ticket, false),
        Err(Error::Missing)
    ));
    assert!(matches!(
        state.import_file_drop("unissued", false),
        Err(Error::Missing)
    ));
}

#[test]
fn audio_drop_rejects_other_content_before_importing() {
    let dir = tempdir().unwrap();
    let root = dir.path().join("live");
    let store = Store::open(root.clone()).unwrap();
    let path = dir.path().join("fixture.wav");
    fs::write(&path, b"synthetic plain text").unwrap();
    assert!(matches!(
        store.import_audio_file(&path),
        Err(Error::Invalid)
    ));
    assert_eq!(fs::read_dir(root.join("media")).unwrap().count(), 0);

    fs::write(&path, b"RIFF\x04\x00\x00\x00WAVEdata").unwrap();
    let imported = store.import_audio_file(&path).unwrap();
    assert_eq!(imported.kind, "audio");
    assert_eq!(
        store.attachment(&imported.id).unwrap().filename,
        imported.filename
    );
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
    let target_note = id();
    let source_note = id();
    for note in [&target_note, &source_note] {
        mutation(
            &mut store,
            &workspace,
            json!({"kind":"createNote","id":note,"folderId":null,"day":null}),
        )
        .unwrap();
    }
    let bindings = json!([{"kind":"WIKI","ordinal":0,"targetId":target_note}]);
    for revision in 0..2 {
        mutation(
            &mut store,
            &workspace,
            json!({"kind":"saveNote","id":source_note,"revision":revision,"title":"Source","markdown":format!("[[Target]]\r\n{revision}\r\n"),"tags":[],"links":["target"],"wikiBindings":bindings}),
        )
        .unwrap();
    }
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
    let snapshot = restored.snapshot(&workspace).unwrap();
    let restored_source = snapshot["notes"]
        .as_array()
        .unwrap()
        .iter()
        .find(|note| note["id"] == source_note)
        .unwrap();
    assert_eq!(restored_source["wikiBindings"], bindings);
    assert_eq!(restored_source["markdown"], "[[Target]]\r\n1\r\n");
    assert_eq!(
        restored
            .history_snapshot(&workspace, &source_note, 1)
            .unwrap()["wikiBindings"],
        bindings
    );

    let backup_db = Connection::open(backup.join("plumb.sqlite3")).unwrap();
    backup_db
        .execute(
            "UPDATE note_versions SET wiki_bindings='[null]' WHERE note_id=?1 AND revision=1",
            [&source_note],
        )
        .unwrap();
    let live_before_restore = store.snapshot(&workspace).unwrap();
    assert!(matches!(store.restore(&backup), Err(Error::Backup)));
    assert_eq!(store.snapshot(&workspace).unwrap(), live_before_restore);
    backup_db
        .execute(
            "UPDATE note_versions SET wiki_bindings=?2 WHERE note_id=?1 AND revision=1",
            [source_note.as_str(), &bindings.to_string()],
        )
        .unwrap();
    drop(backup_db);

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

#[test]
fn restores_legacy_notes_and_history_with_empty_wiki_bindings() {
    for version in [2, 3] {
        let dir = tempdir().unwrap();
        let backup = dir.path().join("old-backup");
        fs::create_dir_all(backup.join("media")).unwrap();
        let old = Connection::open(backup.join("plumb.sqlite3")).unwrap();
        for sql in &MIGRATIONS[..version] {
            old.execute_batch(sql).unwrap();
        }
        old.pragma_update(None, "user_version", version as i64)
            .unwrap();
        let workspace = id();
        let note = id();
        let markdown = "[[Legacy target]]\r\n\r\n- [-] Earlier task\r\n";
        let previous = "[[Earlier target]]\r\n";
        old.execute("INSERT INTO workspaces VALUES (?1,'Old')", [&workspace])
            .unwrap();
        old.execute(
            "INSERT INTO notes(id,workspace_id,title,markdown,revision) VALUES (?1,?2,'Legacy',?3,1)",
            [note.as_str(), workspace.as_str(), markdown],
        )
        .unwrap();
        old.execute(
            "INSERT INTO note_versions VALUES (?1,0,'Earlier',?2,'2026-01-01T00:00:00Z')",
            [note.as_str(), previous],
        )
        .unwrap();
        drop(old);

        let mut store = Store::open(dir.path().join("live")).unwrap();
        store.restore(&backup).unwrap();
        assert_eq!(
            store.snapshot(&workspace).unwrap()["notes"][0]["markdown"],
            markdown
        );
        assert_eq!(
            store.history_snapshot(&workspace, &note, 0).unwrap()["markdown"],
            previous
        );
        for sql in [
            "SELECT wiki_bindings FROM notes WHERE id=?1",
            "SELECT wiki_bindings FROM note_versions WHERE note_id=?1",
        ] {
            let bindings: String = store.db.query_row(sql, [&note], |row| row.get(0)).unwrap();
            assert_eq!(bindings, "[]");
        }
    }
}
