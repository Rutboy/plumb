use super::*;
use crate::{model::Attachment, tests::checkpoint};
use tempfile::{tempdir, TempDir};

fn open() -> (TempDir, Store, String) {
    let dir = tempdir().unwrap();
    let mut store = Store::open(dir.path().join("live")).unwrap();
    store.bootstrap("en").unwrap();
    let space = store
        .db
        .query_row("SELECT id FROM workspaces", [], |row| row.get(0))
        .unwrap();
    (dir, store, space)
}

fn note(store: &Store, space: &str, body: &str, area: &str, deleted: bool) -> String {
    let id = Uuid::new_v4().to_string();
    store
        .db
        .execute(
            "INSERT INTO notes(id,workspace_id,markdown,area,revision,deleted_at)
         VALUES(?1,?2,?3,?4,1,?5)",
            params![id, space, body, area, deleted.then_some("2025-01-01")],
        )
        .unwrap();
    id
}

fn report(store: &mut Store) -> Report {
    let started = Instant::now();
    while store.storage.startup.get().is_none() {
        assert!(
            started.elapsed() < Duration::from_secs(5),
            "baseline did not complete"
        );
        std::thread::sleep(Duration::from_millis(5));
    }
    let inspection = store.storage.inspect(&store.root);
    let read = inspection.read().unwrap();
    store.storage.report(read, false)
}

fn plan(store: &mut Store) -> Plan {
    let proposal = report(store)
        .cleanup
        .token
        .expect("expected a cleanup proposal");
    store.storage.take(&proposal.to_string()).unwrap()
}

fn upload(store: &Store, content: &[u8]) -> Attachment {
    store.import_bytes("synthetic.bin", content).unwrap()
}

fn exists(store: &Store, file: &Attachment) -> bool {
    store.root.join("media").join(&file.filename).is_file()
}

fn reopen(store: Store) -> Store {
    let path = store.root.clone();
    drop(store);
    Store::open(path).unwrap()
}

fn legacy_library(root: &Path) -> (String, Vec<String>) {
    fs::create_dir_all(root.join("media")).unwrap();
    let db = Connection::open(root.join("plumb.sqlite3")).unwrap();
    for sql in &crate::store::MIGRATIONS[..10] {
        db.execute_batch(sql).unwrap();
    }
    db.pragma_update(None, "user_version", 10).unwrap();
    let space = Uuid::new_v4().to_string();
    db.execute("INSERT INTO workspaces VALUES(?1,'Original')", [&space])
        .unwrap();
    let mut ids = Vec::new();
    for bytes in LEGACY {
        let id = Uuid::new_v4().to_string();
        let filename = format!("{id}.bin");
        fs::write(root.join("media").join(&filename), bytes).unwrap();
        db.execute(
            "INSERT INTO attachments VALUES(?1,'old.bin',?2,'file',?3)",
            params![id, filename, bytes.len() as i64],
        )
        .unwrap();
        ids.push(id);
    }
    let note_id = Uuid::new_v4().to_string();
    db.execute(
        "INSERT INTO notes(id,workspace_id,markdown,revision) VALUES(?1,?2,?3,1)",
        params![
            note_id,
            space,
            format!("[file](/api/note-files/{})", ids[0])
        ],
    )
    .unwrap();
    db.execute(
        "INSERT INTO note_versions(note_id,revision,title,markdown,updated_at)
        VALUES(?1,0,'Old',?2,'2026-01-01')",
        params![note_id, format!("/api/note-files/{}", ids[1])],
    )
    .unwrap();
    db.execute(
        "INSERT INTO notes(id,workspace_id,markdown,deleted_at) VALUES(?1,?2,?3,'2026-01-02')",
        params![
            Uuid::new_v4().to_string(),
            space,
            format!("/api/note-files/{}", ids[2])
        ],
    )
    .unwrap();
    (space, ids)
}

const LEGACY: [&[u8]; 5] = [b"note", b"history", b"trash", b"shared", b"unlinked"];

