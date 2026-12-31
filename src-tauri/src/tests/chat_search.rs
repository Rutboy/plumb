use super::*;
use crate::store::work::{Query, Scope};
use std::path::PathBuf;

// The Windows harness has verified the app's media_root, upgraded the seed
// and closed the app. No provider override is compiled into the product.
#[tokio::test]
#[ignore = "requires the isolated WebView2 --chat-search fixture"]
async fn desktop_chat_search() {
    let path = PathBuf::from(std::env::var_os("PLUMB_TEST_LIBRARY").unwrap());
    let root = path.canonicalize().unwrap();
    let scratch = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../.tooling")
        .canonicalize()
        .unwrap();
    assert!(root.starts_with(&scratch));
    assert_eq!(
        fs::read_to_string(root.join(".plumb-smoke-profile")).unwrap(),
        "Created for the local Plumb installed-app test.\n"
    );
    let seed: Value =
        serde_json::from_slice(&fs::read(root.join(".chat-search-seed")).unwrap()).unwrap();
    let space = seed["workspace"].as_str().unwrap();
    let temp = tempdir().unwrap();
    let mut store = Store::open(root.clone()).unwrap();
    let scope = Scope {
        spaces: vec![space.to_owned()],
        today: "2026-03-09".into(),
        zone: "America/Los_Angeles".into(),
    };
    let read = |store: &Store, args| {
        Query::parse(&store.db, &scope, "aggregate_entities", args)
            .unwrap()
            .run(&store.db)
            .unwrap()
    };
    let count = read(&store, json!({"entity":"note"}));
    assert_eq!(count["items"][0]["count"], 2);
    let known = read(&store, json!({"entity":"note","createdFrom":"2000-01-01"}));
    assert_eq!(known["accuracy"], "PARTIAL");
    assert_eq!(known["coverageLimit"], "UNKNOWN_DATES");
    assert!(known["items"][0]["count"].is_null());
    let backup = store.backup(temp.path()).unwrap();
    store
        .mutate(
            space,
            serde_json::from_value(json!({"kind":"trashNote","id":seed["id"]})).unwrap(),
        )
        .unwrap();
    assert_eq!(
        read(&store, json!({"entity":"note"}))["items"][0]["count"],
        1
    );
    store.restore(&backup).unwrap();
    assert_eq!(read(&store, json!({"entity":"note"})), count);
    assert_eq!(
        read(&store, json!({"entity":"note","createdFrom":"2000-01-01"})),
        known
    );
    println!("Restored schema 28: two regular notes, incomplete historical creation range");
    let report = crate::ai::chat::stage4_search_acceptance(store, temp.path()).await;
    assert_eq!(report.len(), 10);
    for row in &report {
        println!("Verified {}", row["scenario"]);
    }
    fs::write(
        root.join(".chat-search-report.json"),
        serde_json::to_vec_pretty(&report).unwrap(),
    )
    .unwrap();
}
