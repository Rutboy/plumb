use super::*;

#[test]
fn keep_saved_checks_revision_and_epoch_then_retains_both_texts_across_restart() {
    let dir = tempdir().unwrap();
    let mut store = Store::open(dir.path().to_owned()).unwrap();
    let ws = workspace(&mut store);
    assert!(matches!(
        store.snapshot_since(&id(), ""),
        Err(Error::Missing)
    ));
    let source = id();
    let other = id();
    let task = id();
    for n in [&source, &other] {
        mutation(&mut store, &ws, json!({"kind":"createNote","id":n})).unwrap();
    }
    let entry = json!({"id":task,"plannedDate":"2027-01-21"});
    let save = |n: &str| json!({"kind":"saveNote","id":n,"title":"Stored","revision":0,"taskEpoch":0,"markdown":"- [ ] Milk","wikiBindings":[],"tags":[],"links":[],"checklist":[entry]});
    mutation(&mut store, &ws, save(&source)).unwrap();
    assert!(matches!(
        mutation(&mut store, &ws, save(&other)),
        Err(Error::Conflict)
    ));
    let choose = |revision, epoch| json!({"kind":"keepSaved","id":source,"revision":revision,"taskEpoch":epoch,"title":"Mine","markdown":"Draft\r\n[[Link|alias]]","wikiBindings":[{"kind":"WIKI","ordinal":0,"targetId":other}]});
    for change in [choose(0, 1), choose(1, 0)] {
        assert!(matches!(
            mutation(&mut store, &ws, change),
            Err(Error::Conflict)
        ));
    }
    assert_eq!(
        store
            .history(&ws, &source)
            .unwrap()
            .as_array()
            .unwrap()
            .len(),
        1
    );
    assert_eq!(mutation(&mut store, &ws, choose(1, 1)).unwrap(), 3);
    assert!(matches!(
        mutation(&mut store, &ws, choose(1, 1)),
        Err(Error::Conflict)
    ));
    drop(store);
    let store = Store::open(dir.path().to_owned()).unwrap();
    let draft = store.history_snapshot(&ws, &source, 2).unwrap();
    assert_eq!(draft["markdown"], "Draft\r\n[[Link|alias]]");
    assert_eq!(draft["title"], "Mine");
    assert_eq!(draft["wikiBindings"][0]["targetId"], other);
    assert_eq!(
        store.history_snapshot(&ws, &source, 1).unwrap()["title"],
        "Stored"
    );
    let state = store.snapshot(&ws).unwrap();
    let note = state["notes"]
        .as_array()
        .unwrap()
        .iter()
        .find(|row| row["id"] == source)
        .unwrap();
    assert_eq!(note["revision"], 3);
    assert_eq!(note["markdown"], "- [ ] Milk");
    assert_eq!(note["checklist"][0]["plannedDate"], "2027-01-21");
    assert_eq!(note["taskEpoch"], 1);
}

#[test]
fn local_choice_checks_tree_even_if_the_saved_writer_removed_the_link() {
    let dir = tempdir().unwrap();
    let mut store = Store::open(dir.path().to_owned()).unwrap();
    let ws = workspace(&mut store);
    let folder = id();
    let target = id();
    let source = id();
    let task = id();
    let rename = |name: &str| json!({"kind":"folder","id":folder,"name":name});
    mutation(&mut store, &ws, rename("Old")).unwrap();
    for (n, parent) in [(&target, Some(&folder)), (&id(), None)] {
        mutation(
            &mut store,
            &ws,
            json!({"kind":"createNote","id":n,"title":"Plan","folderId":parent}),
        )
        .unwrap();
    }
    mutation(&mut store, &ws, json!({"kind":"createNote","id":source})).unwrap();
    let bindings = json!([{"kind":"WIKI","ordinal":0,"targetId":target}]);
    let draft = |token: Value, name: &str| {
        json!({
            "kind":"saveNote","id":source,"title":"Source","revision":1,"taskEpoch":0,
            "markdown":format!("- [ ] Local [[{name}/Plan|План]]"),"links":[format!("{}/plan", name.to_lowercase())],
            "wikiBindings":bindings,"tags":[],"checklist":[{"id":task,"plannedDate":"2027-01-21"}],
            "expectedWikiToken":token
        })
    };
    mutation(
        &mut store,
        &ws,
        json!({"kind":"saveNote","id":source,"title":"Source","revision":0,
        "markdown":"Stored","tags":[],"links":[],"wikiBindings":[]}),
    )
    .unwrap();
    let token = |store: &Store| store.wiki_rename_snapshot(&ws).unwrap()["wikiRenameToken"].clone();
    let stale = draft(token(&store), "Old");
    mutation(&mut store, &ws, rename("New")).unwrap();
    assert!(matches!(
        mutation(&mut store, &ws, stale),
        Err(Error::Conflict)
    ));
    assert_eq!(store.note_export(&ws, &source).unwrap().1, "Stored");
    assert_eq!(
        store
            .history(&ws, &source)
            .unwrap()
            .as_array()
            .unwrap()
            .len(),
        1
    );
    assert_eq!(store.search(&ws, "Local").unwrap(), json!([]));
    let fresh = draft(token(&store), "New");
    assert_eq!(mutation(&mut store, &ws, fresh).unwrap(), 2);
    drop(store);
    let store = Store::open(dir.path().to_owned()).unwrap();
    assert_eq!(
        store.note_export(&ws, &source).unwrap().1,
        "- [ ] Local [[New/Plan|План]]"
    );
    assert_eq!(
        store.history_snapshot(&ws, &source, 1).unwrap()["markdown"],
        "Stored"
    );
    assert_eq!(store.search(&ws, "New").unwrap(), json!([source]));
    let snapshot = store.snapshot(&ws).unwrap();
    let note = snapshot["notes"]
        .as_array()
        .unwrap()
        .iter()
        .find(|row| row["id"] == source)
        .unwrap();
    assert_eq!(note["wikiBindings"], bindings);
    assert_eq!(note["checklist"][0]["id"], task);
    assert_eq!(note["taskEpoch"], 1);
}