fn check_legacy(store: &Store, ids: &[String]) {
    for (id, bytes) in ids.iter().zip(LEGACY) {
        let item = store.attachment(id).unwrap();
        assert_eq!(
            fs::read(store.root.join("media").join(item.filename)).unwrap(),
            bytes
        );
    }
}

#[test]
fn legacy_upgrade_counts_all_media_but_only_reclaims_verified_orphans() {
    let dir = tempdir().unwrap();
    let root = dir.path().join("live");
    let (a, ids) = legacy_library(&root);
    let mut store = Store::open(root).unwrap();
    store.bootstrap("en").unwrap();
    let original = report(&mut store);
    assert!(!original.partial, "blocked: {:?}", original.cleanup.blocked);
    assert_eq!(original.workspaces[0].bytes, Some(16));
    assert_eq!(original.unassigned_bytes, Some(14));
    assert_eq!(original.cleanup.total_count, Some(0));
    assert!(original.cleanup.token.is_none());
    let b = Uuid::new_v4().to_string();
    store
        .db
        .execute("INSERT INTO workspaces VALUES(?1,'Other')", [&b])
        .unwrap();
    for space in [&a, &b] {
        note(
            &store,
            space,
            &format!("/api/note-files/{}", ids[3]),
            "notes",
            false,
        );
    }
    let linked = upload(&store, b"new");
    note(
        &store,
        &b,
        &format!("/api/note-files/{}", linked.id),
        "notes",
        false,
    );
    let orphan = upload(&store, b"remove");
    let mut store = reopen(store);
    let usage = report(&mut store);
    assert!(!usage.partial);
    assert_eq!(usage.categories.media, Some(39));
    assert_eq!(
        usage.total_bytes,
        Some(usage.categories.database.unwrap() + 39)
    );
    assert_eq!(
        usage.workspaces.iter().find(|w| w.id == a).unwrap().bytes,
        Some(16)
    );
    assert_eq!(
        usage.workspaces.iter().find(|w| w.id == b).unwrap().bytes,
        Some(3)
    );
    assert_eq!(usage.shared_bytes, Some(6));
    assert_eq!(usage.unassigned_bytes, Some(14));
    assert_eq!(usage.cleanup.total_count, Some(1));
    assert_eq!(usage.cleanup.bytes, Some(6));
    let proposal = store
        .storage
        .take(&usage.cleanup.token.unwrap().to_string())
        .unwrap();
    assert_eq!(store.reclaim(proposal).unwrap().removed_files, 1);
    let mut store = reopen(store);
    let after = report(&mut store);
    assert_eq!(after.categories.media, Some(33));
    assert_eq!(after.unassigned_bytes, Some(8));
    assert_eq!(after.cleanup.total_count, Some(0));
    assert!(!exists(&store, &orphan));
    assert!(matches!(store.attachment(&orphan.id), Err(Error::Missing)));
    assert_eq!(
        store
            .db
            .query_row(
                "SELECT count(*) FROM attachments WHERE sha256 IS NULL",
                [],
                |r| r.get::<_, i64>(0)
            )
            .unwrap(),
        5
    );
    check_legacy(&store, &ids);
    assert_eq!(
        fs::read(
            store
                .root
                .join("media")
                .join(store.attachment(&linked.id).unwrap().filename)
        )
        .unwrap(),
        b"new"
    );
}

#[test]
fn legacy_backup_restores_bytes_and_analysis_after_restart() {
    let (dir, mut store, _) = open();
    let backup = dir.path().join("v10");
    let (space, ids) = legacy_library(&backup);
    let before = fs::read(backup.join("plumb.sqlite3")).unwrap();
    store.restore(&backup).unwrap();
    assert_eq!(report(&mut store).cleanup.blocked, Some("restart_required"));
    let mut store = reopen(store);
    let usage = report(&mut store);
    assert!(!usage.partial);
    assert_eq!(usage.categories.media, Some(30));
    assert_eq!(usage.workspaces[0].id, space);
    assert_eq!(usage.workspaces[0].bytes, Some(16));
    assert_eq!(usage.unassigned_bytes, Some(14));
    check_legacy(&store, &ids);
    assert_eq!(fs::read(backup.join("plumb.sqlite3")).unwrap(), before);
    for (id, bytes) in ids.iter().zip(LEGACY) {
        assert_eq!(
            fs::read(backup.join("media").join(format!("{id}.bin"))).unwrap(),
            bytes
        );
    }
}

