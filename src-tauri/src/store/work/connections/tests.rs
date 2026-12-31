use super::*;
use crate::store::Store;
use uuid::Uuid;

#[test]
fn editor_ordinals_ignore_code_escapes_images_and_keep_table_aliases() {
    let ctx = parser().unwrap();
    let body = r#"\[[escaped]] `[[inline]]` ![alt [[image]]](image.png)
~~~md
[[fenced]]
~~~

| heading |
| --- |
| [[A\|label]] |

[[2024-02-29|Leap day]] [[2023-02-29]] #tag https://example.org"#;
    let links = parse(&ctx, body).unwrap();
    assert_eq!(links.len(), 3);
    assert_eq!(links[0].ordinal, 0);
    assert_eq!(links[0].label, "label");
    assert_eq!(links[1].date.as_deref(), Some("2024-02-29"));
    assert_eq!(links[2].date, None);
}

#[test]
fn occurrences_preserve_source_direction_duplicate_titles_and_opaque_moves() {
    let dir = tempfile::tempdir().unwrap();
    let mut store = Store::open(dir.path().join("live")).unwrap();
    let ws = store.bootstrap("en").unwrap()["workspaces"][0]["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let uuid = || Uuid::new_v4().to_string();
    let (other, source, target, duplicate, journal) = (uuid(), uuid(), uuid(), uuid(), uuid());
    let mutate = |store: &mut Store, space: &str, v: Value| {
        store
            .mutate(space, serde_json::from_value(v).unwrap())
            .unwrap();
    };
    mutate(
        &mut store,
        &ws,
        json!({"kind":"workspace","id":other,"name":"Other"}),
    );
    for note in [&source, &target, &duplicate] {
        mutate(
            &mut store,
            &ws,
            json!({"kind":"createNote","id":note,"title":"Project"}),
        );
    }
    mutate(
        &mut store,
        &ws,
        json!({"kind":"createNote","id":journal,"day":"2024-02-29"}),
    );
    for (note, body, ids) in [
        (
            &source,
            "[[Project|First]] [[Project]] [[2024-02-29|Leap]] [[2025-01-01]] [[Lost]] [[Self]]",
            vec![(0, &target), (1, &target), (5, &source)],
        ),
        (&journal, "[[Project]] [[2024-02-29]]", vec![(0, &target)]),
    ] {
        let bindings = ids
            .into_iter()
            .map(|(ordinal, id)| json!({"kind":"WIKI","ordinal":ordinal,"targetId":id}))
            .collect::<Vec<_>>();
        mutate(
            &mut store,
            &ws,
            json!({"kind":"saveNote","id":note,"revision":0,"title":"Project","markdown":body,"tags":[],"links":["project"],"wikiBindings":bindings}),
        );
    }
    let scope = Scope {
        spaces: vec![ws.clone(), other.clone()],
        today: "2024-02-29".into(),
        zone: "UTC".into(),
    };
    let run = |store: &Store, a| {
        Query::parse(&store.db, &scope, "get_entity_connections", a)
            .unwrap()
            .run(&store.db)
    };
    let list = |store: &Store, id: &str, direction: &str| {
        run(store, json!({"noteId":id,"direction":direction})).unwrap()["items"]
            .as_array()
            .unwrap()
            .clone()
    };
    let before = store.db.total_changes();
    let outgoing = list(&store, &source, "outgoing");
    assert_eq!(outgoing.len(), 6);
    assert_eq!(outgoing[0]["connection"]["raw"], "[[Project|First]]");
    assert_eq!(outgoing[0]["connection"]["label"], "First");
    assert_eq!(outgoing[1]["connection"]["ordinal"], 1);
    assert_eq!(outgoing[2]["connection"]["type"], "DATE");
    assert_eq!(outgoing[2]["connection"]["target"]["id"], journal);
    for edge in &outgoing[3..5] {
        assert_eq!(edge["connection"]["resolved"], false);
        assert!(edge["connection"]["target"].is_null());
    }
    let incoming = list(&store, &target, "incoming");
    assert_eq!(incoming.len(), 3);
    assert!(incoming
        .iter()
        .all(|e| e["connection"]["direction"] == "incoming"
            && e["connection"]["target"]["id"] == target));
    assert_eq!(incoming.iter().filter(|e| e["id"] == source).count(), 2);
    assert!(list(&store, &duplicate, "incoming").is_empty());
    let days = run(
        &store,
        json!({"spaceId":ws,"day":"2024-02-29","direction":"both"}),
    )
    .unwrap();
    assert_eq!(days["items"].as_array().unwrap().len(), 4);
    assert_eq!(days["items"][0]["connection"]["direction"], "outgoing");
    assert_eq!(days["items"][2]["connection"]["direction"], "incoming");
    assert!(run(
        &store,
        json!({"spaceId":ws,"day":"2025-01-01","direction":"incoming"})
    )
    .is_err());
    let first = json!({"noteId":source,"direction":"outgoing","limit":1});
    let page = run(&store, first.clone()).unwrap();
    let second =
        json!({"cursor":page["nextCursor"],"noteId":source,"direction":"outgoing","limit":1});
    assert_eq!(
        run(&store, second.clone()).unwrap()["items"][0],
        outgoing[1]
    );
    assert_eq!(store.db.total_changes(), before);
    let folder = uuid();
    mutate(
        &mut store,
        &ws,
        json!({"kind":"folder","id":folder,"name":"Roadmap"}),
    );
    mutate(
        &mut store,
        &ws,
        json!({"kind":"moveNote","id":target,"folderId":folder}),
    );
    mutate(
        &mut store,
        &ws,
        json!({"kind":"folder","id":folder,"name":"Renamed"}),
    );
    mutate(
        &mut store,
        &ws,
        json!({"kind":"saveNote","revision":0,"id":target,"title":"New title","markdown":"","links":[],"tags":[]}),
    );
    let renamed = list(&store, &source, "outgoing");
    assert_eq!(renamed[0]["connection"]["target"]["title"], "New title");
    assert_eq!(renamed[1]["connection"]["target"]["id"], target);
    assert!(
        Query::parse(&store.db, &scope, "get_entity_connections", second)
            .and_then(|q| q.run(&store.db))
            .is_err()
    );
    mutate(
        &mut store,
        &ws,
        json!({"kind":"moveNote","id":target,"area":"archive"}),
    );
    assert!(list(&store, &source, "outgoing")[0]["connection"]["target"].is_null());
    mutate(
        &mut store,
        &ws,
        json!({"kind":"moveNote","id":target,"area":"notes"}),
    );
    for (from, to) in [(&ws, &other), (&other, &ws)] {
        mutate(
            &mut store,
            from,
            json!({"kind":"moveNote","id":target,"destination":to}),
        );
        let edges = list(&store, &source, "outgoing");
        if to == &other {
            assert_eq!(edges[0]["connection"]["resolved"], false);
            assert!(!json!(edges).to_string().contains(&target));
            assert!(list(&store, &target, "incoming").is_empty());
        } else {
            assert_eq!(edges[0]["connection"]["target"]["id"], target);
        }
    }
    mutate(&mut store, &ws, json!({"kind":"trashNote","id":target}));
    assert!(list(&store, &source, "outgoing")[0]["connection"]["target"].is_null());
    mutate(&mut store, &ws, json!({"kind":"restoreNote","id":target}));
    assert_eq!(
        list(&store, &source, "outgoing")[0]["connection"]["target"]["id"],
        target
    );
}
