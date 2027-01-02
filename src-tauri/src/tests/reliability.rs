use super::*;

#[test]
fn retry_after_commit_with_task_epoch_returns_original_revision() {
    let dir = tempdir().unwrap();
    let mut store = Store::open(dir.path().into()).unwrap();
    let ws = workspace(&mut store);
    let note = id();
    mutation(&mut store, &ws, json!({"kind":"createNote","id":note})).unwrap();
    let save = json!({"kind":"saveNote","id":note,"title":"edit","markdown":"- [ ] a","revision":0,"taskEpoch":0,"checklist":[{"id":id()}],"tags":[],"links":[]});
    mutation(&mut store, &ws, save.clone()).unwrap();
    assert_eq!(mutation(&mut store, &ws, save.clone()).unwrap(), 1);
    let mut stale = save;
    stale["checklist"][0]["id"] = json!(id());
    assert!(matches!(
        mutation(&mut store, &ws, stale),
        Err(Error::Conflict)
    ));
    assert_eq!(
        store.history(&ws, &note).unwrap().as_array().unwrap().len(),
        1
    );
    assert_eq!(store.snapshot(&ws).unwrap()["notes"][0]["taskEpoch"], 1);
}

#[test]
fn rejects_same_size_damage_in_a_fresh_destination() {
    let dir = tempdir().unwrap();
    let mut store = Store::open(dir.path().join("live")).unwrap();
    workspace(&mut store);
    let item = store.import_bytes("file", b"abcdef").unwrap();
    let backup = store.backup(dir.path()).unwrap();
    fs::write(backup.join("media").join(&item.filename), b"broken").unwrap();
    let mut next = Store::open(dir.path().join("next")).unwrap();
    let ws = workspace(&mut next);
    assert!(next.restore(&backup).is_err());
    assert_eq!(workspace(&mut next), ws);
}

#[test]
fn attachment_read_and_backup_detect_live_damage() {
    let dir = tempdir().unwrap();
    let mut store = Store::open(dir.path().join("live")).unwrap();
    workspace(&mut store);
    let item = store.import_bytes("file", b"abcdef").unwrap();
    let path = store.root.join("media").join(&item.filename);
    fs::write(&path, b"broken").unwrap();
    assert!(store.attachment(&item.id).is_err());
    assert!(store.backup(dir.path()).is_err());
    fs::remove_file(path).unwrap();
    assert!(store.attachment(&item.id).is_err());
}

#[test]
fn empty_or_foreign_database_is_not_a_new_library() {
    for contents in [b"".as_slice(), b"broken"] {
        let dir = tempdir().unwrap();
        let path = dir.path().join("plumb.sqlite3");
        fs::write(&path, contents).unwrap();
        assert!(Store::open(dir.path().into()).is_err());
        assert_eq!(fs::read(path).unwrap(), contents);
    }
}

#[test]
fn repairs_search_without_touching_notes() {
    let dir = tempdir().unwrap();
    let mut store = Store::open(dir.path().into()).unwrap();
    let ws = workspace(&mut store);
    let note = id();
    mutation(
        &mut store,
        &ws,
        json!({"kind":"createNote","id":note,"title":"Needle"}),
    )
    .unwrap();
    let before = store.snapshot(&ws).unwrap();
    store.db.execute("DELETE FROM note_search", []).unwrap();
    drop(store);
    let store = Store::open(dir.path().into()).unwrap();
    assert_eq!(store.search(&ws, "Needle").unwrap(), json!([note]));
    assert_eq!(store.snapshot(&ws).unwrap(), before);
}

use std::{
    path::Path,
    process::Command,
    thread,
    time::{Duration, Instant},
};