#[test]
fn legacy_missing_file_blocks_cleanup_and_digest_loss_invalidates_preview() {
    let dir = tempdir().unwrap();
    let root = dir.path().join("live");
    let (_, ids) = legacy_library(&root);
    let store = Store::open(root).unwrap();
    let orphan = upload(&store, b"preserve");
    let mut store = reopen(store);
    let path = store.root.join("media").join(format!("{}.bin", ids[4]));
    let held = dir.path().join("held");
    fs::rename(&path, &held).unwrap();
    let incomplete = report(&mut store);
    assert!(incomplete.partial);
    assert_eq!(incomplete.cleanup.blocked, Some("incomplete"));
    assert!(incomplete.cleanup.token.is_none());
    fs::rename(held, path).unwrap();
    let proposed = plan(&mut store);
    store
        .db
        .execute(
            "UPDATE attachments SET sha256=NULL WHERE id=?1",
            [&orphan.id],
        )
        .unwrap();
    let outcome = store.reclaim(proposed).unwrap();
    assert_eq!(outcome.skipped_files, 1);
    assert_eq!(outcome.removed_files, 0);
    assert_eq!(report(&mut store).cleanup.total_count, Some(0));
    let mut store = reopen(store);
    assert_eq!(report(&mut store).cleanup.total_count, Some(0));
    check_legacy(&store, &ids);
    assert_eq!(
        fs::read(
            store
                .root
                .join("media")
                .join(store.attachment(&orphan.id).unwrap().filename)
        )
        .unwrap(),
        b"preserve"
    );
}

#[test]
fn recovery_rejects_a_marker_without_a_digest_even_for_a_registered_file() {
    let (_dir, store, _) = open();
    let file = upload(&store, b"protected");
    let mut marker = serde_json::to_value(Recovery {
        library: library(&store.db).unwrap(),
        managed: inventory(&store.db).unwrap().into_values().next().unwrap(),
    })
    .unwrap();
    marker["managed"]["checksum"] = serde_json::Value::Null;
    let journal = store.root.join(JOURNAL);
    fs::create_dir(&journal).unwrap();
    let path = journal.join(format!("{}.json", file.id));
    fs::write(&path, marker.to_string()).unwrap();
    assert!(matches!(recover(&store.root, &store.db), Err(Error::File)));
    assert!(path.exists());
    assert!(store.attachment(&file.id).is_ok());
}

