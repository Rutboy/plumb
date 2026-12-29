use super::*;
use std::time::Instant;

#[test]
fn installed_upgrade_fixture_supports_native_backup_and_restore() {
    let dir = tempdir().unwrap();
    let library = dir.path().join("synthetic");
    let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .unwrap();
    let generate = "import {generate} from './scripts/performance-library.mjs'; generate(process.argv[1],100,'0.9.0')";
    assert!(std::process::Command::new("node")
        .current_dir(root)
        .args(["--input-type=module", "-e", generate])
        .arg(&library)
        .status()
        .unwrap()
        .success());
    let mut store = Store::open(library).unwrap();
    let backup = store.backup(dir.path()).unwrap();
    store.restore(&backup).unwrap();
    crate::store::check_database(&store.db, true).unwrap();
}

#[test]
fn conditional_read_requires_unchanged_database_and_workspace() {
    let dir = tempdir().unwrap();
    let mut store = Store::open(dir.path().to_owned()).unwrap();
    let ws = workspace(&mut store);
    let other = id();
    mutation(
        &mut store,
        &ws,
        json!({"kind":"workspace","id":other,"name":"Other"}),
    )
    .unwrap();
    let state = store.snapshot_since(&ws, "").unwrap();
    let token = state["snapshotToken"].as_str().unwrap();
    assert!(store.snapshot_since(&ws, token).unwrap().is_null());
    assert!(!store.snapshot_since(&other, token).unwrap().is_null());
    let note = id();
    mutation(
        &mut store,
        &ws,
        json!({"kind":"createNote","id":note,"day":null,"folderId":null}),
    )
    .unwrap();
    let updated = store.snapshot_since(&ws, token).unwrap();
    assert_eq!(updated["notes"][0]["id"], note);
    let token = updated["snapshotToken"].as_str().unwrap();
    let db = Connection::open(dir.path().join("plumb.sqlite3")).unwrap();
    db.execute(
        "UPDATE notes SET task_epoch=task_epoch+1 WHERE id=?1",
        [note],
    )
    .unwrap();
    let external = store.snapshot_since(&ws, token).unwrap();
    assert_eq!(external["notes"][0]["taskEpoch"], 1);
    assert_eq!(external["notes"][0]["revision"], 0);
    assert!(store
        .snapshot_since(&ws, external["snapshotToken"].as_str().unwrap())
        .unwrap()
        .is_null());
}

fn measure<T>(name: &str, action: impl FnOnce() -> T) -> T {
    let start = Instant::now();
    let result = action();
    println!("PERF {name} {:.3}", start.elapsed().as_secs_f64() * 1000.);
    result
}

