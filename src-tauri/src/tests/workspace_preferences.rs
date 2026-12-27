use super::{id, mutation, workspace, Connection, Error, Store, MIGRATIONS};
use serde_json::json;
use std::fs;
use tempfile::tempdir;

#[test]
fn persists_preference_by_id_without_changing_system_workspace_or_settings() {
    let root = tempdir().unwrap();
    let mut store = Store::open(root.path().to_owned()).unwrap();
    let system = workspace(&mut store);
    let project = id();
    let state = store.bootstrap("en").unwrap();
    assert_eq!(state["systemWorkspaceId"], system);
    assert_eq!(state["defaultWorkspaceId"], system);
    assert_eq!(state["workspaces"].as_array().unwrap().len(), 1);
    for change in [
        json!({"kind":"settings","language":"ru","theme":"dark"}),
        json!({"kind":"workspace","id":project,"name":"Project"}),
        json!({"kind":"defaultWorkspace","id":project}),
        json!({"kind":"workspace","id":project,"name":"Renamed project"}),
    ] {
        mutation(&mut store, &system, change).unwrap();
    }
    drop(store);

    let mut store = Store::open(root.path().to_owned()).unwrap();
    let state = store.bootstrap("en").unwrap();
    assert_eq!(state["settings"], json!({"language":"ru","theme":"dark"}));
    assert_eq!(
        state["workspaces"][1],
        json!({"id":project,"name":"Renamed project"})
    );
    assert_eq!(state["systemWorkspaceId"], system);
    assert_eq!(state["defaultWorkspaceId"], project);
    assert!(matches!(
        mutation(
            &mut store,
            &project,
            json!({"kind":"deleteWorkspace","id":system})
        ),
        Err(Error::Invalid)
    ));
    for bad in [id(), "broken identifier".into()] {
        assert!(matches!(
            mutation(
                &mut store,
                &system,
                json!({"kind":"defaultWorkspace","id":bad})
            ),
            Err(Error::Invalid)
        ));
        assert_eq!(
            store.bootstrap("en").unwrap()["defaultWorkspaceId"],
            project
        );
        store
            .db
            .execute(
                "UPDATE workspace_preferences SET default_workspace_id=?1",
                [&bad],
            )
            .unwrap();
        assert_eq!(store.bootstrap("en").unwrap()["defaultWorkspaceId"], system);
        mutation(
            &mut store,
            &system,
            json!({"kind":"defaultWorkspace","id":project}),
        )
        .unwrap();
    }
}

#[test]
fn failed_writes_and_deletes_keep_the_preference_until_the_transaction_commits() {
    let root = tempdir().unwrap();
    let mut store = Store::open(root.path().to_owned()).unwrap();
    let system = workspace(&mut store);
    let project = id();
    let occupied = id();
    let note = id();
    for change in [
        json!({"kind":"workspace","id":project,"name":"Project"}),
        json!({"kind":"workspace","id":occupied,"name":"Occupied"}),
        json!({"kind":"defaultWorkspace","id":occupied}),
    ] {
        mutation(&mut store, &system, change).unwrap();
    }
    mutation(
        &mut store,
        &occupied,
        json!({"kind":"createNote","id":note,"title":"Keep me"}),
    )
    .unwrap();
    assert!(matches!(
        mutation(
            &mut store,
            &system,
            json!({"kind":"deleteWorkspace","id":occupied})
        ),
        Err(Error::NotEmpty)
    ));
    assert_eq!(
        store.bootstrap("en").unwrap()["defaultWorkspaceId"],
        occupied
    );
    assert_eq!(store.snapshot(&occupied).unwrap()["notes"][0]["id"], note);

    store
        .db
        .execute_batch(
            "CREATE TEMP TRIGGER fail_workspace_save BEFORE UPDATE ON workspace_preferences
         BEGIN SELECT raise(ABORT, 'save failed'); END;",
        )
        .unwrap();
    assert!(mutation(
        &mut store,
        &system,
        json!({"kind":"defaultWorkspace","id":project})
    )
    .is_err());
    assert_eq!(
        store.bootstrap("en").unwrap()["defaultWorkspaceId"],
        occupied
    );
    store
        .db
        .execute_batch("DROP TRIGGER fail_workspace_save;")
        .unwrap();
    mutation(
        &mut store,
        &system,
        json!({"kind":"defaultWorkspace","id":project}),
    )
    .unwrap();

    store
        .db
        .execute_batch(
            "CREATE TEMP TRIGGER fail_workspace_deletion BEFORE DELETE ON workspace_preferences
         BEGIN SELECT raise(ABORT, 'delete failed'); END;",
        )
        .unwrap();
    let delete = json!({"kind":"deleteWorkspace","id":project});
    assert!(mutation(&mut store, &system, delete.clone()).is_err());
    let state = store.bootstrap("en").unwrap();
    assert_eq!(state["defaultWorkspaceId"], project);
    assert_eq!(state["workspaces"].as_array().unwrap().len(), 3);
    store
        .db
        .execute_batch("DROP TRIGGER fail_workspace_deletion;")
        .unwrap();
    mutation(&mut store, &system, delete).unwrap();
    let state = store.bootstrap("en").unwrap();
    assert_eq!(state["defaultWorkspaceId"], system);
    assert_eq!(state["workspaces"].as_array().unwrap().len(), 2);
    assert!(!store
        .db
        .prepare("SELECT 1 FROM workspace_preferences")
        .unwrap()
        .exists([])
        .unwrap());
    crate::store::check_database(&store.db, true).unwrap();
}