#[test]
fn report_counts_managed_media_once_and_keeps_all_persisted_sources() {
    let (dir, mut store, a) = open();
    let b = Uuid::new_v4().to_string();
    store
        .db
        .execute("INSERT INTO workspaces VALUES(?1,'Other')", [&b])
        .unwrap();
    let shared = upload(&store, b"shared");
    let history = upload(&store, b"versions");
    let trash = upload(&store, b"trash only");
    let template = upload(&store, b"template only");
    let chat = upload(&store, b"chat draft");
    let orphan = upload(&store, b"orphan");
    let shared_link = format!("[open](/api/note-files/{})", shared.id);
    let a_note = note(&store, &a, &shared_link, "notes", false);
    note(&store, &b, &shared_link, "notes", false);
    let encoded = history.id.replace('-', "%2D");
    store
        .db
        .execute(
            "INSERT INTO note_versions(note_id,revision,title,markdown,updated_at)
         VALUES(?1,0,'Old',?2,'2026-01-01')",
            [&a_note, &format!("[old](/api/note-files/{encoded})")],
        )
        .unwrap();
    note(
        &store,
        &b,
        &format!("/api/note-files/{}", trash.id),
        "notes",
        true,
    );
    let escaped = template.id.replace('-', "&#45;");
    note(
        &store,
        &b,
        &format!("[template](/api/note-files/{escaped})"),
        "templates",
        false,
    );
    store
        .db
        .execute(
            "UPDATE chat_settings SET draft=?1",
            [format!("Review /api/note-files/{}", chat.id)],
        )
        .unwrap();
    // Files with no authoritative registry entry are not safe to delete.
    let unknown = store.root.join("media").join("unknown.bin");
    fs::write(&unknown, b"unknown trace").unwrap();
    let extra = store.root.join("extra");
    fs::create_dir(&extra).unwrap();
    fs::write(extra.join("not-managed"), vec![1; 8192]).unwrap();
    let backup = store.backup(dir.path()).unwrap();
    assert_eq!(report(&mut store).cleanup.file_count, 0);
    let mut store = reopen(store);
    let usage = report(&mut store);
    assert!(!usage.partial);
    assert_eq!(usage.shared_bytes, Some(shared.size));
    let bytes = |id: &str| {
        usage
            .workspaces
            .iter()
            .find(|row| row.id == id)
            .unwrap()
            .bytes
    };
    assert_eq!(bytes(&a), Some(history.size));
    assert_eq!(bytes(&b), Some(trash.size + template.size));
    assert_eq!(usage.unassigned_bytes, Some(chat.size + orphan.size + 13));
    assert_eq!(usage.categories.other, Some(0));
    assert_eq!(usage.cleanup.bytes, Some(orphan.size));
    let proposed = plan(&mut store);
    let result = store.reclaim(proposed).unwrap();
    assert_eq!(result.removed_bytes, orphan.size);
    assert_eq!(result.removed_files, 1);
    assert!(!exists(&store, &orphan));
    assert!(matches!(store.attachment(&orphan.id), Err(Error::Missing)));
    assert!(unknown.is_file());
    assert!(backup.join("media").join(orphan.filename).is_file());
    for file in [&shared, &history, &trash, &template, &chat] {
        assert!(store.attachment(&file.id).is_ok());
    }
    assert_eq!(report(&mut store).cleanup.file_count, 0);
}

#[test]
fn reclaim_rechecks_scope_and_honors_session_pins() {
    let (_dir, store, space) = open();
    let pinned = upload(&store, b"opened in an editor");
    let attached = upload(&store, b"attached after scan");
    let replaced = upload(&store, b"same length");
    let cleared = upload(&store, b"discardable");
    let mut store = reopen(store);
    let proposed = plan(&mut store);
    store.attachment_metadata(&pinned.id).unwrap();
    note(
        &store,
        &space,
        &format!("/api/note-files/{}", attached.id),
        "notes",
        false,
    );
    let path = store.root.join("media").join(&replaced.filename);
    let modified = path.metadata().unwrap().modified().unwrap();
    fs::write(&path, b"other bytes").unwrap();
    // Keep length and modification time identical so only the digest catches it.
    File::options()
        .write(true)
        .open(&path)
        .unwrap()
        .set_modified(modified)
        .unwrap();
    assert_eq!(path.metadata().unwrap().modified().unwrap(), modified);
    let result = store.reclaim(proposed).unwrap();
    assert_eq!(result.removed_files, 1);
    assert_eq!(result.skipped_files, 3);
    assert_eq!(result.failed_files, 0);
    assert!(!exists(&store, &cleared));
    assert!(exists(&store, &pinned));
    assert!(exists(&store, &attached));
    assert!(exists(&store, &replaced));
    assert_eq!(fs::read(path).unwrap(), b"other bytes");
    assert!(matches!(store.attachment(&replaced.id), Err(Error::File)));
}

