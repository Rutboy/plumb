use crate::{
    model::{Error, Mutation},
    store::{Store, MIGRATIONS},
};
use rusqlite::{params, Connection};
use serde_json::{json, Value};
use std::{
    fs,
    future::{poll_fn, Future},
    task::Poll,
};
use tempfile::tempdir;
use uuid::Uuid;

mod caldav;
mod calendar_import;
mod chat_search;
mod parity;
mod performance;
mod reliability;
mod subscriptions;
mod workspace_preferences;
pub(crate) use reliability::checkpoint;

#[tokio::test]
async fn audio_import_retry_waits_for_cancelled_lease_to_release() {
    let imports = crate::AudioImports::default();
    let original_id = Uuid::new_v4();
    let original = imports.begin(Some(original_id)).await.unwrap();
    assert!(matches!(imports.begin(None).await, Err(Error::Conflict)));
    imports.cancel(Some(original_id));
    let mut retry = std::pin::pin!(imports.begin(None));
    poll_fn(|cx| {
        assert!(retry.as_mut().poll(cx).is_pending());
        Poll::Ready(())
    })
    .await;
    assert!(matches!(imports.begin(None).await, Err(Error::Conflict)));
    drop(original);
    let replacement = retry.await.unwrap();
    imports.cancel(Some(original_id));
    assert!(!replacement.stop.load(std::sync::atomic::Ordering::SeqCst));
    assert!(matches!(imports.begin(None).await, Err(Error::Conflict)));
    drop(replacement);
    assert!(imports.begin(None).await.is_ok());
}

