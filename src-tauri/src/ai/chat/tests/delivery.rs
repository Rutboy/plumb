use super::*;
use std::sync::{mpsc, Arc, Mutex};

// The provider is local. Disconnect the recipient of the native completion
// notification and recover from disk without seeing the original response.
#[tokio::test]
async fn memory_commit_survives_lost_delivery_without_another_generation() {
    for profile in [Provider::OpenAI, Provider::OpenRouter] {
        let (dir, live) = library();
        let run = Uuid::new_v4();
        let mut cmd = send(run, false);
        let fact = "the exhibit title is Daybreak";
        if let Command::Send { text, scope, .. } = &mut cmd {
            *text = format!("Remember that {fact}.");
            *scope = workspace(&live.db);
        }
        let conversation = admit(&live.db, cmd, profile).unwrap();
        let service = attachments::configured(&dir, profile).await;
        let output = json!([{"type":"function_call","name":"memory","call_id":"first",
            "arguments":json!({"requestJson":json!({"action":"save","quote":fact,"finish":true}).to_string(),
                                "requestedChanges":[]}).to_string()}]);
        let (address, server) = scripted_server(profile, false, None, vec![output]);
        let store = Arc::new(Mutex::new(live));
        let producer = Arc::clone(&store);
        let (sender, receiver) = mpsc::channel::<Value>();
        drop(receiver);
        let (observer, observed) = mpsc::channel();
        let channel = tauri::ipc::Channel::new(move |message| {
            let tauri::ipc::InvokeResponseBody::Json(raw) = message else {
                panic!()
            };
            let event: Value = serde_json::from_str(&raw).unwrap();
            assert_eq!(event["kind"], "done");
            assert_eq!(event["run"], run.to_string());
            let guard = producer.lock().unwrap();
            assert!(guard.db.is_autocommit());
            let operation: String = guard.db.query_row(
               "SELECT o.id FROM memory_operations o JOIN memory_facts f ON f.id=o.fact
                WHERE o.run=? AND o.status='SUCCEEDED' AND o.code='SAVED' AND f.revision=o.revision AND f.body=?",
               params![run.to_string(),fact],|r|r.get(0)).unwrap();
            assert!(sender.send(event).is_err());
            observer.send(operation).unwrap();
            Err(tauri::Error::Io(std::io::ErrorKind::BrokenPipe.into()))
        });
        let generation = service.0.lock().unwrap().generation;
        Run {
            store: &store,
            service: &service,
            id: run.to_string(),
            profile: service.profile().unwrap(),
            speech_profile: service.speech_profile(),
            generation,
            mock: Some(address),
            events: Some(channel),
        }
        .execute()
        .await;
        let operation = observed.try_recv().unwrap();
        assert_eq!(server.join().unwrap().len(), 1);
        drop(store);
        let reopened = Store::open(dir.path().join("live")).unwrap();
        let db = &reopened.db;
        assert_eq!(change(db, Command::Lookup { run }).unwrap(), conversation);
        let response = change(
            db,
            Command::Read {
                id: Some(run),
                before: None,
            },
        )
        .unwrap();
        assert_eq!(response["rows"][0]["status"], "completed");
        assert!(!response["rows"][0]["answer"].as_str().unwrap().is_empty());

        let check = |same: bool| {
            let next = Uuid::new_v4();
            let prompt = "Check the last operation.";
            let mut cmd = if same {
                attachments::next_turn(run, run, next, prompt, false)
            } else {
                let mut cmd = send(next, false);
                if let Command::Send { text, .. } = &mut cmd {
                    *text = prompt.into();
                }
                cmd
            };
            if let Command::Send { scope, .. } = &mut cmd {
                *scope = workspace(db);
            }
            let owner = admit(db, cmd, profile).unwrap();
            let mut evidence = context::Evidence {
                conversation: owner,
                ..Default::default()
            };
            memory::start(
                db,
                &next.to_string(),
                prompt,
                &mut evidence,
                &mut json!({"input":[]}),
            )
            .unwrap();
            memory::handle(db,&mut evidence,&json!({"requestJson":json!({"action":"check","operationId":operation}).to_string()}),"recover").unwrap()
        };
        assert_eq!(check(false), json!({"status":"UNKNOWN"}));
        let receipt = check(true);
        assert_eq!(receipt["operationId"], operation);
        assert_eq!(receipt["status"], "SUCCEEDED");
        assert_eq!(receipt["code"], "SAVED");
        assert_eq!(receipt["revision"], 1);
        assert!(db
            .prepare("SELECT 1 FROM memory_facts WHERE id=? AND body=? AND revision=1")
            .unwrap()
            .exists(params![receipt["fact"].as_str().unwrap(), fact])
            .unwrap());
        for table in [
            "memory_facts",
            "memory_changes",
            "memory_operations",
            "chat_receipts",
        ] {
            let count: i64 = db
                .query_row(&format!("SELECT count(*) FROM {table}"), [], |r| r.get(0))
                .unwrap();
            assert_eq!(count, 1, "{table}");
        }
    }
}