#[test]
fn old_previews_cannot_replace_newer_ones_and_restore_disables_cleanup() {
    let (dir, store, _) = open();
    upload(&store, b"first");
    let backup = store.backup(dir.path()).unwrap();
    let mut store = reopen(store);
    let token = report(&mut store).cleanup.token.unwrap().to_string();
    let old = store.storage.inspect(&store.root).read().unwrap();
    let new = store.storage.inspect(&store.root).read().unwrap();
    let token2 = store
        .storage
        .report(new, false)
        .cleanup
        .token
        .unwrap()
        .to_string();
    assert_eq!(
        store.storage.report(old, false).cleanup.blocked,
        Some("busy")
    );
    let proposed = store.storage.take(&token2).unwrap();
    assert!(matches!(store.storage.take(&token), Err(Error::Conflict)));
    store.restore(&backup).unwrap();
    assert!(matches!(store.reclaim(proposed), Err(Error::Conflict)));
    let blocked = report(&mut store).cleanup;
    assert_eq!(blocked.blocked, Some("restart_required"));
    assert!(blocked.token.is_none());
}

#[test]
fn estimate_reports_all_candidates_and_cleanup_can_reclaim_the_next_batch() {
    let (_dir, store, _) = open();
    let size = 6;
    for _ in 0..MAX_CANDIDATES + 1 {
        upload(&store, b"excess");
    }
    let mut store = reopen(store);
    let preview = report(&mut store).cleanup;
    assert_eq!(preview.total_count, Some(MAX_CANDIDATES + 1));
    assert_eq!(
        preview.total_bytes,
        Some((MAX_CANDIDATES as u64 + 1) * size)
    );
    assert_eq!(preview.file_count, MAX_CANDIDATES);
    assert_eq!(preview.bytes, Some(MAX_CANDIDATES as u64 * size));
    let batch = store
        .storage
        .take(&preview.token.unwrap().to_string())
        .unwrap();
    assert_eq!(store.reclaim(batch).unwrap().removed_files, MAX_CANDIDATES);
    let preview = report(&mut store).cleanup;
    assert_eq!(preview.total_count, Some(1));
    assert_eq!(preview.total_bytes, Some(size));
    let batch = store
        .storage
        .take(&preview.token.unwrap().to_string())
        .unwrap();
    assert_eq!(store.reclaim(batch).unwrap().removed_files, 1);
    assert_eq!(report(&mut store).cleanup.total_count, Some(0));
}

#[test]
fn hard_link_never_becomes_a_delete_target() {
    let (dir, store, _) = open();
    let asset = upload(&store, b"must stay");
    let outside = dir.path().join("outside");
    fs::hard_link(store.root.join("media").join(&asset.filename), &outside).unwrap();
    let mut store = reopen(store);
    let proposed = plan(&mut store);
    let result = store.reclaim(proposed).unwrap();
    assert_eq!(result.failed_files, 1);
    assert_eq!(result.removed_files, 0);
    assert_eq!(fs::read(outside).unwrap(), b"must stay");
    assert!(store.attachment(&asset.id).is_ok());
}

#[test]
fn replacing_the_media_directory_with_a_link_keeps_both_locations_intact() {
    let (dir, store, _) = open();
    let asset = upload(&store, b"preserve both");
    let mut store = reopen(store);
    let proposed = plan(&mut store);
    let path = store.root.join("media");
    let original = dir.path().join("original-media");
    let outside = dir.path().join("outside");
    fs::rename(&path, &original).unwrap();
    fs::create_dir(&outside).unwrap();
    let copied = outside.join(&asset.filename);
    fs::copy(original.join(&asset.filename), &copied).unwrap();
    #[cfg(unix)]
    std::os::unix::fs::symlink(&outside, &path).unwrap();
    #[cfg(windows)]
    {
        let process = std::process::Command::new("powershell.exe")
            .args([
                "-NoProfile", "-NonInteractive", "-Command",
                "New-Item -ErrorAction Stop -ItemType Junction -Path $env:PLUMB_TEST_JUNCTION -Target $env:PLUMB_TEST_TARGET | Out-Null",
            ])
            .env("PLUMB_TEST_JUNCTION", &path)
            .env("PLUMB_TEST_TARGET", &outside)
            .output()
            .unwrap();
        assert!(
            process.status.success(),
            "{}",
            String::from_utf8_lossy(&process.stderr)
        );
    }
    assert!(matches!(
        store.reclaim(proposed),
        Err(Error::Conflict | Error::File)
    ));
    let id = Uuid::parse_str(&asset.id).unwrap();
    assert!(inventory(&store.db).unwrap().contains_key(&id));
    assert_eq!(fs::read(copied).unwrap(), b"preserve both");
    assert_eq!(
        fs::read(original.join(asset.filename)).unwrap(),
        b"preserve both"
    );
}