fn historical(root: &Path, version: usize) -> (String, String, String) {
    fs::create_dir_all(root.join("media")).unwrap();
    let db = Connection::open(root.join("plumb.sqlite3")).unwrap();
    db.execute_batch("PRAGMA foreign_keys=ON;").unwrap();
    let (ws, note, file, folder, cal, event, board, task) =
        (id(), id(), id(), id(), id(), id(), id(), id());
    for (index, sql) in MIGRATIONS[..version].iter().enumerate() {
        db.execute_batch(sql).unwrap();
        db.pragma_update(None, "user_version", (index + 1) as i64)
            .unwrap();
        match index+1 {
            1=>{
                db.execute_batch(&format!("
                    UPDATE settings SET language='ru',theme='dark';
                    INSERT INTO workspaces VALUES('{ws}','Fixture');
                    INSERT INTO folders VALUES('{folder}','{ws}',NULL,'Root',NULL);
                    INSERT INTO notes(id,workspace_id,folder_id,title,markdown,revision,updated_at)
                      VALUES('{note}','{ws}','{folder}','Saved','- [ ] Plan\r\n#work [file](/api/note-files/{file})',7,'2026-03-03T00:00:00.000Z');
                    INSERT INTO notes(id,workspace_id,day,markdown) VALUES('{}','{ws}','2026-01-02','Journal');
                    INSERT INTO note_versions VALUES('{note}',6,'Old','History /api/note-files/{file}','2026-01-01');
                    INSERT INTO references_index VALUES('{note}','tag','work');
                    INSERT INTO calendars VALUES('{cal}','{ws}','Calendar');
                    INSERT INTO events VALUES('{event}','{ws}','{cal}','Event','2026-01-01','2026-01-02',1,'','', '{note}','key');
                    INSERT INTO boards VALUES('{board}','{ws}','Board');
                    INSERT INTO tasks VALUES('{task}','{ws}','{board}','Task','done','2026-01-01','daily');
                    INSERT INTO attachments VALUES('{file}','file','{file}.bin','file',6);",id())).unwrap();
                fs::write(root.join("media").join(format!("{file}.bin")),b"abcdef").unwrap();
            }
            2=>db.execute_batch(&format!("INSERT INTO notes(id,workspace_id,title,area) VALUES('{}','{ws}','Template','templates');
                INSERT INTO notes(id,workspace_id,title,deleted_at) VALUES('{}','{ws}','Trash','2026-03-01');",id(),id())).unwrap(),
            5=>db.execute_batch(&format!("INSERT INTO folder_preferences VALUES('{folder}',0,'BOARD');")).unwrap(),
            7=>db.execute("UPDATE notes SET checklist=json_array(json_object('id',?1)),task_epoch=3 WHERE id=?2",[&task,&note]).map(|_|()).unwrap(),
            8 if version == 19 => db.execute_batch(&format!(r#"
                UPDATE events SET start='2026-01-03',end='2026-01-04';
                INSERT INTO meeting_series(id,calendar_id,definition)
                VALUES('{task}','{cal}','{{"rule":{{"version":1,"unit":"WEEKDAY","interval":1,"startDate":"2026-01-03"}},"title":"Event","allDay":true,"timeZone":"UTC","startTime":"00:00","endTime":"00:00","endDayOffset":1}}');
                INSERT INTO meeting_slots VALUES('{task}','2026-01-03','{event}',0);"#)).unwrap(),
            9=>db.execute_batch("UPDATE folder_preferences SET meeting_notes=1").unwrap(),
            10=>db.execute_batch(&format!("INSERT INTO workspaces VALUES('{board}','Other'); INSERT INTO calendar_links VALUES('{cal}','{board}');")).unwrap(),
            28=>db.execute("UPDATE notes SET created_at='2024-02-29T23:59:59.001Z',
                modified_at='2026-03-03T00:00:00.000Z' WHERE id=?1",[&note]).map(|_|()).unwrap(),
            _=>{}
        }
    }
    if version >= 17 {
        db.execute_batch(
            "UPDATE chat_settings SET web=1,draft='Unsent prompt';
             INSERT INTO chat_conversations VALUES
               ('12345678-0000-4000-8000-000000000001','Topic','2026-01-02','Follow-up draft');
             INSERT INTO chat_turns VALUES
               ('12345678-0000-4000-8000-000000000002','12345678-0000-4000-8000-000000000001',1,'Question');
             INSERT INTO chat_runs VALUES
               ('12345678-0000-4000-8000-000000000003','12345678-0000-4000-8000-000000000002',
                '12345678-0000-4000-8000-000000000004','OPENROUTER',0,'completed',NULL,'Answer','[]');
             INSERT INTO chat_receipts SELECT id,'answer','completed' FROM chat_runs;
             INSERT INTO memory_facts(id,category,preference,body,attributes,dependencies,fingerprint,revision)
               VALUES('12345678-0000-4000-8000-000000000005','PREFERENCE','SHORT','SHORT','{}','[]',
                      lower(hex(randomblob(32))),1);
             INSERT INTO memory_changes SELECT id,revision,body,attributes,dependencies,updated FROM memory_facts;
             INSERT INTO memory_origins SELECT id,lower(hex(randomblob(32))) FROM memory_facts;",
        )
        .unwrap();
    }
    if version >= 11 {
        db.execute(
            "UPDATE attachments SET sha256=?",
            [crate::ai::jobs::digest(b"abcdef")],
        )
        .unwrap();
        drop(db);
        fs::write(
            root.join("plumb.sha256"),
            crate::ai::jobs::digest(fs::read(root.join("plumb.sqlite3")).unwrap()),
        )
        .unwrap();
    }
    (ws, note, file)
}

fn verify(store: &Store) {
    crate::store::check_database(&store.db, true).unwrap();
    store
        .db
        .execute(
            "INSERT INTO note_search(note_search) VALUES('integrity-check')",
            [],
        )
        .unwrap();
    for (key, value) in [
        ("journal_mode", "wal"),
        ("synchronous", "2"),
        ("foreign_keys", "1"),
    ] {
        let actual: String = store
            .db
            .query_row(
                &format!("SELECT cast({key} as text) FROM pragma_{key}"),
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(actual, value);
    }
}

fn verify_historical_chat(store: &Store) {
    let rows: Vec<String> = store
        .db
        .query_row(
            "SELECT CAST(s.web AS TEXT), s.draft, c.draft, t.prompt, r.answer, r.provider, receipt.outcome, f.body
             FROM chat_settings s, chat_conversations c
             JOIN chat_turns t ON t.conversation=c.id
             JOIN chat_runs r ON r.turn=t.id
             JOIN chat_receipts receipt ON receipt.run=r.id AND receipt.step='answer',
             memory_facts f JOIN memory_changes v ON v.fact=f.id AND v.revision=f.revision
             WHERE v.body=f.body",
            [],
            |r| (0..8).map(|column| r.get::<_, String>(column)).collect(),
        )
        .unwrap();
    assert_eq!(
        rows,
        [
            "1",
            "Unsent prompt",
            "Follow-up draft",
            "Question",
            "Answer",
            "OPENROUTER",
            "completed",
            "SHORT"
        ]
    );
}

#[test]
fn transcription_migration_preserves_existing_stages_and_summary_history() {
    let dir = tempdir().unwrap();
    let root = dir.path().join("version-28");
    let (_, note, asset) = historical(&root, 28);
    let occurrence = id();
    let db = Connection::open(root.join("plumb.sqlite3")).unwrap();
    db.execute_batch("PRAGMA foreign_keys=ON").unwrap();
    let transcript = id();
    for (job, summary, superseded, status, result) in [
        (transcript.clone(), false, false, "done", "original"),
        (id(), true, true, "ready", "previous"),
        (id(), true, false, "ready", "current"),
    ] {
        db.execute(
            "INSERT INTO audio_jobs(id,asset,note,occurrence,summary,provider,connection,run,status,result,total,superseded)
             VALUES(?,?,?,?,?,'OPENROUTER','previous-connection',?,?,?,1,?)",
            rusqlite::params![job,asset,note,occurrence,summary,id(),status,result,superseded],
        ).unwrap();
        db.execute(
            "INSERT INTO audio_stages VALUES(?,0,0,?,?)",
            rusqlite::params![job, "0".repeat(64), result],
        )
        .unwrap();
    }
    drop(db);
    let read = |store: &Store| {
        let rows: Vec<(String, String, i64, String)> = store
            .db
            .prepare(
                "SELECT j.result,s.text,j.superseded,j.connection
               FROM audio_jobs j JOIN audio_stages s ON s.job=j.id ORDER BY j.rowid",
            )
            .unwrap()
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))
            .unwrap()
            .collect::<rusqlite::Result<_>>()
            .unwrap();
        assert_eq!(
            rows,
            [
                ("original", "original", 0, "previous-connection"),
                ("previous", "previous", 1, "previous-connection"),
                ("current", "current", 0, "previous-connection")
            ]
            .map(|(result, part, older, version)| (
                result.to_owned(),
                part.to_owned(),
                older,
                version.to_owned()
            ))
        );
    };
    fs::write(
        root.join("plumb.sha256"),
        crate::ai::jobs::digest(fs::read(root.join("plumb.sqlite3")).unwrap()),
    )
    .unwrap();
    let mut restored = Store::open(dir.path().join("restored")).unwrap();
    restored.restore(&root).unwrap();
    read(&restored);
    let upgraded = Store::open(root).unwrap();
    read(&upgraded);
    assert!(upgraded
        .db
        .execute(
            "UPDATE audio_jobs SET provider='TINYASR' WHERE summary=1",
            [],
        )
        .is_err());
    upgraded
        .db
        .execute(
            "UPDATE audio_jobs SET provider='TINYASR' WHERE id=?",
            [&transcript],
        )
        .unwrap();
    assert!(!upgraded
        .db
        .prepare("PRAGMA foreign_key_check")
        .unwrap()
        .exists([])
        .unwrap());
}

#[test]
fn upgrade_and_restore_every_real_schema() {
    for version in 1..=MIGRATIONS.len() {
        let dir = tempdir().unwrap();
        let root = dir.path().join("old");
        let (ws, note, file) = historical(&root, version);
        let note_dates = |store: &Store| -> (Option<String>, Option<String>, String) {
            store
                .db
                .query_row(
                    "SELECT created_at,modified_at,updated_at FROM notes WHERE id=?",
                    [&note],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                )
                .unwrap()
        };
        let expected = (
            (version >= 28).then(|| "2024-02-29T23:59:59.001Z".to_owned()),
            (version >= 28).then(|| "2026-03-03T00:00:00.000Z".to_owned()),
            "2026-03-03T00:00:00.000Z".to_owned(),
        );
        let mut next = Store::open(dir.path().join("next")).unwrap();
        if version >= 2 {
            next.restore(&root)
                .unwrap_or_else(|error| panic!("Restore of schema {version} failed: {error:?}"));
        } else {
            assert!(next.restore(&root).is_err());
        }
        let mut upgraded = Store::open(root.clone()).unwrap();
        let current: i64 = upgraded
            .db
            .pragma_query_value(None, "user_version", |row| row.get(0))
            .unwrap();
        assert_eq!(current, MIGRATIONS.len() as i64);
        assert_eq!(note_dates(&upgraded), expected);
        if version >= 17 {
            verify_historical_chat(&upgraded);
        }
        let before = upgraded.snapshot(&ws).unwrap();
        let settings = upgraded.bootstrap("en").unwrap();
        assert_eq!(settings["settings"]["theme"], "dark");
        assert_eq!(before["events"][0]["noteId"], note);
        assert_eq!(upgraded.search(&ws, "Plan").unwrap(), json!([note]));
        assert_eq!(
            upgraded
                .db
                .query_row("SELECT next_generated FROM tasks", [], |r| r
                    .get::<_, i64>(0))
                .unwrap(),
            1
        );
        verify(&upgraded);
        let backup = upgraded.backup(dir.path()).unwrap();
        drop(upgraded);
        let reopened = Store::open(root).unwrap();
        assert_eq!(reopened.snapshot(&ws).unwrap(), before);
        if version >= 17 {
            verify_historical_chat(&reopened);
        }
        drop(reopened);
        for pass in 0..3 {
            if pass != 0 {
                next.restore(&backup).unwrap();
            } else if version == 1 {
                continue;
            }
            assert_eq!(next.snapshot(&ws).unwrap(), before, "schema {version}");
            assert_eq!(note_dates(&next), expected, "schema {version}");
            assert_eq!(next.bootstrap("en").unwrap(), settings);
            if version >= 17 {
                verify_historical_chat(&next);
            }
            assert_eq!(
                next.history_snapshot(&ws, &note, 6).unwrap()["markdown"],
                format!("History /api/note-files/{file}")
            );
            assert_eq!(
                next.db
                    .query_row("SELECT repeat_anchor FROM tasks", [], |r| r
                        .get::<_, String>(0))
                    .unwrap(),
                "2026-01-01"
            );
            assert_eq!(
                next.db
                    .query_row("SELECT sha256 FROM attachments", [], |r| r
                        .get::<_, String>(0))
                    .unwrap(),
                "bef57ec7f53a6d40beb640a780a639c83bc29ac8a9816f1fc6c5c6dcd93c4721"
            );
            assert_eq!(
                fs::read(
                    next.root
                        .join("media")
                        .join(next.attachment(&file).unwrap().filename)
                )
                .unwrap(),
                b"abcdef"
            );
            verify(&next);
        }
    }
}

// These barriers exist only in the unit-test binary. The parent must kill
// the process while real file handles and SQLite transactions are still open.
pub(crate) fn checkpoint(stage: &str) {
    if std::env::var("PLUMB_TEST_STOP").as_deref() == Ok(stage) {
        fs::write("reached", stage).unwrap();
        thread::sleep(Duration::from_secs(60));
        panic!("parent failed to stop test worker");
    }
}

#[test]
fn crash_worker() {
    let Ok(stage) = std::env::var("PLUMB_TEST_STOP") else {
        return;
    };
    let root = std::env::current_dir().unwrap();
    assert!(root.join("synthetic").is_file());
    let mut store = Store::open(root.join("live")).unwrap();
    let ws = workspace(&mut store);
    match stage.as_str() {
        "save-before" | "save-after" => {
            let note = store.search(&ws, "Plan").unwrap()[0].clone();
            mutation(&mut store,&ws,json!({"kind":"saveNote","revision":7,"id":note,"title":"New","markdown":"Committed #saved","tags":["saved"],"links":[],"checklist":[],"taskEpoch":3})).unwrap();
        }
        "notes-before" | "notes-after" => {
            let path = root.join("sample.bin");
            fs::write(&path, b"portable attachment").unwrap();
            let mut pending =
                crate::store::transfer::Stage::prepare(&store.root, vec![path]).unwrap();
            let asset = pending.preview()["entries"][0]["asset"]["id"]
                .as_str()
                .unwrap()
                .to_string();
            let payload = json!({"operation":pending.operation,"spaces":{},"assets":[asset],"notes":[{
             "workspace":ws,"id":id(),"title":"Portable","area":"notes","folder":["Imported"],"markdown":format!("[sample](/api/note-files/{asset} \"kakdela-file-v1\")"),"wikiBindings":[],"tags":[],"links":[]}]});
            fs::write(root.join("request.json"), payload.to_string()).unwrap();
            store.commit_transfer(Some(&pending), payload).unwrap();
        }
        "import-staged" | "import-renamed" => {
            store.import_bytes("file", b"new file").unwrap();
        }
        "audio-import-linked" => {
            let source = root.join("silence.wav");
            fs::write(&source, silence_wav()).unwrap();
            let audio = Store::prepare_audio(&source, &store.root, || true).unwrap();
            store.publish_audio(audio, || true).unwrap();
        }
        "backup" => {
            store.backup(&root).unwrap();
        }
        "restore-rows" | "restore-before" | "restore-after" => {
            store.restore(&root.join("backup")).unwrap()
        }
        _ => panic!("missing barrier"),
    }
    panic!("worker missed checkpoint");
}

#[test]
fn kill_and_reopen_real_wal_and_files() {
    for stage in [
        "save-before",
        "save-after",
        "migration",
        "note-dates-migration",
        "initial",
        "notes-before",
        "notes-after",
        "import-staged",
        "import-renamed",
        "audio-import-linked",
        "backup",
        "restore-rows",
        "restore-before",
        "restore-after",
    ] {
        let dir = tempdir().unwrap();
        let root = dir.path();
        let live = root.join("live");
        let (ws, note, file) = if stage == "initial" {
            (id(), id(), id())
        } else {
            historical(
                &live,
                if stage == "note-dates-migration" {
                    27
                } else {
                    10
                },
            )
        };
        let (new_ws, _, new_file) = historical(&root.join("backup"), 9);
        if !matches!(stage, "migration" | "note-dates-migration" | "initial") {
            drop(Store::open(live.clone()).unwrap());
        }
        fs::write(root.join("synthetic"), stage).unwrap();
        let mut child = Command::new(std::env::current_exe().unwrap())
            .args(["--exact", "tests::reliability::crash_worker", "--nocapture"])
            .current_dir(root)
            .env(
                "PLUMB_TEST_STOP",
                if matches!(stage, "initial" | "note-dates-migration") {
                    "migration"
                } else {
                    stage
                },
            )
            .spawn()
            .unwrap();
        let now = Instant::now();
        while !root.join("reached").exists() {
            assert!(
                child.try_wait().unwrap().is_none(),
                "worker exited before {stage}"
            );
            if now.elapsed() > Duration::from_secs(20) {
                let _ = child.kill();
                let _ = child.wait();
                panic!("timeout {stage}");
            }
            thread::sleep(Duration::from_millis(10));
        }
        child.kill().unwrap();
        assert!(!child.wait().unwrap().success());
        if stage == "initial" {
            assert!(!live.join("plumb.sqlite3").exists());
            let mut store = Store::open(live).unwrap();
            workspace(&mut store);
            verify(&store);
            continue;
        }
        if stage == "migration" {
            let db = Connection::open(live.join("plumb.sqlite3")).unwrap();
            assert_eq!(
                db.pragma_query_value(None, "user_version", |r| r.get::<_, i64>(0))
                    .unwrap(),
                10
            );
            assert!(db.prepare("SELECT sha256 FROM attachments").is_err());
        }
        if stage == "note-dates-migration" {
            let db = Connection::open(live.join("plumb.sqlite3")).unwrap();
            let version: i64 = db
                .pragma_query_value(None, "user_version", |r| r.get(0))
                .unwrap();
            assert_eq!(version, 27);
            assert!(db.prepare("SELECT created_at FROM notes").is_err());
            assert!(db.prepare("SELECT modified_at FROM notes").is_err());
        }
        let mut store = Store::open(live).unwrap();
        verify(&store);
        let replaced = stage == "restore-after";
        assert_eq!(
            workspace(&mut store),
            if replaced { &new_ws } else { &ws }.to_string()
        );
        assert_eq!(store.attachment(&file).is_ok(), !replaced);
        assert_eq!(store.attachment(&new_file).is_ok(), replaced);
        if stage == "audio-import-linked" {
            assert_eq!(store.root.join("media").read_dir().unwrap().count(), 1);
            assert!(!store.root.read_dir().unwrap().any(|entry| {
                entry
                    .unwrap()
                    .file_name()
                    .to_string_lossy()
                    .starts_with(".note-import-")
            }));
        }
        if stage.starts_with("notes-") {
            let committed = stage == "notes-after";
            let payload: Value =
                serde_json::from_slice(&fs::read(root.join("request.json")).unwrap()).unwrap();
            let op = payload["operation"].as_str().unwrap();
            let asset = payload["assets"][0].as_str().unwrap();
            assert_eq!(store.import_result(op).unwrap(), committed.then_some(1));
            assert_eq!(store.attachment(asset).is_ok(), committed);
            assert_eq!(store.commit_transfer(None, payload).is_ok(), committed);
            assert_eq!(
                store
                    .search(&ws, "Portable")
                    .unwrap()
                    .as_array()
                    .unwrap()
                    .len(),
                usize::from(committed)
            );
            assert_eq!(
                store.root.join("media").read_dir().unwrap().count(),
                1 + usize::from(committed)
            );
        }
        assert_eq!(
            store
                .db
                .query_row("SELECT count(*) FROM attachments", [], |r| r
                    .get::<_, i64>(0))
                .unwrap(),
            if stage == "notes-after" { 2 } else { 1 }
        );
        if !replaced {
            let committed = stage == "save-after";
            let body = if committed { "Committed" } else { "Plan" };
            assert_eq!(store.search(&ws, body).unwrap(), json!([note]));
            assert_eq!(
                store.history(&ws, &note).unwrap().as_array().unwrap().len(),
                if committed { 2 } else { 1 }
            );
            assert_eq!(
                store.snapshot(&ws).unwrap()["references"][0]["value"],
                if committed { "saved" } else { "work" }
            );
        }
        if stage == "backup" {
            let paths: Vec<_> = fs::read_dir(root)
                .unwrap()
                .map(|e| e.unwrap().path())
                .filter(|p| p.file_name().unwrap().to_string_lossy().contains("Plumb-"))
                .collect();
            assert_eq!(paths.len(), 1);
            assert!(store.restore(&paths[0]).is_err());
        }
        if stage.starts_with("restore") {
            store.restore(&root.join("backup")).unwrap();
            assert_eq!(workspace(&mut store), new_ws);
        }
    }
}

#[test]
fn full_locked_read_only_and_failed_compound_write_preserve_original() {
    let dir = tempdir().unwrap();
    let (ws, note, _) = historical(dir.path(), 10);
    let mut store = Store::open(dir.path().into()).unwrap();
    let original = store.snapshot(&ws).unwrap();
    let save = json!({"kind":"saveNote","revision":7,"id":note,"title":"Edit","markdown":"new","tags":["edited"],"links":[],"checklist":[],"taskEpoch":3});
    let lock = Connection::open(dir.path().join("plumb.sqlite3")).unwrap();
    lock.execute_batch("BEGIN IMMEDIATE").unwrap();
    store.db.busy_timeout(Duration::from_millis(25)).unwrap();
    assert!(mutation(&mut store, &ws, save.clone()).is_err());
    lock.execute_batch("ROLLBACK").unwrap();
    store.db.execute_batch("PRAGMA query_only=ON").unwrap();
    assert!(mutation(&mut store, &ws, save.clone()).is_err());
    assert!(store.import_bytes("blocked", b"blocked").is_err());
    store.db.execute_batch("PRAGMA query_only=OFF").unwrap();
    let count: i64 = store
        .db
        .pragma_query_value(None, "page_count", |r| r.get(0))
        .unwrap();
    store
        .db
        .pragma_update(None, "max_page_count", count)
        .unwrap();
    let mut big = save.clone();
    big["markdown"] = json!("large ".repeat(120000));
    assert!(matches!(
        mutation(&mut store, &ws, big),
        Err(Error::Database)
    ));
    store
        .db
        .pragma_update(None, "max_page_count", count + 10000)
        .unwrap();
    store.db.execute_batch("CREATE TEMP TRIGGER fail_projection BEFORE INSERT ON references_index BEGIN SELECT RAISE(ABORT,'projection'); END;").unwrap();
    assert!(mutation(&mut store, &ws, save.clone()).is_err());
    assert_eq!(store.snapshot(&ws).unwrap(), original);
    assert_eq!(
        store.history(&ws, &note).unwrap().as_array().unwrap().len(),
        1
    );
    verify(&store);
    store
        .db
        .execute_batch("DROP TRIGGER fail_projection")
        .unwrap();
    assert_eq!(mutation(&mut store, &ws, save).unwrap(), 8);
    verify(&store);
}

#[test]
fn old_invalid_and_incomplete_snapshots_rollback_and_retry() {
    let dir = tempdir().unwrap();
    let root = dir.path().join("live");
    let (ws, _, file) = historical(&root, 10);
    let mut store = Store::open(root).unwrap();
    let before = store.snapshot(&ws).unwrap();
    for sql in [
        "PRAGMA user_version=999",
        "DELETE FROM settings",
        "DROP TABLE tasks",
        "ALTER TABLE notes RENAME COLUMN title TO wrong",
        "UPDATE notes SET task_epoch=-1",
        "UPDATE attachments SET filename='../outside.bin'",
        "PRAGMA foreign_keys=OFF; DELETE FROM calendars",
    ] {
        let path = dir.path().join(id());
        historical(&path, 10);
        let db = Connection::open(path.join("plumb.sqlite3")).unwrap();
        db.execute_batch(sql).unwrap();
        drop(db);
        assert!(store.restore(&path).is_err(), "{sql}");
        assert_eq!(store.snapshot(&ws).unwrap(), before);
        assert!(store.attachment(&file).is_ok());
        verify(&store);
    }
    let backup = store.backup(dir.path()).unwrap();
    fs::remove_file(backup.join("plumb.sha256")).unwrap();
    assert!(store.restore(&backup).is_err());
    let path = dir.path().join("valid");
    let (new_ws, _, _) = historical(&path, 9);
    store.db.execute_batch("CREATE TEMP TRIGGER refuse_restore BEFORE INSERT ON main.events BEGIN SELECT RAISE(ABORT,'event'); END").unwrap();
    assert!(store.restore(&path).is_err());
    assert_eq!(store.snapshot(&ws).unwrap(), before);
    store
        .db
        .execute_batch("DROP TRIGGER refuse_restore")
        .unwrap();
    store.restore(&path).unwrap();
    assert_eq!(workspace(&mut store), new_ws);
    verify(&store);
}

#[test]
fn safe_repair_does_not_replace_damaged_file_in_place() {
    let dir = tempdir().unwrap();
    let mut store = Store::open(dir.path().join("live")).unwrap();
    workspace(&mut store);
    let item = store.import_bytes("x", b"original").unwrap();
    let other = store.import_bytes("x", b"original").unwrap();
    assert_ne!(item.id, other.id);
    let backup = store.backup(dir.path()).unwrap();
    let media = store.root.join("media");
    fs::write(media.join(&item.filename), b"modified").unwrap();
    fs::remove_file(media.join(&other.filename)).unwrap();
    for _ in 0..2 {
        store.restore(&backup).unwrap();
        assert_eq!(
            fs::read(media.join(store.attachment(&item.id).unwrap().filename)).unwrap(),
            b"original"
        );
        assert_eq!(fs::read(media.join(&item.filename)).unwrap(), b"modified");
        assert!(store.attachment(&other.id).is_ok());
        assert_eq!(fs::read_dir(&media).unwrap().count(), 3);
    }
}

#[test]
fn recovery_and_reindex_are_scoped_idempotent_and_atomic() {
    let dir = tempdir().unwrap();
    let mut store = Store::open(dir.path().into()).unwrap();
    let ws = workspace(&mut store);
    let note = id();
    let mut copy = json!({"kind":"recoverDraft","id":note,"title":"Draft","markdown":"text #draft","tags":[""],"links":[]});
    assert!(mutation(&mut store, &ws, copy.clone()).is_err());
    assert_eq!(store.snapshot(&ws).unwrap()["notes"], json!([]));
    copy["tags"] = json!(["draft"]);
    for _ in 0..2 {
        assert_eq!(mutation(&mut store, &ws, copy.clone()).unwrap(), note);
    }
    let before = store.snapshot(&ws).unwrap();
    assert_eq!(before["notes"].as_array().unwrap().len(), 1);
    store
        .db
        .execute("DELETE FROM references_index", [])
        .unwrap();
    for rev in [1, 0] {
        let result = mutation(
            &mut store,
            &ws,
            json!({"kind":"repairReferences","id":note,"revision":rev,"tags":["draft"],"links":[]}),
        );
        assert_eq!(result.is_ok(), rev == 0);
    }
    assert_eq!(store.snapshot(&ws).unwrap(), before);
}

#[test]
fn refuses_missing_future_or_unavailable_library() {
    let dir = tempdir().unwrap();
    historical(dir.path(), 10);
    let path = dir.path().join("plumb.sqlite3");
    Connection::open(&path)
        .unwrap()
        .pragma_update(None, "user_version", 999)
        .unwrap();
    let before = fs::read(&path).unwrap();
    assert!(Store::open(dir.path().into()).is_err());
    assert_eq!(fs::read(&path).unwrap(), before);
    assert!(Store::open(path.join("wrong")).is_err());
    fs::remove_file(&path).unwrap();
    assert!(Store::open(dir.path().into()).is_err());
    assert!(!path.exists());
}

#[test]
fn failed_second_file_rolls_back_the_whole_drop() {
    let dir = tempdir().unwrap();
    let state = crate::AppState {
        audio: Default::default(),
        store: std::sync::Mutex::new(Store::open(dir.path().join("live")).unwrap()).into(),
        close_guard: false.into(),
        calendar_routes: Default::default(),
        dropped_files: Default::default(),
    };
    let one = dir.path().join("one");
    let two = dir.path().join("two");
    fs::write(&one, b"one").unwrap();
    let drop = state
        .issue_drop("main", vec![one.clone(), two.clone()], 0., 0.)
        .unwrap();
    assert!(state.import_file_drop(&drop.ticket, false).is_err());
    let count = || {
        state
            .store()
            .unwrap()
            .db
            .query_row("SELECT count(*) FROM attachments", [], |r| {
                r.get::<_, i64>(0)
            })
            .unwrap()
    };
    assert_eq!(count(), 0);
    fs::write(&two, b"two").unwrap();
    let drop = state.issue_drop("main", vec![one, two], 0., 0.).unwrap();
    assert_eq!(
        state.import_file_drop(&drop.ticket, false).unwrap().len(),
        2
    );
    assert_eq!(count(), 2);
}

#[test]
fn export_io_and_rename_errors_leave_the_original_alone() {
    struct Fault;
    impl std::io::Read for Fault {
        fn read(&mut self, _: &mut [u8]) -> std::io::Result<usize> {
            Err(std::io::ErrorKind::StorageFull.into())
        }
    }
    use std::io::Read;
    let dir = tempdir().unwrap();
    let store = Store::open(dir.path().join("live")).unwrap();
    let original = dir.path().join("existing");
    fs::write(&original, b"original").unwrap();
    assert!(store
        .write_export(&original, b"partial".as_slice().chain(Fault))
        .is_err());
    assert_eq!(fs::read(&original).unwrap(), b"original");
    let folder = dir.path().join("folder");
    fs::create_dir(&folder).unwrap();
    assert!(store.write_export(&folder, b"rename".as_slice()).is_err());
    assert!(folder.is_dir());
    assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 3);
}

#[cfg(any(windows, unix))]
#[test]
fn a_link_cannot_redirect_the_managed_directory() {
    let dir = tempdir().unwrap();
    let root = dir.path().join("live");
    let outside = dir.path().join("outside");
    fs::create_dir(&root).unwrap();
    fs::create_dir(&outside).unwrap();
    let link = root.join("media");
    #[cfg(unix)]
    std::os::unix::fs::symlink(&outside, &link).unwrap();
    #[cfg(windows)]
    {
        // Junctions work without Developer Mode or administrator rights.
        let result=Command::new("powershell.exe").args(["-NoProfile","-NonInteractive","-Command",
            "New-Item -ItemType Junction -Path $env:PLUMB_LINK -Target $env:PLUMB_TARGET -ErrorAction Stop | Out-Null"])
            .env("PLUMB_LINK",&link).env("PLUMB_TARGET",&outside).status().unwrap();
        assert!(result.success());
    }
    assert!(Store::open(root).is_err());
    assert_eq!(fs::read_dir(outside).unwrap().count(), 0);
}

#[test]
fn preserves_attachment_in_history_across_move_trash_restore_and_purge() {
    let dir = tempdir().unwrap();
    let mut store = Store::open(dir.path().join("live")).unwrap();
    let ws = workspace(&mut store);
    let (other, note) = (id(), id());
    let file = store.import_bytes("file", b"old").unwrap();
    let markdown = format!("[file](/api/note-files/{})", file.id);
    for change in [
        json!({"kind":"workspace","id":other,"name":"Other"}),
        json!({"kind":"createNote","id":note}),
        json!({"kind":"saveNote","revision":0,"id":note,"title":"file","markdown":markdown,"tags":[],"links":[]}),
        json!({"kind":"saveNote","revision":1,"id":note,"title":"file","markdown":"Later","tags":[],"links":[]}),
        json!({"kind":"moveNote","id":note,"destination":other}),
    ] {
        mutation(&mut store, &ws, change).unwrap();
    }
    mutation(&mut store, &other, json!({"kind":"trashNote","id":note})).unwrap();
    let backup = store.backup(dir.path()).unwrap();
    let mut target = Store::open(dir.path().join("next")).unwrap();
    target.restore(&backup).unwrap();
    mutation(&mut target, &other, json!({"kind":"restoreNote","id":note})).unwrap();
    assert_eq!(
        target.history_snapshot(&other, &note, 1).unwrap()["markdown"],
        markdown
    );
    for kind in ["trashNote", "deleteNote"] {
        mutation(&mut target, &other, json!({"kind":kind,"id":note})).unwrap();
        assert_eq!(target.attachment(&file.id).unwrap().size, 3);
    }
    verify(&target);
}

#[test]
fn rejects_broken_sqlite_sidecars_and_truncated_media() {
    let dir = tempdir().unwrap();
    let mut live = Store::open(dir.path().join("live")).unwrap();
    let ws = workspace(&mut live);
    let mut source = Store::open(dir.path().join("source")).unwrap();
    workspace(&mut source);
    let item = source.import_bytes("file", b"abcdef").unwrap();
    let backup = source.backup(dir.path()).unwrap();
    let db = backup.join("plumb.sqlite3");
    let bytes = fs::read(&db).unwrap();
    for invalid in [b"not a database".as_slice(), &bytes[..bytes.len() / 2]] {
        fs::write(&db, invalid).unwrap();
        assert!(live.restore(&backup).is_err());
        assert_eq!(workspace(&mut live), ws);
    }
    fs::write(&db, bytes).unwrap();
    let sidecar = backup.join("plumb.sqlite3-wal");
    fs::write(&sidecar, b"foreign").unwrap();
    assert!(live.restore(&backup).is_err());
    fs::remove_file(sidecar).unwrap();
    fs::write(backup.join("media").join(item.filename), b"abc").unwrap();
    assert!(live.restore(&backup).is_err());
    assert_eq!(workspace(&mut live), ws);
    verify(&live);
}

#[test]
fn rejects_unreadable_legacy_entities_before_replacing_live_data() {
    let dir = tempdir().unwrap();
    let mut accepted = Vec::new();
    for sql in [
        "INSERT INTO workspaces VALUES('not-a-uuid','Unreadable')",
        "INSERT INTO workspaces VALUES('00000000-0000-0000-0000-000000000001','Invalid variant')",
        "UPDATE notes SET day='2026-02-31' WHERE day IS NOT NULL",
        "UPDATE events SET end=start WHERE all_day=1",
        "UPDATE notes SET markdown=CAST(x'FEFF' AS TEXT) WHERE day IS NOT NULL",
    ] {
        let live = dir.path().join(id());
        let (ws, note, file) = historical(&live, 10);
        let mut store = Store::open(live).unwrap();
        let before = store.snapshot(&ws).unwrap();
        let history = store.history(&ws, &note).unwrap();
        let path = dir.path().join(id());
        historical(&path, 10);
        let db = Connection::open(path.join("plumb.sqlite3")).unwrap();
        db.execute_batch(sql).unwrap();
        crate::store::check_database(&db, true).unwrap();
        drop(db);
        if store.restore(&path).is_ok() {
            accepted.push(sql);
            continue;
        }
        assert_eq!(store.snapshot(&ws).unwrap(), before);
        assert_eq!(store.history(&ws, &note).unwrap(), history);
        assert!(store.attachment(&file).is_ok());
        verify(&store);
    }
    assert!(accepted.is_empty(), "accepted {accepted:?}");
}

#[test]
fn invalid_workspace_ids_do_not_reach_the_renderer() {
    let dir = tempdir().unwrap();
    let root = dir.path().join("live");
    let mut store = Store::open(root.clone()).unwrap();
    let ws = workspace(&mut store);
    let bad = "00000000-0000-0000-0000-000000000001";
    assert!(mutation(
        &mut store,
        &ws,
        json!({"kind":"workspace","id":bad,"name":"Bad"})
    )
    .is_err());
    store
        .db
        .execute("INSERT INTO workspaces VALUES(?1,'Damaged')", [bad])
        .unwrap();
    assert!(store.backup(dir.path()).is_err());
    drop(store);
    assert!(Store::open(root).is_err());
}

#[test]
fn restores_every_user_table_and_attachment_without_merging() {
    use sha2::{Digest, Sha256};
    let dir = tempdir().unwrap();
    let source = dir.path().join("source");
    let (ws, note, file) = historical(&source, 10);
    let mut store = Store::open(source).unwrap();
    super::calendar_import::fixture(&mut store, &ws);
    super::subscriptions::fixture(&mut store, &ws, None, "initial");
    store
        .db
        .execute(
            "INSERT INTO note_imports VALUES(?1,'test receipt',2)",
            [id()],
        )
        .unwrap();
    let preferred = id();
    mutation(
        &mut store,
        &ws,
        json!({"kind":"workspace","id":preferred,"name":"Preferred"}),
    )
    .unwrap();
    mutation(
        &mut store,
        &ws,
        json!({"kind":"defaultWorkspace","id":preferred}),
    )
    .unwrap();
    let column = id();
    store
        .db
        .execute(
            "INSERT INTO kanban_columns SELECT ?1,id,'First',0 FROM folders",
            [&column],
        )
        .unwrap();
    store
        .db
        .execute(
            "INSERT INTO card_positions SELECT id,folder_id,?1,1.25 FROM notes WHERE id=?2",
            [&column, &note],
        )
        .unwrap();
    store
        .db
        .execute("INSERT INTO moved_wiki_links VALUES(NULL,?1)", [id()])
        .unwrap();
    let calendar = store.snapshot(&ws).unwrap()["calendars"][0]["id"].clone();
    let series = id();
    let event = json!({"id":id(),"calendarId":calendar,"title":"Planning","start":"2026-03-28T08:00:00Z","end":"2026-03-28T08:30:00Z","allDay":false,"timeZone":"Europe/Berlin","location":"","description":""});
    let definition = json!({"rule":{"version":1,"unit":"DAY","interval":1,"startDate":"2026-03-28"},"title":"Planning","allDay":false,"timeZone":"Europe/Berlin","startTime":"09:00","endTime":"09:30","endDayOffset":0});
    mutation(
        &mut store,
        &ws,
        json!({"kind":"createSeries","seriesId":series,"definition":definition,"event":event}),
    )
    .unwrap();
    mutation(&mut store, &ws, json!({"kind":"linkMeetingNote","noteId":id(),"id":event["id"],"title":"Audio","audio":true})).unwrap();
    let other = store
        .import_bytes("second.wav", b"RIFF1234WAVEdata")
        .unwrap();
    let job = id();
    store.db.execute("INSERT INTO audio_jobs(id,asset,note,occurrence,summary,provider,connection,run,status,result,total) VALUES(?,?,?,?,0,'OPENAI','',?,'done','test',1)",rusqlite::params![job,other.id,note,id(),id()]).unwrap();
    store
        .db
        .execute(
            "INSERT INTO audio_stages VALUES(?,0,0,?,'test')",
            [&job, &"0".repeat(64)],
        )
        .unwrap();
    let conversation = id();
    let turn = id();
    let run = id();
    let answer = id();
    store
        .db
        .execute(
            "INSERT INTO chat_conversations VALUES(?,'Topic','2026-01-01','Draft')",
            [&conversation],
        )
        .unwrap();
    store
        .db
        .execute(
            "INSERT INTO chat_turns VALUES(?,?,1,'Question')",
            [&turn, &conversation],
        )
        .unwrap();
    store
        .db
        .execute(
            "INSERT INTO chat_runs VALUES(?,?,?,'OPENAI',0,'completed',NULL,'Answer','[]')",
            [&run, &turn, &answer],
        )
        .unwrap();
    store
        .db
        .execute(
            "INSERT INTO chat_receipts VALUES(?,'answer','completed')",
            [&run],
        )
        .unwrap();
    store
        .db
        .execute(
            "INSERT INTO chat_saves VALUES(?,?,?)",
            [&note, &answer, &"0".repeat(64)],
        )
        .unwrap();
    store
        .db
        .execute("INSERT INTO chat_policy VALUES(?,'ASK',1)", [&conversation])
        .unwrap();
    store
        .db
        .execute("INSERT INTO chat_authority VALUES(?,'ASK',1)", [&run])
        .unwrap();
    store.db.execute("INSERT INTO chat_actions(id,run,revision,plan,status,expires) VALUES(?,?,?,'{}','REJECTED',0)",[&id(),&run,&"0".repeat(64)]).unwrap();
    store
        .db
        .execute("INSERT INTO chat_scope VALUES(?,?,1)", [&conversation, &ws])
        .unwrap();
    store.db.execute("INSERT INTO chat_context(run,revision,spaces,today,zone) VALUES(?,1,json_array(?),'2026-03-01','UTC')",[&run,&ws]).unwrap();
    let chat_file = id();
    let data = r#"{"schemaVersion":1,"sections":[{"text":"sample"}]}"#;
    let sha = crate::ai::jobs::digest("sample");
    let extracted = crate::ai::jobs::digest(data);
    let version = format!("{sha}:1:{extracted}");
    store.db.execute("INSERT INTO chat_files(id,owner,turn,name,format,media,size,sha,status,ticket) VALUES(?1,?2,?3,'sample.txt','TXT',0,6,?4,'READY',?1)",rusqlite::params![chat_file,conversation,turn,sha]).unwrap();
    store
        .db
        .execute(
            "INSERT INTO chat_originals VALUES(?,CAST('sample' AS BLOB))",
            [&chat_file],
        )
        .unwrap();
    store
        .db
        .execute(
            "INSERT INTO chat_extracts VALUES(?,?,?)",
            [&chat_file, &data.to_owned(), &extracted],
        )
        .unwrap();
    let files = json!([{"id":chat_file,"version":version}]);
    store
        .db
        .execute(
            "INSERT INTO chat_snapshots VALUES(?,?)",
            [&turn, &json!([{"id":chat_file,"version":version,"name":"sample.txt","format":"TXT","byteSize":6,
             "media":false,"status":"READY","errorCode":null,"generated":false,"canDownload":false}]).to_string()],
        )
        .unwrap();
    store
        .db
        .execute(
            "INSERT INTO chat_proofs VALUES(?,?)",
            [
                &run,
                &json!({"reads":[],"files":files,"history":[],"media":[]}).to_string(),
            ],
        )
        .unwrap();
    store
        .db
        .execute(
            "INSERT INTO chat_followups VALUES(?,?,'more')",
            [&id(), &run],
        )
        .unwrap();
    store
        .db
        .execute(
            "INSERT INTO chat_stages VALUES(?,?,'step','completed','sample',?)",
            [&run, &chat_file, &sha],
        )
        .unwrap();
    store.db.execute_batch("
    INSERT INTO memory_facts(id,category,preference,body,attributes,dependencies,fingerprint,revision)
    VALUES('12345678-0000-4000-8000-000000000001','PREFERENCE','SHORT','SHORT','{}','[]',lower(hex(randomblob(32))),1);
    INSERT INTO memory_origins SELECT id,lower(hex(randomblob(32))) FROM memory_facts;
    INSERT INTO memory_changes SELECT id,revision,body,attributes,dependencies,updated FROM memory_facts;
    INSERT INTO memory_operations(id,action,fingerprint,status) VALUES('fixture','clear',lower(hex(randomblob(32))),'SUCCEEDED');
    INSERT INTO memory_suppression VALUES(lower(hex(randomblob(32))));
    INSERT INTO chat_followup_files SELECT u.id,f.id,f.sha||':1:'||e.sha FROM chat_followups u JOIN chat_runs r ON r.id=u.run JOIN chat_files f ON f.turn=r.turn JOIN chat_extracts e ON e.file=f.id;
    INSERT INTO chat_web_blocked SELECT id FROM chat_runs;
    INSERT INTO chat_web_dismissal VALUES(1);
    INSERT INTO memory_runs(run,library,generation,writable) SELECT r.id,s.library,s.generation,1 FROM chat_runs r,memory_state s;
    ").unwrap();
    // The unsent attachment and its direct transcript must survive together.
    let speech_file = id();
    let segment = crate::ai::jobs::digest("synthetic PCM");
    let manifest = json!({"schemaVersion":1,"hasAudio":true,"hashes":[segment]}).to_string();
    let manifest_sha = crate::ai::jobs::digest(&manifest);
    store
        .db
        .execute(
            "INSERT INTO chat_files(id,name,format,media,size,sha,status,ticket)
         VALUES(?1,'speech.wav','WAV',1,6,?2,'READY',?1)",
            [&speech_file, &sha],
        )
        .unwrap();
    store
        .db
        .execute(
            "INSERT INTO chat_originals VALUES(?,CAST('sample' AS BLOB))",
            [&speech_file],
        )
        .unwrap();
    store
        .db
        .execute(
            "INSERT INTO chat_extracts VALUES(?,?,?)",
            [&speech_file, &manifest, &manifest_sha],
        )
        .unwrap();
    store
        .db
        .execute(
            "INSERT INTO chat_speech_jobs(file,version,provider,connection,run,status,total,result)
         VALUES(?,?,'TINYASR','en-ru-uk-v10:auto',?,'done',1,'words')",
            [&speech_file, &format!("{sha}:1:{manifest_sha}"), &id()],
        )
        .unwrap();
    store
        .db
        .execute(
            "INSERT INTO chat_speech_parts VALUES(?,0,?,'words')",
            [&speech_file, &segment],
        )
        .unwrap();
    let backup = store.backup(dir.path()).unwrap();
    let mut live = Store::open(dir.path().join("live")).unwrap();
    let old_ws = workspace(&mut live);
    let unrelated = live.import_bytes("unrelated", b"left behind").unwrap();
    let old_snapshot = live.snapshot(&old_ws).unwrap();
    // The second file fails only after the first has been copied.
    let mut paths = fs::read_dir(backup.join("media"))
        .unwrap()
        .map(|p| p.unwrap().path())
        .collect::<Vec<_>>();
    paths.sort();
    assert_eq!(paths.len(), 2);
    let last = fs::read(&paths[1]).unwrap();
    fs::write(&paths[1], vec![0; last.len()]).unwrap();
    assert!(live.restore(&backup).is_err());
    assert_eq!(live.snapshot(&old_ws).unwrap(), old_snapshot);
    assert!(live.attachment(&unrelated.id).is_ok());
    assert!(live.attachment(&file).is_err());
    assert!(live.attachment(&other.id).is_err());
    verify(&live);
    fs::write(&paths[1], last).unwrap();
    for _ in 0..2 {
        live.restore(&backup).unwrap();
        assert_eq!(workspace(&mut live), ws);
        assert!(live.attachment(&unrelated.id).is_err());
        live.db
            .execute(
                "ATTACH DATABASE ?1 AS expected",
                [backup.join("plumb.sqlite3").to_str().unwrap()],
            )
            .unwrap();
        let tables=live.db.prepare("SELECT name FROM pragma_table_list WHERE schema='expected' AND type='table' AND strict=1").unwrap()
            .query_map([],|row|row.get::<_,String>(0)).unwrap().collect::<rusqlite::Result<Vec<_>>>().unwrap();
        assert_eq!(tables.len(), 72);
        for table in tables {
            if table == "calendar_epoch" {
                assert!(live.db.prepare("SELECT 1 FROM main.calendar_epoch a CROSS JOIN expected.calendar_epoch b WHERE a.value<>b.value").unwrap().exists([]).unwrap());
                continue;
            }
            if matches!(
                table.as_str(),
                "dav_accounts"
                    | "dav_chat_policy"
                    | "chat_dav_scope"
                    | "dav_writes"
                    | "dav_denials"
                    | "dav_candidates"
                    | "dav_credentials"
                    | "dav_windows"
                    | "dav_calendars"
                    | "dav_resources"
                    | "legacy_links"
            ) {
                assert!(!live
                    .db
                    .prepare(&format!(
                        "SELECT 1 FROM expected.{table} UNION ALL SELECT 1 FROM main.{table}"
                    ))
                    .unwrap()
                    .exists([])
                    .unwrap());
                continue;
            }
            if table == "ics_credentials" {
                assert!(!live.db.prepare("SELECT 1 FROM expected.ics_credentials UNION ALL SELECT 1 FROM main.ics_credentials").unwrap().exists([]).unwrap());
                continue;
            }
            if table == "memory_state" {
                assert!(live.db.prepare("SELECT 1 FROM memory_state s JOIN expected.memory_state b USING(library) WHERE s.generation>b.generation AND s.enabled=0 AND s.restored=1 AND s.stamp<>b.stamp").unwrap().exists([]).unwrap());
                continue;
            }
            let comparison = format!(
                "SELECT EXISTS(SELECT 1 FROM expected.{table})
                AND NOT EXISTS(SELECT * FROM expected.{table} EXCEPT SELECT * FROM main.{table})
                AND NOT EXISTS(SELECT * FROM main.{table} EXCEPT SELECT * FROM expected.{table})"
            );
            assert!(
                live.db
                    .query_row(&comparison, [], |r| r.get::<_, bool>(0))
                    .unwrap(),
                "{table}"
            );
        }
        live.db.execute_batch("DETACH DATABASE expected").unwrap();
        for attachment in [&file, &other.id] {
            let name = live.attachment(attachment).unwrap().filename;
            let hash =
                |path: &Path| Sha256::digest(fs::read(path.join("media").join(&name)).unwrap());
            assert_eq!(hash(&store.root), hash(&backup));
            assert_eq!(hash(&store.root), hash(&live.root));
        }
        let mut expected = store.snapshot(&ws).unwrap();
        for calendar in expected["calendars"].as_array_mut().unwrap() {
            if !calendar["subscription"].is_null() {
                assert!(calendar["subscription"]["problem"].is_null());
                calendar["subscription"]["problem"] = json!("credentials");
            }
        }
        assert_eq!(expected, live.snapshot(&ws).unwrap());
        verify(&live);
    }
}

#[cfg(windows)]
#[test]
fn read_only_database_and_nonshared_file_reject_writes_and_retry() {
    use std::os::windows::fs::OpenOptionsExt;
    let dir = tempdir().unwrap();
    let live = dir.path().join("live");
    let (ws, note, _) = historical(&live, 10);
    let store = Store::open(live.clone()).unwrap();
    let before = store.snapshot(&ws).unwrap();
    drop(store);
    let database = live.join("plumb.sqlite3");
    let original = fs::metadata(&database).unwrap().permissions();
    let mut readonly = original.clone();
    readonly.set_readonly(true);
    fs::set_permissions(&database, readonly).unwrap();
    let save = json!({"kind":"saveNote","revision":7,"id":note,"title":"Edit","markdown":"new","tags":[],"links":[],"checklist":[],"taskEpoch":3});
    if let Ok(mut store) = Store::open(live.clone()) {
        assert!(mutation(&mut store, &ws, save.clone()).is_err());
    }
    fs::set_permissions(&database, original).unwrap();
    let mut store = Store::open(live).unwrap();
    assert_eq!(store.snapshot(&ws).unwrap(), before);
    assert_eq!(mutation(&mut store, &ws, save).unwrap(), 8);

    let media = store.root.join("media");
    let item = store.import_bytes("locked", b"locked").unwrap();
    let file = fs::OpenOptions::new()
        .read(true)
        .share_mode(0)
        .open(media.join(&item.filename))
        .unwrap();
    assert!(store.attachment(&item.id).is_err());
    assert!(store.backup(dir.path()).is_err());
    assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
    drop(file);
    let backup = store.backup(dir.path()).unwrap();
    store.restore(&backup).unwrap();
    assert!(store.attachment(&item.id).is_ok());
    verify(&store);
}

#[test]
fn upgrade_floating_exception_from_schema_21() {
    let dir = tempdir().unwrap();
    let root = dir.path().join("source");
    let (ws, note, _) = historical(&root, 21);
    let source = Connection::open(root.join("plumb.sqlite3")).unwrap();
    let cal: String = source
        .query_row("SELECT id FROM calendars LIMIT 1", [], |r| r.get(0))
        .unwrap();
    let (file, item, event) = (id(), id(), id());
    let body="BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:gap\r\nDTSTART:20260308T023000\r\nRDATE:20260308T033000\r\nEND:VEVENT\r\nEND:VCALENDAR";
    let mut def = crate::store::ics::prepare(body, "UTC").unwrap()["items"][0].clone();
    def["version"] = json!(1);
    source
        .execute("INSERT INTO ics_files VALUES(?,?,'[]')", [&file, &cal])
        .unwrap();
    source.execute("INSERT INTO ics_items(id,calendar_id,file_id,uid,fingerprint,recurring,definition) VALUES(?,?,?,'gap',?,1,?)",rusqlite::params![item,cal,file,def["hash"].as_str(),def.to_string()]).unwrap();
    let key = json!(["gap", "floating:2026-03-08T03:30:00"]).to_string();
    source.execute("INSERT INTO events(id,workspace_id,calendar_id,title,start,end,all_day,location,description,import_key) VALUES(?,?,?,'Local edit','2026-03-09','2026-03-10',1,'','',?)",[&event,&ws,&cal,&key]).unwrap();
    let time = json!({"basis":"FLOATING","endBasis":"FLOATING","start":"2026-03-08T03:30:00","end":"2026-03-08T03:30:00","originalDate":"2026-03-08"});
    source
        .execute(
            "INSERT INTO ics_instances VALUES(?,?,?,?,1,1)",
            rusqlite::params![item, key, event, time.to_string()],
        )
        .unwrap();
    source
        .execute("INSERT INTO meeting_notes VALUES(?,?)", [&event, &note])
        .unwrap();
    drop(source);
    let mut s = Store::open(root).unwrap();
    for zone in ["America/New_York", "UTC"] {
        crate::store::ics::request(
            &mut s.db,
            &ws,
            crate::store::ics::Request::Range {
                from: "2026-03-08".into(),
                to: "2026-03-10".into(),
                zone: zone.into(),
                after: None,
            },
        )
        .unwrap();
        let data = s.snapshot(&ws).unwrap();
        let rows = data["events"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|e| e["icsSeries"] == item)
            .collect::<Vec<_>>();
        assert_eq!(rows.len(), 2);
        let retained = rows.iter().find(|e| e["id"] == event).unwrap();
        assert_eq!(retained["title"], "Local edit");
        assert_eq!(retained["noteId"], note);
        assert_eq!(retained["importKey"], key);
    }
}

#[test]
fn legacy_dav_revocation_survives_upgrade_and_v23_restore() {
    let dir = tempdir().unwrap();
    let path = dir.path().join("v23");
    let (ws, note, file) = historical(&path, 23);
    let db = Connection::open(path.join("plumb.sqlite3")).unwrap();
    for (provider, problem) in [("YANDEX", "revoked"), ("CALDAV", "credentials")] {
        let account = id();
        let cal = id();
        db.execute(
            "INSERT INTO dav_accounts(id,provider,account,origin,identity,revision,active,problem)
           VALUES(?,?,'test','https://fixture.test','account',?,1,?)",
            [&account, provider, &id(), problem],
        )
        .unwrap();
        db.execute(
            "INSERT INTO calendars(id,workspace_id,name) VALUES(?,?,?)",
            [&cal, &ws, provider],
        )
        .unwrap();
        db.execute("INSERT INTO dav_calendars(calendar_id,account_id,collection,capabilities,selected) VALUES(?,?,'old','{}',1)",[&cal,&account]).unwrap();
        db.execute("INSERT INTO dav_windows(calendar_id,first,until_day,confirmed) VALUES(?,'2026-01-01','2026-01-05',123)",[&cal]).unwrap();
    }
    drop(db);
    fs::write(
        path.join("plumb.sha256"),
        crate::ai::jobs::digest(fs::read(path.join("plumb.sqlite3")).unwrap()),
    )
    .unwrap();
    let mut copy = Store::open(dir.path().join("restored")).unwrap();
    copy.restore(&path).unwrap();
    let upgraded = Store::open(path).unwrap();
    for s in [&upgraded, &copy] {
        let snap = s.snapshot(&ws).unwrap();
        let calendars = snap["calendars"].as_array().unwrap();
        assert!(!calendars.iter().any(|c| c["name"] == "YANDEX"));
        assert!(calendars.iter().any(|c| c["name"] == "CALDAV"));
        assert!(snap["events"]
            .as_array()
            .unwrap()
            .iter()
            .any(|e| e["noteId"] == note));
        assert!(s.attachment(&file).is_ok());
        assert_eq!(
            s.db.pragma_query_value(None, "user_version", |r| r.get::<_, i64>(0))
                .unwrap(),
            MIGRATIONS.len() as i64
        );
        assert!(crate::store::caldav::account(&s.db, "YANDEX")
            .unwrap()
            .is_none());
        assert!(crate::store::caldav::account(&s.db, "CALDAV")
            .unwrap()
            .is_none());
    }
    assert_eq!(
        upgraded
            .db
            .query_row("SELECT min(last_success) FROM dav_calendars", [], |r| r
                .get::<_, i64>(0))
            .unwrap(),
        123
    );
}