#[test]
fn upgrades_and_restores_legacy_libraries_and_restores_current_preferences() {
    let source = tempdir().unwrap();
    let backups = tempdir().unwrap();
    let legacy = backups.path().join("legacy");
    fs::create_dir(&legacy).unwrap();
    fs::create_dir(legacy.join("media")).unwrap();
    let database = legacy.join("plumb.sqlite3");
    let old = Connection::open(&database).unwrap();
    for sql in &MIGRATIONS[..18] {
        old.execute_batch(sql).unwrap();
    }
    old.pragma_update(None, "user_version", 18).unwrap();
    let system = id();
    let project = id();
    let note = id();
    let markdown = "# Legacy\r\n\r\noriginal bytes  \r\n";
    old.execute(
        "INSERT INTO workspaces VALUES (?1,'Personal'),(?2,'Project')",
        [&system, &project],
    )
    .unwrap();
    old.execute("UPDATE settings SET language='ru',theme='dark'", [])
        .unwrap();
    old.execute(
        "INSERT INTO notes(id,workspace_id,day,markdown,revision) VALUES (?1,?2,'2026-01-03',?3,2)",
        [&note, &project, markdown],
    )
    .unwrap();
    drop(old);
    let bytes = fs::read(&database).unwrap();
    fs::write(legacy.join("plumb.sha256"), crate::ai::jobs::digest(&bytes)).unwrap();
    fs::write(source.path().join("plumb.sqlite3"), &bytes).unwrap();

    let mut store = Store::open(source.path().to_owned()).unwrap();
    let initial = store.bootstrap("en").unwrap();
    assert_eq!(initial["defaultWorkspaceId"], system);
    assert_eq!(initial["settings"], json!({"language":"ru","theme":"dark"}));
    let snapshot = store.snapshot(&project).unwrap();
    assert_eq!(snapshot["notes"][0]["markdown"], markdown);
    assert_eq!(snapshot["notes"][0]["revision"], 2);
    mutation(
        &mut store,
        &system,
        json!({"kind":"defaultWorkspace","id":project}),
    )
    .unwrap();
    let current = store.backup(backups.path()).unwrap();

    let target = tempdir().unwrap();
    let mut restored = Store::open(target.path().to_owned()).unwrap();
    assert_ne!(workspace(&mut restored), system);
    restored.restore(&current).unwrap();
    let state = restored.bootstrap("en").unwrap();
    assert_eq!(state["systemWorkspaceId"], system);
    assert_eq!(state["defaultWorkspaceId"], project);
    assert_eq!(state["settings"], initial["settings"]);
    assert_eq!(restored.snapshot(&project).unwrap(), snapshot);
    restored.restore(&legacy).unwrap();
    assert_eq!(restored.bootstrap("en").unwrap(), initial);
    assert_eq!(restored.snapshot(&project).unwrap(), snapshot);
    crate::store::check_database(&restored.db, true).unwrap();
}