#[test]
fn malformed_identity_and_filename_aliases_never_authorize_unlink() {
    let (_dir, store, _) = open();
    let asset = upload(&store, b"preserve me");
    let mut store = reopen(store);
    let proposed = plan(&mut store);
    let uppercase = asset.id.to_ascii_uppercase();
    store
        .db
        .execute(
            "UPDATE attachments SET id=?1 WHERE id=?2",
            [&uppercase, &asset.id],
        )
        .unwrap();
    let candidate = &proposed.candidates[0].managed;
    assert!(registered(&store.db, candidate).unwrap());
    store
        .db
        .execute(
            "UPDATE attachments SET id=?1 WHERE id=?2",
            [&Uuid::new_v4().to_string(), &uppercase],
        )
        .unwrap();
    assert!(registered(&store.db, candidate).unwrap());
    assert!(matches!(
        store.reclaim(proposed),
        Err(Error::Invalid | Error::Database)
    ));
    assert!(exists(&store, &asset));
}

#[test]
fn mixed_encoded_references_prevent_cleanup() {
    let (_dir, store, space) = open();
    let asset = upload(&store, b"still linked");
    let escaped = asset.id.replacen('-', "\\-", 1).replace("-", "%26%2345%3B");
    let body = format!("[file](/api/note-files/{escaped})");
    let nested = serde_json::to_string(&serde_json::to_string(&body).unwrap()).unwrap();
    note(&store, &space, &nested, "notes", false);
    let mut store = reopen(store);
    let usage = report(&mut store);
    assert_eq!(usage.cleanup.bytes, Some(0));
    assert_eq!(usage.workspaces[0].bytes, Some(asset.size));
    assert!(exists(&store, &asset));
}

#[test]
fn workspace_names_match_normalized_reference_and_preserve_legacy_collisions() {
    let (dir, mut store, original) = open();
    let next = Uuid::new_v4().to_string();
    let name = |id: &str, name: &str| crate::model::Mutation::Workspace {
        id: id.into(),
        name: name.into(),
    };
    store
        .mutate(&original, name(&original, "\u{feff}Ｐroject \u{2003}"))
        .unwrap();
    assert!(matches!(
        store.mutate(&original, name(&next, "project")),
        Err(Error::SpaceNameConflict)
    ));
    store
        .db
        .execute("INSERT INTO workspaces VALUES(?1,'project')", [&next])
        .unwrap();
    let backup = store.backup(dir.path()).unwrap();
    let mut store = reopen(store);
    store.restore(&backup).unwrap();
    assert_eq!(
        store
            .db
            .query_row("SELECT count(*) FROM workspaces", [], |row| row
                .get::<_, i64>(0))
            .unwrap(),
        2
    );
    store.mutate(&original, name(&next, "project")).unwrap();
    store.mutate(&original, name(&next, "Ёлка")).unwrap();
    assert!(matches!(
        store.mutate(&original, name(&original, "  Е\u{308}ЛКА")),
        Err(Error::SpaceNameConflict)
    ));
    store
        .mutate(&original, name(&original, "Different"))
        .unwrap();
    let imported_label = "A".repeat(150);
    store
        .mutate(&original, name(&original, &imported_label))
        .unwrap();
    assert!(matches!(
        store.mutate(&original, name(&next, &imported_label.to_ascii_lowercase())),
        Err(Error::SpaceNameConflict)
    ));
}