#[test]
#[ignore = "release profiling with Node 24, see docs/performance-audit.md"]
fn library_profile() {
    let dir = tempdir().unwrap();
    let library = dir.path().join("synthetic");
    let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .unwrap();
    let generate = "import {generate} from './scripts/performance-library.mjs'; generate(process.argv[1],10000)";
    assert!(std::process::Command::new("node")
        .current_dir(root)
        .args(["--input-type=module", "-e", generate])
        .arg(&library)
        .status()
        .unwrap()
        .success());
    for _ in 0..5 {
        let mut store = measure("open", || Store::open(library.clone()).unwrap());
        let ws = workspace(&mut store);
        measure("checks", || {
            crate::store::check_database(&store.db, false).unwrap()
        });
        let state = measure("snapshot", || store.snapshot(&ws).unwrap());
        let bytes = measure("encode", || serde_json::to_vec(&state).unwrap());
        assert_eq!(state["notes"].as_array().unwrap().len(), 10000);
        println!("bytes {}", bytes.len());
        measure("fts", || store.search(&ws, "Marker2Z").unwrap());
    }
    let mut store = Store::open(library.clone()).unwrap();
    let ws = workspace(&mut store);
    let indexed = store.snapshot_since(&ws, "").unwrap();
    let token = indexed["snapshotToken"].as_str().unwrap();
    for _ in 0..20 {
        assert!(measure("unchanged", || store.snapshot_since(&ws, token).unwrap()).is_null());
    }
    drop(indexed);
    for sql in [
        // Historical 0.2.4 access path. Explain only, never run it on the hot path.
        "SELECT (SELECT m.note_id FROM meeting_notes m JOIN notes n ON n.id=m.note_id
           WHERE m.event_id=events.id AND n.workspace_id=?1 AND n.deleted_at IS NULL
           ORDER BY m.rowid LIMIT 1) FROM events
           WHERE calendar_id IN (SELECT calendar_id FROM calendar_spaces WHERE workspace_id=?1)",
        "SELECT m.event_id,m.note_id FROM meeting_notes m JOIN events e ON e.id=m.event_id
         JOIN notes n ON n.id=m.note_id JOIN calendar_spaces c ON c.calendar_id=e.calendar_id
         AND c.workspace_id=n.workspace_id WHERE n.workspace_id=?1 AND n.deleted_at IS NULL ORDER BY m.rowid",
        "SELECT id,markdown FROM notes WHERE workspace_id=?1 ORDER BY updated_at DESC,rowid DESC",
        "SELECT rowid FROM note_search WHERE id=?1",
        "SELECT n.id FROM note_search s JOIN notes n ON n.id=s.id WHERE note_search MATCH ?1",
    ] {
        let mut stmt = store
            .db
            .prepare(&format!("EXPLAIN QUERY PLAN {sql}"))
            .unwrap();
        for row in stmt
            .query_map([&ws], |row| row.get::<_, String>(3))
            .unwrap()
        {
            println!("PLAN {}", row.unwrap());
        }
    }
    let note = id();
    mutation(
        &mut store,
        &ws,
        json!({"kind":"createNote","id":note,"day":null,"folderId":null,"title":"Edit"}),
    )
    .unwrap();
    for revision in 0..100 {
        let change = json!({"kind":"saveNote","revision":revision,"id":note,"title":"Edit","markdown":format!("Revision {revision} #audit"),"tags":["audit"],"links":[]});
        measure("save", || mutation(&mut store, &ws, change).unwrap());
        if (revision + 1) % 25 == 0 {
            println!(
                "WAL {}",
                fs::metadata(library.join("plumb.sqlite3-wal"))
                    .unwrap()
                    .len()
            );
        }
    }
    store
        .db
        .execute("DELETE FROM note_search WHERE id=?1", [&note])
        .unwrap();
    drop(store);
    let mut store = measure("repair", || Store::open(library.clone()).unwrap());
    assert_eq!(store.search(&ws, "Revision").unwrap(), json!([note]));
    let data = vec![42; 16 * 1024 * 1024];
    let file = measure("import", || store.import_bytes("paper.bin", &data).unwrap());
    for _ in 0..5 {
        measure("verify", || store.attachment(&file.id).unwrap());
    }
    for _ in 0..3 {
        let backup = measure("backup", || store.backup(dir.path()).unwrap());
        measure("restore", || store.restore(&backup).unwrap());
        assert_eq!(store.search(&ws, "Revision").unwrap(), json!([note]));
    }
    // Measure a reader queued behind a real full backup with the same mutex
    // discipline as AppState, keeping artificial delays out of the samples.
    let shared = std::sync::Mutex::new(store);
    for _ in 0..3 {
        std::thread::scope(|scope| {
            let (send, receive) = std::sync::mpsc::channel();
            let store = &shared;
            let parent = dir.path();
            scope.spawn(move || {
                let guard = store.lock().unwrap();
                send.send(()).unwrap();
                guard.backup(parent).unwrap();
            });
            receive.recv().unwrap();
            let guard = measure("backup_wait", || shared.lock().unwrap());
            assert_eq!(guard.search(&ws, "Revision").unwrap(), json!([note]));
        });
    }
}