#[test]
fn tree_plan_rolls_back_on_invalid_destination_or_stale_token_and_exports_after_restart() {
    let dir = tempdir().unwrap();
    let mut store = Store::open(dir.path().to_owned()).unwrap();
    let ws = workspace(&mut store);
    let folder = id();
    let nested = id();
    let target = id();
    let source = id();
    let task = id();
    mutation(
        &mut store,
        &ws,
        json!({"kind":"folder","id":folder,"name":"Old"}),
    )
    .unwrap();
    mutation(
        &mut store,
        &ws,
        json!({"kind":"folder","id":nested,"name":"Sub","parentId":folder}),
    )
    .unwrap();
    mutation(
        &mut store,
        &ws,
        json!({"kind":"createNote","id":target,"title":"Plan","folderId":nested}),
    )
    .unwrap();
    mutation(
        &mut store,
        &ws,
        json!({"kind":"createNote","id":source,"day":"2027-01-21"}),
    )
    .unwrap();
    let old = "[[Old/Sub/Plan|Alias]]";
    let new = "[[New/Sub/Plan|Alias]]";
    let bytes = b"parity fixture\r\n\0\xff";
    let file = store.import_bytes("fixture.bin", bytes).unwrap();
    let body = format!(
        "💬\r\n- [ ] {old} #today\r\n\r\n[fixture.bin](/api/note-files/{} \"kakdela-file-v1\")\r\n",
        file.id
    );
    let bindings = json!([{"kind":"WIKI","ordinal":0,"targetId":target}]);
    let checklist = json!([{
        "id":task, "plannedDate":"2027-03-01", "seriesId":id(),
        "occurrenceDate":"2027-03-01", "nextId":null,
        "recurrence":{"version":1,"unit":"DAY","interval":2,"startDate":"2027-03-01"}
    }]);
    mutation(
        &mut store,
        &ws,
        json!({
            "kind":"saveNote","id":source,"title":"","markdown":body,"revision":0,
            "taskEpoch":0,"checklist":checklist,"tags":["today"],
            "links":["old/sub/plan"],"wikiBindings":bindings
        }),
    )
    .unwrap();
    let token = |store: &Store| store.wiki_rename_snapshot(&ws).unwrap()["wikiRenameToken"].clone();
    let start = body.find(old).unwrap();
    let plan = |store: &Store| json!({"token":token(store),"sources":[{"id":source,"revision":1,"links":["new/sub/plan"],"edits":[{"ordinal":0,"from":start,"to":start+old.len(),"expected":old,"replacement":new}]}]});
    let stale = plan(&store);
    mutation(
        &mut store,
        &ws,
        json!({"kind":"folderExpanded","id":folder,"expanded":false}),
    )
    .unwrap();
    let rename = |p: Value| json!({"kind":"folder","id":folder,"name":"New","wikiRename":p});
    assert!(matches!(
        mutation(&mut store, &ws, rename(stale)),
        Err(Error::Conflict)
    ));
    let invalid =
        json!({"kind":"moveFolder","id":folder,"parentId":nested,"wikiRename":plan(&store)});
    assert!(mutation(&mut store, &ws, invalid).is_err());
    assert_eq!(store.note_export(&ws, &source).unwrap().1, body);
    assert_eq!(
        store
            .history(&ws, &source)
            .unwrap()
            .as_array()
            .unwrap()
            .len(),
        1
    );
    // A failed operation must not even modify the managed file or its reference.
    assert_eq!(store.attachment(&file.id).unwrap().filename, file.filename);
    let change = rename(plan(&store));
    mutation(&mut store, &ws, change).unwrap();
    drop(store);
    let store = Store::open(dir.path().to_owned()).unwrap();
    assert_eq!(
        store.note_export(&ws, &source).unwrap().1,
        body.replace(old, new)
    );
    assert_eq!(
        store.history_snapshot(&ws, &source, 1).unwrap()["markdown"],
        body
    );
    let state = store.snapshot(&ws).unwrap();
    let note = state["notes"]
        .as_array()
        .unwrap()
        .iter()
        .find(|row| row["id"] == source)
        .unwrap();
    assert_eq!(note["wikiBindings"], bindings);
    assert_eq!(note["checklist"][0]["id"], task);
    assert_eq!(note["checklist"], checklist);
    let attachment = store.attachment(&file.id).unwrap();
    assert_eq!(attachment.filename, file.filename);
    assert_eq!(
        fs::read(store.root.join("media").join(attachment.filename)).unwrap(),
        bytes
    );
    assert_eq!(
        store.history_snapshot(&ws, &source, 1).unwrap()["wikiBindings"],
        bindings
    );
    let destination = state["notes"]
        .as_array()
        .unwrap()
        .iter()
        .find(|row| row["id"] == target)
        .unwrap();
    assert_eq!(destination["folderId"], nested);
    assert_eq!(destination["revision"], 0);
    assert_eq!(note["taskEpoch"], 1);
    assert_eq!(note["revision"], 2);
    assert!(state["references"]
        .as_array()
        .unwrap()
        .iter()
        .any(|r| r["value"] == "new/sub/plan"));
    assert_eq!(store.search(&ws, "New").unwrap(), json!([source]));
}