#[test]
fn concurrent_space_renames_cannot_create_an_equivalent_pair() {
    let (_dir, mut store, first) = open();
    let second = Uuid::new_v4().to_string();
    store
        .mutate(
            &first,
            crate::model::Mutation::Workspace {
                id: second.clone(),
                name: "Other".into(),
            },
        )
        .unwrap();
    let gate = std::sync::Barrier::new(2);
    let concurrent = Store::open(store.root.clone()).unwrap();
    let expected = first.clone();
    let results = std::thread::scope(|scope| {
        let handle = scope.spawn(|| {
            let mut store = concurrent;
            gate.wait();
            store.mutate(
                &first,
                crate::model::Mutation::Workspace {
                    id: second,
                    name: "example".into(),
                },
            )
        });
        gate.wait();
        let first = store.mutate(
            &first,
            crate::model::Mutation::Workspace {
                id: expected,
                name: "Ｅxample".into(),
            },
        );
        [first, handle.join().unwrap()]
    });
    assert_eq!(results.iter().filter(|result| result.is_ok()).count(), 1);
    assert_eq!(
        results
            .iter()
            .filter(|result| matches!(result, Err(Error::SpaceNameConflict)))
            .count(),
        1
    );
}

#[test]
fn unavailable_media_or_journal_keeps_registry_and_all_bytes() {
    let (dir, store, _) = open();
    let file = upload(&store, b"preserve until verified");
    let mut store = reopen(store);
    let path = store.root.join("media").join(&file.filename);
    let moved = dir.path().join("unavailable");
    fs::rename(&path, &moved).unwrap();
    let partial = report(&mut store);
    assert!(partial.partial);
    assert!(partial.workspaces[0].bytes.is_none());
    assert!(partial.cleanup.token.is_none());
    fs::rename(&moved, &path).unwrap();
    let proposal = plan(&mut store);
    // A non-directory must not be overwritten when marker creation fails.
    let journal = store.root.join(JOURNAL);
    fs::write(&journal, b"unexpected existing file").unwrap();
    assert!(store.reclaim(proposal).is_err());
    assert_eq!(fs::read(journal).unwrap(), b"unexpected existing file");
    assert_eq!(fs::read(path).unwrap(), b"preserve until verified");
    assert!(store.attachment(&file.id).is_ok());
}

#[test]
fn queued_cleanup_cannot_cross_backup_restore_or_change_the_snapshot() {
    let (dir, store, _) = open();
    let file = upload(&store, b"consistent backup");
    let mut store = reopen(store);
    let proposal = plan(&mut store);
    // Use the same mutex boundary as the three AppState commands.
    let shared = std::sync::Mutex::new(store);
    let mut writer = shared.lock().unwrap();
    let barrier = std::sync::Barrier::new(2);
    std::thread::scope(|scope| {
        let handle = scope.spawn(|| {
            barrier.wait();
            shared.lock().unwrap().reclaim(proposal)
        });
        barrier.wait();
        let backup = writer.backup(dir.path()).unwrap();
        writer.restore(&backup).unwrap();
        drop(writer);
        assert!(matches!(handle.join().unwrap(), Err(Error::Conflict)));
        assert_eq!(
            fs::read(backup.join("media").join(&file.filename)).unwrap(),
            b"consistent backup"
        );
        assert!(exists(&shared.lock().unwrap(), &file));
    });
}

#[test]
fn competing_creation_and_rename_share_one_name_key() {
    let (_dir, mut store, space) = open();
    let other = Store::open(store.root.clone()).unwrap();
    let barrier = std::sync::Barrier::new(2);
    let results = std::thread::scope(|scope| {
        let worker = scope.spawn(|| {
            let mut writer = other;
            barrier.wait();
            writer.mutate(
                &space,
                crate::model::Mutation::Workspace {
                    id: Uuid::new_v4().to_string(),
                    name: "  Е\u{308}лка  ".into(),
                },
            )
        });
        barrier.wait();
        let rename = store.mutate(
            &space,
            crate::model::Mutation::Workspace {
                id: space.clone(),
                name: "ЁЛКА".into(),
            },
        );
        [worker.join().unwrap(), rename]
    });
    assert_eq!(results.iter().filter(|result| result.is_ok()).count(), 1);
    assert!(results
        .iter()
        .any(|r| matches!(r, Err(Error::SpaceNameConflict))));
}