#[tokio::test]
async fn cancelling_waiting_audio_import_keeps_original_lease_until_release() {
    let imports = crate::AudioImports::default();
    let original = imports.begin(None).await.unwrap();
    imports.cancel(None);
    let retry_id = Uuid::new_v4();
    let mut retry = std::pin::pin!(imports.begin(Some(retry_id)));
    poll_fn(|cx| {
        assert!(retry.as_mut().poll(cx).is_pending());
        Poll::Ready(())
    })
    .await;
    imports.cancel(Some(retry_id));
    assert!(matches!(retry.await, Err(Error::AudioCancelled)));
    assert!(imports.0.lock().unwrap().active.is_some());
    assert!(imports.0.lock().unwrap().waiting.is_none());
    drop(original);
    assert!(imports.begin(None).await.is_ok());
}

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
fn note_dates_follow_content_and_survive_lifecycle_and_backup() {
    let dir = tempdir().unwrap();
    let live = dir.path().join("live");
    let mut store = Store::open(live.clone()).unwrap();
    let ws = workspace(&mut store);
    let note = id();
    let now = |store: &Store| -> String {
        store
            .db
            .query_row("SELECT strftime('%Y-%m-%dT%H:%M:%fZ','now')", [], |row| {
                row.get(0)
            })
            .unwrap()
    };
    let dates = |store: &Store, note: &str| -> (Option<String>, Option<String>) {
        store
            .db
            .query_row(
                "SELECT created_at,modified_at FROM notes WHERE id=?",
                [note],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap()
    };
    let before = now(&store);
    mutation(
        &mut store,
        &ws,
        json!({"kind":"createNote","id":note,"title":"First"}),
    )
    .unwrap();
    let (created, modified) = dates(&store, &note);
    assert_eq!(created, modified);
    assert!((before..=now(&store)).contains(&created.unwrap()));

    // Use fixed historical timestamps to verify changes without sleeping.
    let first = "2024-02-29T23:59:59.001Z";
    store
        .db
        .execute(
            "UPDATE notes SET created_at=?1,modified_at=?1 WHERE id=?2",
            params![first, note],
        )
        .unwrap();
    let edit = |title: &str, body: &str, revision: i64| {
        json!({"kind":"saveNote","id":note,
        "revision":revision,"title":title,"markdown":body,"tags":[],"links":[]})
    };
    mutation(&mut store, &ws, edit("First", "", 0)).unwrap();
    assert_eq!(
        dates(&store, &note),
        (Some(first.into()), Some(first.into()))
    );
    mutation(&mut store, &ws, edit("First", "Edited\r\n", 0)).unwrap();
    let (created, modified) = dates(&store, &note);
    assert_eq!(created.as_deref(), Some(first));
    assert!(modified.as_deref().unwrap() > first);
    mutation(&mut store, &ws, edit("First", "Edited\r\n", 0)).unwrap();
    assert_eq!(dates(&store, &note), (created.clone(), modified));

    store
        .db
        .execute(
            "UPDATE notes SET modified_at=?1 WHERE id=?2",
            params![first, note],
        )
        .unwrap();
    mutation(&mut store, &ws, edit("Renamed", "Edited\r\n", 1)).unwrap();
    let expected = dates(&store, &note);
    assert_eq!(expected.0, created);
    assert!(expected.1.as_deref().unwrap() > first);
    let folder = id();
    let other = id();
    mutation(
        &mut store,
        &ws,
        json!({"kind":"folder","id":folder,"name":"Folder"}),
    )
    .unwrap();
    mutation(
        &mut store,
        &ws,
        json!({"kind":"workspace","id":other,"name":"Other"}),
    )
    .unwrap();
    for (space, change) in [
        (&ws, json!({"kind":"moveNote","id":note,"folderId":folder})),
        (
            &ws,
            json!({"kind":"moveNote","id":note,"destination":other}),
        ),
        (
            &other,
            json!({"kind":"moveNote","id":note,"area":"archive"}),
        ),
        (&other, json!({"kind":"trashNote","id":note})),
        (&other, json!({"kind":"restoreNote","id":note})),
        (&other, json!({"kind":"moveNote","id":note,"area":"notes"})),
        (
            &other,
            json!({"kind":"repairReferences","id":note,"revision":2,"tags":[],"links":[]}),
        ),
    ] {
        mutation(&mut store, space, change).unwrap();
        assert_eq!(dates(&store, &note), expected);
    }

    let template = id();
    mutation(
        &mut store,
        &ws,
        json!({"kind":"createNote","id":template,"area":"templates","title":"Template"}),
    )
    .unwrap();
    store
        .db
        .execute(
            "UPDATE notes SET created_at=?1,modified_at=?1 WHERE id=?2",
            params![first, template],
        )
        .unwrap();
    // The template flow creates an independent note before copying the body.
    let copy = id();
    mutation(
        &mut store,
        &ws,
        json!({"kind":"createNote","id":copy,"title":"Template"}),
    )
    .unwrap();
    assert!(dates(&store, &copy).0.as_deref().unwrap() > first);
    assert_eq!(dates(&store, &template).0.as_deref(), Some(first));
    let recovery = id();
    let recover = json!({"kind":"recoverDraft","id":recovery,"title":"Recovery","markdown":"Draft","tags":[],"links":[]});
    mutation(&mut store, &ws, recover.clone()).unwrap();
    let recovery_dates = dates(&store, &recovery);
    assert!(recovery_dates.0.as_deref().unwrap() > first);
    mutation(&mut store, &ws, recover).unwrap();
    assert_eq!(dates(&store, &recovery), recovery_dates);
    let day = id();
    mutation(
        &mut store,
        &ws,
        json!({"kind":"createNote","id":day,"day":"2024-02-29"}),
    )
    .unwrap();
    assert_eq!(dates(&store, &day), (None, None));

    let backup = store.backup(dir.path()).unwrap();
    drop(store);
    let reopened = Store::open(live).unwrap();
    assert_eq!(dates(&reopened, &note), expected);
    let mut restored = Store::open(dir.path().join("restored")).unwrap();
    restored.restore(&backup).unwrap();
    assert_eq!(dates(&restored, &note), expected);
    assert_eq!(
        restored.note_export(&other, &note).unwrap(),
        ("Renamed".into(), "Edited\r\n".into(), false)
    );
    assert_eq!(
        restored.history_snapshot(&other, &note, 1).unwrap()["title"],
        "First"
    );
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
        audio: Default::default(),
        store: std::sync::Mutex::new(Store::open(library.clone()).unwrap()).into(),
        close_guard: false.into(),
        calendar_routes: Default::default(),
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

pub(crate) fn silence_wav() -> Vec<u8> {
    let samples = 16000u32;
    let mut wav = b"RIFF".to_vec();
    wav.extend((36 + samples * 2).to_le_bytes());
    wav.extend(b"WAVEfmt \x10\0\0\0\x01\0\x01\0\x80\x3e\0\0\0\x7d\0\0\x02\0\x10\0data");
    wav.extend((samples * 2).to_le_bytes());
    wav.resize(44 + samples as usize * 2, 0);
    wav
}

#[test]
fn audio_import_validates_bytes_and_rolls_back_failed_publication() {
    let dir = tempdir().unwrap();
    let root = dir.path().join("live");
    let store = Store::open(root.clone()).unwrap();
    let path = dir.path().join("fixture.wav");
    let prepare = || Store::prepare_audio(&path, &root, || true);
    for bytes in [
        b"synthetic plain text".as_slice(),
        b"RIFF\x04\x00\x00\x00WAVEdata".as_slice(),
    ] {
        fs::write(&path, bytes).unwrap();
        assert!(matches!(prepare(), Err(Error::AudioInvalid)));
        assert_eq!(fs::read_dir(root.join("media")).unwrap().count(), 0);
    }

    fs::write(&path, silence_wav()).unwrap();

    let imported = store.publish_audio(prepare().unwrap(), || true).unwrap();
    assert_eq!(imported.kind, "audio");
    assert_eq!(imported.name, "fixture.m4a");
    assert!(matches!(
        store.publish_audio(prepare().unwrap(), || false),
        Err(Error::AudioCancelled)
    ));
    store.db.execute_batch(
        "CREATE TRIGGER broken_save BEFORE INSERT ON attachments BEGIN SELECT RAISE(FAIL,'fixture'); END;",
    ).unwrap();
    assert!(store.publish_audio(prepare().unwrap(), || true).is_err());
    assert_eq!(fs::read_dir(root.join("media")).unwrap().count(), 1);
    drop(store);
    assert_eq!(
        Store::open(root)
            .unwrap()
            .attachment(&imported.id)
            .unwrap()
            .filename,
        imported.filename
    );
}

#[test]
#[ignore = "requires synthetic cases.json corpus"]
fn video_is_opaque_in_ordinary_import_and_audio_via_drop_ticket() {
    let dir = tempdir().unwrap();
    let root = dir.path().join("live");
    let corpus = std::path::PathBuf::from(std::env::var_os("PLUMB_TEST_MEDIA_CORPUS").unwrap());
    let path = corpus.join("second.mp4");
    let store = Store::open(root.clone()).unwrap();
    let ordinary = store
        .import_files(std::slice::from_ref(&path))
        .unwrap()
        .remove(0);
    assert_eq!(ordinary.kind, "file");
    assert_eq!(
        fs::read(root.join("media").join(ordinary.filename)).unwrap(),
        fs::read(&path).unwrap()
    );
    let state = super::AppState {
        audio: Default::default(),
        store: std::sync::Mutex::new(store).into(),
        close_guard: false.into(),
        calendar_routes: Default::default(),
        dropped_files: Default::default(),
    };
    let ticket = state.issue_drop("main", vec![path], 0., 0.).unwrap().ticket;
    let items = state.import_file_drop(&ticket, true).unwrap();
    assert_eq!(items.len(), 1);
    assert_eq!(items[0].kind, "audio");
    assert!(items[0].filename.ends_with(".m4a"));
    assert!(matches!(
        state.import_file_drop(&ticket, true),
        Err(Error::Missing)
    ));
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
        json!({"kind":"folder","id":board,"board":true,"name":"Board"}),
    )
    .unwrap();
    assert!(mutation(
        &mut store,
        &other,
        json!({"kind":"kanban","folderId":board,"action":{"kind":"addColumn","id":id(),"name":"Other"}})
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
fn checklist_change_rolls_back_stale_second_write_and_preserves_backup() {
    let dir = tempdir().unwrap();
    let mut store = Store::open(dir.path().join("live")).unwrap();
    let ws = workspace(&mut store);
    let (source, target, task) = (id(), id(), id());
    let entry = json!({"id":task,"seriesId":id(),"recurrence":{"version":1,"unit":"MONTH","interval":1,"startDate":"2026-01-31"}});
    mutation(
        &mut store,
        &ws,
        json!({"kind":"createNote","id":source,"day":"2026-01-31"}),
    )
    .unwrap();
    mutation(&mut store,&ws,json!({"kind":"saveNote","id":source,"revision":0,"title":"","markdown":"- [ ] Repeat","tags":[],"links":[],"checklist":[entry]})).unwrap();
    let before = store.snapshot(&ws).unwrap();
    let mut move_task = json!({"kind":"checklistChange","changes":[
    {"id":source,"day":"2026-01-31","create":false,"revision":1,"epoch":1,"markdown":"","tags":[],"links":[],"wikiBindings":[],"checklist":[]},
    {"id":target,"day":"2026-02-28","create":true,"revision":1,"epoch":0,"markdown":"- [ ] Repeat","tags":[],"links":[],"wikiBindings":[],"checklist":[entry]}
    ]});
    assert!(mutation(&mut store, &ws, move_task.clone()).is_err());
    assert_eq!(store.snapshot(&ws).unwrap(), before);
    move_task["changes"][1]["revision"] = json!(0);
    mutation(&mut store, &ws, move_task.clone()).unwrap();
    assert!(mutation(&mut store, &ws, move_task).is_err());
    let backup = store.backup(dir.path()).unwrap();
    store.restore(&backup).unwrap();
    let after = store.snapshot(&ws).unwrap();
    let row = after["notes"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["id"] == target)
        .unwrap();
    assert_eq!(row["checklist"][0]["id"], task);
    assert_eq!(row["checklist"][0]["recurrence"]["startDate"], "2026-01-31");
    assert_eq!(row["markdown"], "- [ ] Repeat");
    assert_eq!(
        store.history_snapshot(&ws, &source, 1).unwrap()["markdown"],
        "- [ ] Repeat"
    );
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
    let archived: (String, String) = store
        .db
        .query_row(
            "SELECT id,repeat_anchor FROM tasks WHERE workspace_id=?1",
            [&workspace],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap();
    assert_eq!(archived.0, task);
    assert_eq!(archived.1, "2026-01-31");
    assert!(store.snapshot(&workspace).unwrap().get("tasks").is_none());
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

#[test]
fn folder_board_is_a_view_and_moves_are_atomic() {
    let dir = tempdir().unwrap();
    let mut store = Store::open(dir.path().join("live")).unwrap();
    let ws = workspace(&mut store);
    let (folder, child, note, other) = (id(), id(), id(), id());
    mutation(
        &mut store,
        &ws,
        json!({"kind":"workspace","id":other,"name":"Other"}),
    )
    .unwrap();
    mutation(
        &mut store,
        &ws,
        json!({"kind":"folder","id":folder,"name":"Parent","board":true}),
    )
    .unwrap();
    mutation(
        &mut store,
        &ws,
        json!({"kind":"folderExpanded","id":folder,"expanded":false}),
    )
    .unwrap();
    mutation(
        &mut store,
        &ws,
        json!({"kind":"folderView","id":folder,"viewMode":"LIST"}),
    )
    .unwrap();
    let first = store.snapshot(&ws).unwrap();
    assert_eq!(first["folders"][0]["expanded"], false);
    assert_eq!(first["folders"][0]["viewMode"], "LIST");
    let column = first["columns"][0]["id"].clone();
    mutation(
        &mut store,
        &ws,
        json!({"kind":"folderView","id":folder,"viewMode":"BOARD"}),
    )
    .unwrap();
    mutation(
        &mut store,
        &ws,
        json!({"kind":"folder","id":child,"name":"Sub","parentId":folder}),
    )
    .unwrap();
    let board = |action: Value| json!({"kind":"kanban","folderId":folder,"action":action});
    mutation(
        &mut store,
        &ws,
        board(json!({"kind":"createCard","id":note,"columnId":column,"title":"Idea"})),
    )
    .unwrap();
    mutation(&mut store,&ws,json!({"kind":"saveNote","id":note,"revision":0,"title":"Idea","markdown":"# Original\r\n","tags":[],"links":[]})).unwrap();
    let original = store.snapshot(&ws).unwrap();
    assert_eq!(original["columns"], first["columns"]);
    mutation(
        &mut store,
        &ws,
        json!({"kind":"moveFolder","id":folder,"destination":other}),
    )
    .unwrap();
    let relocated = store.snapshot(&other).unwrap();
    assert_eq!(relocated["positions"], original["positions"]);
    assert_eq!(relocated["columns"], original["columns"]);
    assert_eq!(relocated["notes"], original["notes"]);
    mutation(
        &mut store,
        &other,
        json!({"kind":"moveFolder","id":folder,"destination":ws}),
    )
    .unwrap();
    assert_eq!(original["folders"][0]["expanded"], true);
    assert!(mutation(
        &mut store,
        &ws,
        json!({"kind":"moveFolder","id":folder,"parentId":child})
    )
    .is_err());
    assert!(mutation(
        &mut store,
        &ws,
        json!({"kind":"moveFolder","id":folder,"area":"templates"})
    )
    .is_err());
    assert!(mutation(
        &mut store,
        &ws,
        board(json!({"kind":"createCard","id":id(),"columnId":id(),"title":"Invalid"}))
    )
    .is_err());
    assert!(mutation(
        &mut store,
        &ws,
        json!({"kind":"moveFolder","id":folder,"destination":id()})
    )
    .is_err());
    assert_eq!(store.snapshot(&ws).unwrap(), original);
    mutation(
        &mut store,
        &ws,
        json!({"kind":"moveFolder","id":folder,"area":"archive"}),
    )
    .unwrap();
    assert!(mutation(
        &mut store,
        &ws,
        json!({"kind":"createNote","id":id(),"folderId":child})
    )
    .is_err());
    assert_eq!(store.snapshot(&ws).unwrap()["notes"][0]["area"], "archive");
    mutation(&mut store, &ws, json!({"kind":"moveFolder","id":folder})).unwrap();
    assert_eq!(store.snapshot(&ws).unwrap(), original);
    let backup = store.backup(dir.path()).unwrap();
    mutation(
        &mut store,
        &ws,
        board(json!({"kind":"deleteColumn","id":column})),
    )
    .unwrap();
    assert_eq!(store.snapshot(&ws).unwrap()["notes"], original["notes"]);
    assert_eq!(store.snapshot(&ws).unwrap()["positions"], json!([]));
    mutation(
        &mut store,
        &ws,
        json!({"kind":"moveFolder","id":folder,"destination":other}),
    )
    .unwrap();
    assert_eq!(store.snapshot(&other).unwrap()["notes"], original["notes"]);
    assert!(mutation(
        &mut store,
        &other,
        json!({"kind":"deleteFolder","id":folder})
    )
    .is_err());
    mutation(
        &mut store,
        &other,
        json!({"kind":"deleteFolder","id":folder,"recursive":true}),
    )
    .unwrap();
    let trash = store.snapshot(&other).unwrap();
    assert!(trash["notes"][0]["deletedAt"].is_string());
    assert_eq!(trash["folders"], json!([]));
    assert_eq!(
        store.history_snapshot(&other, &note, 0).unwrap()["title"],
        "Idea"
    );
    store.restore(&backup).unwrap();
    assert_eq!(store.snapshot(&ws).unwrap(), original);
}

#[test]
fn series_slot_exceptions_links_and_rollback_survive_restore() {
    let dir = tempdir().unwrap();
    let mut store = Store::open(dir.path().join("live")).unwrap();
    let ws = workspace(&mut store);
    let calendar = store.snapshot(&ws).unwrap()["calendars"][0]["id"].clone();
    let (series, first) = (id(), id());
    let event = json!({"id":first,"calendarId":calendar,"title":"Planning","start":"2026-03-28T08:00:00Z","end":"2026-03-28T08:30:00Z","allDay":false,"timeZone":"Europe/Berlin","location":"","description":""});
    let rule = json!({"version":1,"unit":"DAY","interval":1,"startDate":"2026-03-28"});
    let definition = json!({"rule":rule,"title":"Planning","allDay":false,"timeZone":"Europe/Berlin","startTime":"09:00","endTime":"09:30","endDayOffset":0});
    mutation(
        &mut store,
        &ws,
        json!({"kind":"createSeries","seriesId":series,"definition":definition,"event":event}),
    )
    .unwrap();
    let wrong_seed = json!({"kind":"createSeries","seriesId":id(),"definition":definition,"event":{
      "id":id(),"calendarId":calendar,"title":"Planning","start":"2026-03-27T08:00:00Z","end":"2026-03-27T08:30:00Z","allDay":false,"timeZone":"Europe/Berlin","location":"","description":""
    }});
    assert!(mutation(&mut store, &ws, wrong_seed).is_err());
    let expand = json!({"kind":"materializeMeetings","occurrences":[{"seriesId":series,"revision":1,"slot":"2026-03-29","start":"2026-03-29T07:00:00Z","end":"2026-03-29T07:30:00Z"}]});
    for (field, value) in [
        ("slot", "2026-02-30"),
        ("slot", "2026-03-30"),
        ("start", "2026-03-29T08:00:00Z"),
        ("end", "2026-03-29T07:31:00Z"),
    ] {
        let mut bad = expand.clone();
        bad["occurrences"][0][field] = json!(value);
        assert!(mutation(&mut store, &ws, bad).is_err());
    }
    let mut bad = event.clone();
    bad["timeZone"] = json!("Mars/Olympus");
    assert!(mutation(&mut store, &ws, json!({"kind":"event","event":bad})).is_err());
    bad["timeZone"] = json!("UTC");
    bad["start"] = json!("2026-02-30T08:00:00Z");
    assert!(mutation(&mut store, &ws, json!({"kind":"event","event":bad})).is_err());
    mutation(&mut store, &ws, expand.clone()).unwrap();
    let second = store.snapshot(&ws).unwrap()["events"][1]["id"].clone();
    let movement = json!({"kind":"moveEvent","id":second,"previousStart":"2026-03-29T07:00:00Z","previousEnd":"2026-03-29T07:30:00Z","start":"2026-03-29","end":"2026-03-30","allDay":true});
    mutation(&mut store, &ws, movement.clone()).unwrap();
    assert!(mutation(&mut store, &ws, movement).is_err());
    mutation(&mut store, &ws, expand.clone()).unwrap();
    assert_eq!(
        store.snapshot(&ws).unwrap()["events"][1]["start"],
        "2026-03-29"
    );
    for title in ["Agenda", "Minutes"] {
        mutation(
            &mut store,
            &ws,
            json!({"kind":"linkMeetingNote","id":first,"noteId":id(),"title":title}),
        )
        .unwrap();
    }
    assert!(mutation(
        &mut store,
        &ws,
        json!({"kind":"linkMeetingNote","id":id(),"noteId":id(),"title":"Orphan"})
    )
    .is_err());
    mutation(&mut store, &ws, json!({"kind":"deleteEvent","id":second})).unwrap();
    let backup = store.backup(dir.path()).unwrap();
    store.restore(&backup).unwrap();
    mutation(&mut store, &ws, expand).unwrap();
    let saved = store.snapshot(&ws).unwrap();
    assert_eq!(saved["events"].as_array().unwrap().len(), 1);
    assert_eq!(saved["meetingNotes"].as_array().unwrap().len(), 2);
    assert_eq!(saved["notes"].as_array().unwrap().len(), 2);
    mutation(&mut store, &ws, json!({"kind":"deleteSeries","id":first})).unwrap();
    let end = store.snapshot(&ws).unwrap();
    assert_eq!(end["events"], json!([]));
    assert_eq!(end["notes"], saved["notes"]);
    assert_eq!(end["meetingNotes"], json!([]));
}

#[test]
fn restores_deleted_day_by_appending_without_losing_task_identity() {
    let dir = tempdir().unwrap();
    let mut store = Store::open(dir.path().into()).unwrap();
    let ws = workspace(&mut store);
    let (source, target, first, second) = (id(), id(), id(), id());
    for (note, task, text) in [
        (&source, &first, "- [ ] First"),
        (&target, &second, "- [ ] Second"),
    ] {
        mutation(
            &mut store,
            &ws,
            json!({"kind":"createNote","id":note,"day":"2026-01-31"}),
        )
        .unwrap();
        mutation(&mut store,&ws,json!({"kind":"saveNote","id":note,"revision":0,"title":"","markdown":text,"tags":[],"links":[],"checklist":[{"id":task}]})).unwrap();
        if *note == source {
            mutation(&mut store, &ws, json!({"kind":"trashNote","id":note})).unwrap();
        }
    }
    let mut restore = json!({"kind":"mergeJournal","id":source,"target":target,"revision":1,"epoch":0,"sourceEpoch":1,"mode":"append","tags":[],"links":[],"wikiBindings":[],"checklist":[{"id":second},{"id":first}]});
    assert!(mutation(&mut store, &ws, restore.clone()).is_err());
    assert_eq!(
        store.snapshot(&ws).unwrap()["notes"]
            .as_array()
            .unwrap()
            .len(),
        2
    );
    restore["epoch"] = json!(1);
    mutation(&mut store, &ws, restore.clone()).unwrap();
    assert!(mutation(&mut store, &ws, restore).is_err());
    let result = store.snapshot(&ws).unwrap();
    assert_eq!(
        result["notes"][0]["markdown"],
        "- [ ] Second\n\n- [ ] First"
    );
    assert_eq!(result["notes"][0]["checklist"][1]["id"], first);
    assert_eq!(
        store.history_snapshot(&ws, &target, 1).unwrap()["markdown"],
        "- [ ] Second"
    );
}

#[test]
fn schema_four_upgrade_and_restore_keep_links_and_markdown_bytes() {
    let dir = tempdir().unwrap();
    let old = dir.path().join("v4");
    fs::create_dir_all(old.join("media")).unwrap();
    let db = Connection::open(old.join("plumb.sqlite3")).unwrap();
    for sql in &MIGRATIONS[..4] {
        db.execute_batch(sql).unwrap()
    }
    db.pragma_update(None, "user_version", 4).unwrap();
    let (ws, note, cal, event) = (id(), id(), id(), id());
    db.execute("INSERT INTO workspaces VALUES(?1,'Old')", [&ws])
        .unwrap();
    let markdown = "- [ ] Plan\r\n- [x] Done\r\n\r\n";
    db.execute(
        "INSERT INTO notes(id,workspace_id,markdown,revision) VALUES(?1,?2,?3,7)",
        [&note, &ws, &markdown.to_string()],
    )
    .unwrap();
    db.execute(
        "INSERT INTO calendars VALUES(?1,?2,'Calendar')",
        [&cal, &ws],
    )
    .unwrap();
    db.execute("INSERT INTO events VALUES(?1,?2,?3,'All day','2026-03-01','2026-03-02',1,'','',?4,NULL,NULL)",[&event,&ws,&cal,&note]).unwrap();
    drop(db);
    let mut restored = Store::open(dir.path().join("restored")).unwrap();
    restored.restore(&old).unwrap();
    let mut upgraded = Store::open(old).unwrap();
    let before = restored.snapshot(&ws).unwrap();
    assert_eq!(upgraded.snapshot(&ws).unwrap(), before);
    assert_eq!(before["events"][0]["noteId"], note);
    let index = json!({"kind":"indexChecklist","id":note,"revision":7,"count":2});
    mutation(&mut upgraded, &ws, index.clone()).unwrap();
    let indexed = upgraded.snapshot(&ws).unwrap();
    assert_eq!(indexed["notes"][0]["markdown"], markdown);
    assert_eq!(indexed["notes"][0]["revision"], 7);
    assert_eq!(
        indexed["notes"][0]["updatedAt"],
        before["notes"][0]["updatedAt"]
    );
    assert_eq!(
        indexed["notes"][0]["checklist"].as_array().unwrap().len(),
        2
    );
    mutation(&mut upgraded, &ws, index).unwrap();
    assert_eq!(upgraded.snapshot(&ws).unwrap(), indexed);
    let invalid = upgraded.backup(dir.path()).unwrap();
    let tampered = Connection::open(invalid.join("plumb.sqlite3")).unwrap();
    tampered
        .execute("UPDATE notes SET checklist='[{}]'", [])
        .unwrap();
    drop(tampered);
    assert!(restored.restore(&invalid).is_err());
    assert_eq!(restored.snapshot(&ws).unwrap(), before);
}
#[test]
fn calendar_drop_consumes_only_ics_tickets_and_import_is_atomic() {
    let dir = tempdir().unwrap();
    let mut store = Store::open(dir.path().join("live")).unwrap();
    let ws = workspace(&mut store);
    let before = store.snapshot(&ws).unwrap();
    let calendar = id();
    let mut row = json!({"id":id(),"calendarId":calendar,"title":"Test","start":"2026-03-29","end":"2026-03-30","allDay":true,"description":"","location":"","importKey":"test"});
    let first = row.clone();
    row["id"] = json!(id());
    row["end"] = json!("2026-03-29");
    assert!(mutation(&mut store,&ws,json!({"kind":"importCalendar","id":calendar,"name":"File","color":"blue","events":[first,row]})).is_err());
    assert_eq!(store.snapshot(&ws).unwrap(), before);
    let state = super::AppState {
        audio: Default::default(),
        store: std::sync::Mutex::new(store).into(),
        close_guard: false.into(),
        calendar_routes: Default::default(),
        dropped_files: Default::default(),
    };
    for ext in ["txt", "ics"] {
        let source = dir.path().join(format!("test.{ext}"));
        fs::write(&source, b"BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n").unwrap();
        let event = tauri::WindowEvent::DragDrop(tauri::DragDropEvent::Drop {
            paths: vec![source],
            position: tauri::PhysicalPosition::new(0.0, 0.0),
        });
        let drop = state.record_file_drop("main", &event, 1.0).unwrap();
        assert_eq!(state.calendar_drop(&drop.ticket).is_ok(), ext == "ics");
        assert!(state.calendar_drop(&drop.ticket).is_err());
    }
}

#[test]
fn shared_local_calendar_keeps_one_event_and_scopes_its_notes() {
    let dir = tempdir().unwrap();
    let mut store = Store::open(dir.path().join("live")).unwrap();
    let a = workspace(&mut store);
    let b = id();
    mutation(
        &mut store,
        &a,
        json!({"kind":"workspace","id":b,"name":"Other"}),
    )
    .unwrap();
    let calendar = id();
    let edit = |ids: Value| json!({"kind":"calendar","id":calendar,"name":"Work","spaceIds":ids});
    mutation(&mut store, &a, edit(json!([a]))).unwrap();
    let event = id();
    let input = json!({"id":event,"calendarId":calendar,"title":"Planning","start":"2026-03-29","end":"2026-03-30","allDay":true,"description":"","location":""});
    let new_meeting = json!({"kind":"event","event":input});
    assert!(mutation(&mut store, &b, new_meeting.clone()).is_err());
    assert!(mutation(&mut store, &b, edit(json!([a, b]))).is_err());
    mutation(&mut store, &a, edit(json!([a, b]))).unwrap();
    mutation(&mut store, &b, new_meeting).unwrap();
    let (n1, n2, n3) = (id(), id(), id());
    for (space, note) in [(&a, &n1), (&b, &n2), (&b, &n3)] {
        mutation(
            &mut store,
            space,
            json!({"kind":"linkMeetingNote","noteId":note,"id":event,"title":"Agenda"}),
        )
        .unwrap();
    }
    let first = store.snapshot(&a).unwrap();
    let second = store.snapshot(&b).unwrap();
    assert_eq!(second["calendars"][0]["spaceIds"], json!([a, b]));
    assert_eq!(first["events"][0]["id"], second["events"][0]["id"]);
    assert_eq!(first["events"][0]["noteId"], n1);
    assert_eq!(second["events"][0]["noteId"], n2);
    assert_eq!(first["meetingNotes"].as_array().unwrap().len(), 1);
    assert!(!first.to_string().contains(&n2));
    assert!(!second.to_string().contains(&n1));
    assert!(mutation(
        &mut store,
        &b,
        json!({"kind":"unlinkMeetingNote","id":event,"noteId":n1})
    )
    .is_err());
    mutation(&mut store, &b, json!({"kind":"trashNote","id":n2})).unwrap();
    assert_eq!(store.snapshot(&b).unwrap()["events"][0]["noteId"], n3);
    let backup = store.backup(dir.path()).unwrap();
    assert!(mutation(&mut store, &a, edit(json!([]))).is_err());
    assert!(mutation(&mut store, &a, edit(json!([a, id()]))).is_err());
    assert_eq!(store.snapshot(&a).unwrap(), first);
    mutation(&mut store, &a, edit(json!([b]))).unwrap();
    assert_eq!(store.snapshot(&a).unwrap()["events"], json!([]));
    assert_eq!(store.snapshot(&b).unwrap()["events"][0]["id"], event);
    assert!(mutation(&mut store, &a, json!({"kind":"deleteEvent","id":event})).is_err());
    store.restore(&backup).unwrap();
    assert_eq!(store.snapshot(&a).unwrap(), first);
    mutation(
        &mut store,
        &a,
        json!({"kind":"moveNote","id":n1,"destination":b}),
    )
    .unwrap();
    assert_eq!(
        store.snapshot(&a).unwrap()["events"][0]["noteId"],
        Value::Null
    );
    assert_eq!(store.snapshot(&b).unwrap()["events"][0]["noteId"], n1);
    mutation(&mut store, &b, json!({"kind":"deleteEvent","id":event})).unwrap();
    assert_eq!(store.snapshot(&a).unwrap()["events"], json!([]));
    assert_eq!(
        store.snapshot(&b).unwrap()["notes"]
            .as_array()
            .unwrap()
            .len(),
        3
    );
}

#[test]
fn deleting_empty_workspace_preserves_calendar_events_and_fallback() {
    let dir = tempdir().unwrap();
    let mut store = Store::open(dir.path().into()).unwrap();
    let a = workspace(&mut store);
    let b = id();
    mutation(
        &mut store,
        &a,
        json!({"kind":"workspace","id":b,"name":"Other"}),
    )
    .unwrap();
    let calendar = id();
    let event = id();
    mutation(
        &mut store,
        &b,
        json!({"kind":"calendar","id":calendar,"name":"Work"}),
    )
    .unwrap();
    mutation(&mut store,&b,json!({"kind":"event","event":{"id":event,"calendarId":calendar,"title":"Planning","start":"2026-03-29","end":"2026-03-30","allDay":true,"description":"","location":""}})).unwrap();
    mutation(&mut store, &b, json!({"kind":"deleteWorkspace","id":b})).unwrap();
    assert_eq!(store.snapshot(&a).unwrap()["events"][0]["id"], event);
    assert!(mutation(&mut store, &a, json!({"kind":"deleteWorkspace","id":a})).is_err());
}

#[test]
fn moved_wiki_target_is_opaque_until_reunited_including_history() {
    let dir = tempdir().unwrap();
    let mut store = Store::open(dir.path().join("live")).unwrap();
    let a = workspace(&mut store);
    let (b, source, target, other) = (id(), id(), id(), id());
    mutation(
        &mut store,
        &a,
        json!({"kind":"workspace","id":b,"name":"Other"}),
    )
    .unwrap();
    for note in [&source, &target, &other] {
        mutation(
            &mut store,
            &a,
            json!({"kind":"createNote","id":note,"title":"Plan"}),
        )
        .unwrap();
    }
    let save = |note: &str, revision: i64, markdown: &str, link: &str| json!({"kind":"saveNote","id":note,"revision":revision,"title":"Plan","markdown":markdown,"tags":[],"links":["plan"],"wikiBindings":[{"kind":"WIKI","ordinal":0,"targetId":link}]});
    mutation(&mut store, &a, save(&source, 0, "[[Plan]]", &target)).unwrap();
    mutation(&mut store, &a, save(&source, 1, "[[Plan]]\r\n", &target)).unwrap();
    let before = store.snapshot(&a).unwrap();
    let original = before["notes"]
        .as_array()
        .unwrap()
        .iter()
        .find(|row| row["id"] == source)
        .unwrap();
    mutation(
        &mut store,
        &a,
        json!({"kind":"moveNote","id":target,"destination":b}),
    )
    .unwrap();
    let after = store.snapshot(&a).unwrap();
    let saved = after["notes"]
        .as_array()
        .unwrap()
        .iter()
        .find(|row| row["id"] == source)
        .unwrap();
    assert!(!after.to_string().contains(&target));
    assert_eq!(saved["revision"], original["revision"]);
    assert_eq!(saved["updatedAt"], original["updatedAt"]);
    assert_eq!(saved["markdown"], original["markdown"]);
    assert_eq!(
        saved["wikiBindings"],
        store.history_snapshot(&a, &source, 1).unwrap()["wikiBindings"]
    );
    assert!(mutation(&mut store, &a, save(&other, 0, "[[Plan]]", &target)).is_err());
    let alias = saved["wikiBindings"][0]["targetId"].as_str().unwrap();
    assert_ne!(alias, target);
    mutation(&mut store, &a, save(&source, 2, "[[Plan]]\nUpdated", alias)).unwrap();
    let backup = store.backup(dir.path()).unwrap();
    store.restore(&backup).unwrap();
    let bad = store.backup(dir.path()).unwrap();
    let tampered = Connection::open(bad.join("plumb.sqlite3")).unwrap();
    tampered.execute("UPDATE note_versions SET wiki_bindings=json_set(wiki_bindings,'$[0].targetId',?2) WHERE note_id=?1 AND revision=1",[&source,&target]).unwrap();
    drop(tampered);
    let unchanged = store.snapshot(&a).unwrap();
    assert!(matches!(store.restore(&bad), Err(Error::Backup)));
    assert_eq!(store.snapshot(&a).unwrap(), unchanged);
    assert_eq!(
        store.history_snapshot(&a, &source, 1).unwrap()["wikiBindings"][0]["targetId"],
        alias
    );
    mutation(&mut store, &b, json!({"kind":"trashNote","id":target})).unwrap();
    mutation(&mut store, &b, json!({"kind":"deleteNote","id":target})).unwrap();
    let purged = store.backup(dir.path()).unwrap();
    store.restore(&purged).unwrap();
    assert!(mutation(
        &mut store,
        &a,
        json!({"kind":"createNote","id":alias,"title":"Plan"})
    )
    .is_err());
    store.restore(&backup).unwrap();
    mutation(
        &mut store,
        &a,
        json!({"kind":"moveNote","id":source,"destination":b}),
    )
    .unwrap();
    let reunited = store.snapshot(&b).unwrap();
    let row = reunited["notes"]
        .as_array()
        .unwrap()
        .iter()
        .find(|row| row["id"] == source)
        .unwrap();
    assert_eq!(row["wikiBindings"][0]["targetId"], target);
    assert_eq!(
        store.history_snapshot(&b, &source, 1).unwrap()["wikiBindings"][0]["targetId"],
        target
    );
    assert_eq!(row["revision"], 3);
}

// KakDela meetings/v2: obsolete slots stay addressable by identity only when
// their rule becomes valid again. They are never recreated with another UUID.
#[test]
fn meeting_rule_changes_keep_original_slots_materials_and_exceptions() {
    let dir = tempdir().unwrap();
    let mut store = Store::open(dir.path().into()).unwrap();
    let ws = workspace(&mut store);
    let calendar = store.snapshot(&ws).unwrap()["calendars"][0]["id"].clone();
    let (series, first, note) = (id(), id(), id());
    let event = json!({"id":first,"calendarId":calendar,"title":"Plan","start":"2024-01-31","end":"2024-02-01","allDay":true,"timeZone":"UTC","location":"","description":""});
    let definition = |unit: &str| json!({"rule":{"version":1,"unit":unit,"interval":1,"startDate":"2024-01-31"},"title":"Plan","allDay":true,"timeZone":"UTC","startTime":"00:00","endTime":"00:00","endDayOffset":1});
    let create = json!({"kind":"createSeries","seriesId":series,"definition":definition("DAY"),"event":event});
    mutation(&mut store, &ws, create.clone()).unwrap();
    mutation(&mut store, &ws, create.clone()).unwrap();
    let mut conflicting = create;
    conflicting["event"]["title"] = json!("Another title");
    assert!(matches!(
        mutation(&mut store, &ws, conflicting),
        Err(Error::Conflict)
    ));
    let expand = |slot: &str, end: &str| json!({"kind":"materializeMeetings","occurrences":[{"seriesId":series,"revision":1,"slot":slot,"start":slot,"end":end}]});
    for (day, end) in [
        ("2024-02-01", "2024-02-02"),
        ("2024-02-02", "2024-02-03"),
        ("2024-02-29", "2024-03-01"),
        ("2024-03-31", "2024-04-01"),
    ] {
        mutation(&mut store, &ws, expand(day, end)).unwrap();
    }
    let before = store.snapshot(&ws).unwrap();
    let hidden = &before["events"][1]["id"];
    let moved = &before["events"][2]["id"];
    mutation(
        &mut store,
        &ws,
        json!({"kind":"linkMeetingNote","noteId":note,"id":hidden,"title":"Minutes"}),
    )
    .unwrap();
    mutation(&mut store,&ws,json!({"kind":"moveEvent","id":moved,"previousStart":"2024-02-02","previousEnd":"2024-02-03","start":"2024-04-02","end":"2024-04-03","allDay":true,"timeZone":"Europe/Berlin"})).unwrap();
    let set = |unit: &str| json!({"kind":"setRecurrence","id":first,"definition":definition(unit)});
    mutation(&mut store, &ws, set("MONTH")).unwrap();
    let mut off_rule = expand("2024-04-29", "2024-04-30");
    off_rule["occurrences"][0]["revision"] = json!(2);
    assert!(mutation(&mut store, &ws, off_rule).is_err());
    let month = store.snapshot(&ws).unwrap();
    assert_eq!(month["events"].as_array().unwrap().len(), 4);
    assert_eq!(month["events"][1]["start"], "2024-02-29");
    assert_eq!(month["events"][2]["id"], before["events"][4]["id"]);
    assert_eq!(month["events"][3]["timeZone"], "Europe/Berlin");
    assert_eq!(month["meetingNotes"], json!([]));
    assert!(mutation(&mut store, &ws, json!({"kind":"deleteSeries","id":hidden})).is_err());
    assert!(mutation(&mut store, &ws, expand("2024-05-01", "2024-05-02")).is_err());
    assert_eq!(store.snapshot(&ws).unwrap(), month);
    mutation(
        &mut store,
        &ws,
        json!({"kind":"setRecurrence","id":first,"definition":null}),
    )
    .unwrap();
    let stopped = store.snapshot(&ws).unwrap();
    assert_eq!(stopped["events"].as_array().unwrap().len(), 2);
    assert_eq!(&stopped["events"][1]["id"], moved);
    drop(store);
    let mut store = Store::open(dir.path().into()).unwrap();
    mutation(&mut store, &ws, set("DAY")).unwrap();
    let after = store.snapshot(&ws).unwrap();
    assert_eq!(&after["events"][1]["id"], hidden);
    assert_eq!(after["events"][1]["noteId"], note);
    assert_eq!(after["slots"], before["slots"]);
    mutation(&mut store, &ws, set("YEAR")).unwrap();
    mutation(&mut store, &ws, json!({"kind":"deleteSeries","id":first})).unwrap();
    assert_eq!(store.snapshot(&ws).unwrap()["notes"], month["notes"]);
    assert_eq!(store.snapshot(&ws).unwrap()["events"], json!([]));
}

#[test]
fn meeting_audio_folder_restore_and_primary_note_are_independent_of_calendar() {
    let dir = tempdir().unwrap();
    let root = dir.path().join("live");
    let mut store = Store::open(root.clone()).unwrap();
    let ws = workspace(&mut store);
    let calendar = store.snapshot(&ws).unwrap()["calendars"][0]["id"].clone();
    let (event, audio, folder, other) = (id(), id(), id(), id());
    mutation(&mut store,&ws,json!({"kind":"event","event":{"id":event,"calendarId":calendar,"title":"Meeting","start":"2026-12-30","end":"2027-01-02","allDay":true,"location":"","description":""}})).unwrap();
    mutation(
        &mut store,
        &ws,
        json!({"kind":"folder","id":folder,"name":"Plans"}),
    )
    .unwrap();
    mutation(&mut store, &ws, json!({"kind":"meetingFolder","id":folder})).unwrap();
    let create =
        json!({"kind":"linkMeetingNote","id":event,"noteId":audio,"title":"Audio","audio":true});
    for _ in 0..2 {
        mutation(&mut store, &ws, create.clone()).unwrap();
    }
    drop(store);
    let mut store = Store::open(root).unwrap();
    let snapshot = store.snapshot(&ws).unwrap();
    assert_eq!(snapshot["notes"].as_array().unwrap().len(), 1);
    assert_eq!(snapshot["notes"][0]["folderId"], folder);
    assert_eq!(snapshot["notes"][0]["markdown"], "");
    assert_eq!(snapshot["notes"][0]["audioEntryPending"], true);
    mutation(&mut store, &ws, json!({"kind":"meetingFolder","id":null})).unwrap();
    assert_eq!(store.snapshot(&ws).unwrap()["notes"], snapshot["notes"]);
    mutation(&mut store, &ws, json!({"kind":"meetingFolder","id":folder})).unwrap();
    mutation(
        &mut store,
        &ws,
        json!({"kind":"moveFolder","id":folder,"area":"archive"}),
    )
    .unwrap();
    assert!(store.snapshot(&ws).unwrap()["meetingFolder"].is_null());
    mutation(&mut store, &ws, json!({"kind":"trashNote","id":audio})).unwrap();
    mutation(
        &mut store,
        &ws,
        json!({"kind":"linkMeetingNote","id":event,"noteId":other,"title":"New","audio":true}),
    )
    .unwrap();
    mutation(&mut store, &ws, json!({"kind":"restoreNote","id":audio})).unwrap();
    let restored = store.snapshot(&ws).unwrap();
    assert_eq!(restored["events"][0]["noteId"], other);
    assert_eq!(restored["meetingNotes"].as_array().unwrap().len(), 2);
    let replacement = restored["notes"]
        .as_array()
        .unwrap()
        .iter()
        .find(|n| n["id"] == other)
        .unwrap();
    assert!(replacement["folderId"].is_null());
    mutation(
        &mut store,
        &ws,
        json!({"kind":"dismissAudioEntry","id":other}),
    )
    .unwrap();
    mutation(
        &mut store,
        &ws,
        json!({"kind":"unlinkMeetingNote","id":event,"noteId":other}),
    )
    .unwrap();
    assert_eq!(store.snapshot(&ws).unwrap()["events"][0]["noteId"], audio);
    let file = store
        .import_bytes("meeting.wav", b"RIFF1234WAVEdata")
        .unwrap();
    let body = format!("Minutes /api/note-files/{}", file.id);
    mutation(&mut store,&ws,json!({"kind":"saveNote","id":audio,"revision":0,"title":"Audio","markdown":body,"tags":[],"links":[]})).unwrap();
    let before = store.snapshot(&ws).unwrap();
    assert!(before["notes"]
        .as_array()
        .unwrap()
        .iter()
        .all(|n| n["audioEntryPending"] == false));
    mutation(
        &mut store,
        &ws,
        json!({"kind":"deleteCalendar","id":calendar}),
    )
    .unwrap();
    let backup = store.backup(dir.path()).unwrap();
    store.restore(&backup).unwrap();
    assert_eq!(store.snapshot(&ws).unwrap()["notes"], before["notes"]);
    assert_eq!(
        fs::read(
            store
                .root
                .join("media")
                .join(store.attachment(&file.id).unwrap().filename)
        )
        .unwrap(),
        b"RIFF1234WAVEdata"
    );
}