#[test]
fn sqlite_full_during_cleanup_rolls_back_before_unlink_and_allows_retry() {
    let (_dir, store, _) = open();
    let file = upload(&store, b"intact after disk pressure");
    let mut store = reopen(store);
    // Exhaust only the synthetic database's page budget. Force an allocation
    // inside the same DELETE transaction without filling the host filesystem.
    store
        .db
        .execute_batch(
            "CREATE TABLE pressure(value BLOB);
         CREATE TRIGGER require_space BEFORE DELETE ON attachments
         BEGIN INSERT INTO pressure VALUES(zeroblob(4194304)); END;",
        )
        .unwrap();
    let pages: i64 = store
        .db
        .query_row("PRAGMA page_count", [], |r| r.get(0))
        .unwrap();
    store
        .db
        .pragma_update(None, "max_page_count", pages)
        .unwrap();
    let proposal = plan(&mut store);
    assert!(matches!(store.reclaim(proposal), Err(Error::Database)));
    assert!(exists(&store, &file));
    assert_eq!(
        fs::read(store.root.join("media").join(&file.filename)).unwrap(),
        b"intact after disk pressure"
    );
    assert_eq!(inventory(&store.db).unwrap().len(), 1);
    let mut store = reopen(store);
    store
        .db
        .execute_batch("DROP TRIGGER require_space; DROP TABLE pressure;")
        .unwrap();
    let proposal = plan(&mut store);
    assert_eq!(store.reclaim(proposal).unwrap().removed_files, 1);
    assert!(!exists(&store, &file));
}

#[test]
fn cleanup_worker() {
    let Ok(stage) = std::env::var("PLUMB_TEST_STOP") else {
        return;
    };
    if !stage.starts_with("storage-reclaim-") {
        return;
    }
    let root = std::env::current_dir().unwrap();
    assert!(root.join("synthetic").is_file());
    let mut store = Store::open(root.join("live")).unwrap();
    let proposed = plan(&mut store);
    store.reclaim(proposed).unwrap();
    checkpoint("unreachable");
}

#[test]
fn interrupted_journal_recovers_registry_and_preserves_bytes() {
    let phases = [
        "storage-reclaim-before-commit",
        "storage-reclaim-before-unlink",
        #[cfg(unix)]
        "storage-reclaim-quarantined",
    ];
    for phase in phases {
        let (dir, store, _) = open();
        let asset = upload(&store, b"still here");
        drop(store);
        fs::write(dir.path().join("synthetic"), b"fixture").unwrap();
        let mut child = std::process::Command::new(std::env::current_exe().unwrap())
            .args(["--exact", "store::storage::tests::cleanup_worker"])
            .env("PLUMB_TEST_STOP", phase)
            .current_dir(dir.path())
            .spawn()
            .unwrap();
        let started = Instant::now();
        let reached = dir.path().join("reached");
        while !reached.exists()
            && started.elapsed() < Duration::from_secs(10)
            && child.try_wait().unwrap().is_none()
        {
            std::thread::sleep(Duration::from_millis(15));
        }
        let _ = child.kill();
        let _ = child.wait();
        assert_eq!(fs::read_to_string(reached).unwrap(), phase);
        let mut store = Store::open(dir.path().join("live")).unwrap();
        assert!(exists(&store, &asset));
        assert_eq!(
            store.attachment(&asset.id).unwrap().filename,
            asset.filename
        );
        assert_eq!(fs::read_dir(store.root.join(JOURNAL)).unwrap().count(), 0);
        assert_eq!(report(&mut store).cleanup.file_count, 0);
    }
}
