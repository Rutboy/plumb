use super::*;
use tempfile::{tempdir, TempDir};
fn fixture(seconds: usize, summary: bool) -> (TempDir, Mutex<Store>, Command, String) {
    let dir = tempdir().unwrap();
    let mut store = Store::open(dir.path().join("live")).unwrap();
    let ws = store.bootstrap("en").unwrap()["workspaces"][0]["id"]
        .as_str()
        .unwrap()
        .to_string();
    let file = store
        .import_bytes("recording.wav", &decode::wav(&vec![0; seconds * 16000]))
        .unwrap();
    let note = Uuid::new_v4();
    let occ = Uuid::new_v4();
    let body = format!(
        "[Recording](/api/audio/{} \"kakdela-audio:{occ}\")",
        file.id
    );
    store
        .db
        .execute(
            "INSERT INTO notes(id,workspace_id,markdown,day) VALUES(?,?,?,'2026-01-03')",
            params![note.to_string(), ws, body],
        )
        .unwrap();
    let cmd = Command {
        target: Target {
            asset: file.id.parse().unwrap(),
            note,
            occurrence: Some(occ),
        },
        action: Action::Start,
        summary,
        run: None,
        accept_repeat_spend: None,
        proposed: None,
        expected_provider: None,
    };
    let first = change(&store.db, &cmd, Some(&profile())).unwrap();
    assert_eq!(change(&store.db, &cmd, Some(&profile())).unwrap(), first);
    (dir, Mutex::new(store), cmd, ws)
}
fn profile() -> Profile {
    Profile {
        provider: Provider::OpenAI,
        version: String::new(),
        key: Zeroizing::new("mock".into()),
    }
}
fn worker(store: &Mutex<Store>) -> Worker<'_> {
    let job = next(&store.lock().unwrap()).unwrap().unwrap();
    Worker { store, job }
}
#[test]
fn local_transcript_uses_an_independent_profile_and_resumes_without_repeat_spend() {
    let (dir, store, mut cmd, _) = fixture(61, true);
    let local = Admission {
        provider: "TINYASR",
        version: "pinned:ru",
    };
    let external = Admission {
        provider: "OPENROUTER",
        version: "cloud",
    };
    {
        let locked = store.lock().unwrap();
        locked.db.execute("DELETE FROM audio_jobs", []).unwrap();
        let jobs = change_with(&locked.db, &cmd, Ok(local), Ok(external)).unwrap();
        assert_eq!(jobs["summary"]["provider"], external.provider);
        assert_eq!(jobs["transcript"]["provider"], local.provider);
    }
    let first = worker(&store);
    let mut sends = 0;
    assert_eq!(
        first.process(|_| {
            first.dispatch()?;
            sends += 1;
            if sends == 1 {
                Ok("часть".into())
            } else {
                Err(Error::Timeout)
            }
        }),
        Err(Error::Timeout)
    );
    drop(store);
    let store = Mutex::new(Store::open(dir.path().join("live")).unwrap());
    {
        let locked = store.lock().unwrap();
        let checkpoint = state(&locked.db, &cmd.target, false).unwrap().unwrap();
        assert_eq!(checkpoint["status"], "paused");
        assert_eq!(checkpoint["result"], "часть");
        cmd.summary = false;
        cmd.action = Action::Resume;
        cmd.run = checkpoint["run"].as_str().map(str::to_owned);
        assert_eq!(
            change_with(&locked.db, &cmd, Ok(external), Ok(external)),
            Err(Error::Changed)
        );
        assert_eq!(
            change_with(
                &locked.db,
                &cmd,
                Ok(Admission {
                    version: "pinned:en",
                    ..local
                }),
                Ok(external)
            ),
            Err(Error::Changed)
        );
        cmd.expected_provider = Some("OPENAI".into());
        assert_eq!(
            change_with(&locked.db, &cmd, Ok(local), Err(Error::ProviderRequired)),
            Err(Error::Changed)
        );
        cmd.expected_provider = Some("TINYASR".into());
        change_with(&locked.db, &cmd, Ok(local), Err(Error::ProviderRequired)).unwrap();
    }
    let retry = worker(&store);
    let mut sends = 0;
    retry
        .process(|_| {
            retry.dispatch()?;
            sends += 1;
            Ok("готова".into())
        })
        .unwrap();
    assert_eq!(sends, 1);
    let locked = store.lock().unwrap();
    assert_eq!(
        state(&locked.db, &cmd.target, false).unwrap().unwrap()["result"],
        "часть готова"
    );
    assert!(next(&locked).unwrap().unwrap().summary);
}
#[test]
fn resume_uncertain_requires_explicit_consent_and_reuses_parts() {
    let (dir, store, mut cmd, _) = fixture(61, false);
    let runner = worker(&store);
    let mut calls = 0;
    let result = runner.process(|payload| {
        runner.dispatch()?;
        let Payload::Speech(wav) = payload else {
            panic!()
        };
        calls += 1;
        if calls == 1 {
            assert_eq!(wav.len(), 1920044);
            Ok("hello".into())
        } else {
            Err(Error::Timeout)
        }
    });
    assert_eq!(result, Err(Error::Timeout));
    // Lose the process before the attempt can acknowledge failure.
    drop(store);
    let store = Mutex::new(Store::open(dir.path().join("live")).unwrap());
    {
        let conn = &store.lock().unwrap().db;
        assert!(next_from(conn, "queued") == 0);
        let job = state(conn, &cmd.target, false).unwrap().unwrap();
        assert_eq!(job["status"], "uncertain");
        assert_eq!(job["result"], "hello");
        cmd.run = Some(job["run"].as_str().unwrap().to_string());
        cmd.action = Action::Resume;
        assert_eq!(change(conn, &cmd, Some(&profile())), Err(Error::Changed));
        cmd.accept_repeat_spend = Some(true);
        change(conn, &cmd, Some(&profile())).unwrap();
    }
    let runner = worker(&store);
    runner
        .process(|p| {
            let Payload::Speech(bytes) = p else { panic!() };
            assert_eq!(bytes.len(), 32044);
            runner.dispatch()?;
            calls += 1;
            Ok("again".into())
        })
        .unwrap();
    assert_eq!(calls, 3);
    let locked = store.lock().unwrap();
    let job = state(&locked.db, &cmd.target, false).unwrap().unwrap();
    assert_eq!(job["result"], "hello again");
    assert!(next(&locked).unwrap().is_none());
}
fn next_from(db: &Connection, status: &str) -> i64 {
    db.query_row(
        "SELECT count(*) FROM audio_jobs WHERE status=?",
        [status],
        |r| r.get(0),
    )
    .unwrap()
}

#[test]
fn past_audio_checkpoint_with_another_manifest_blocks_all_dispatches() {
    let (_directory, store, _, _) = fixture(1, false);
    let runner = worker(&store);
    let old_manifest = digest(b"older decoder manifest");
    store
        .lock()
        .unwrap()
        .db
        .execute(
            "INSERT INTO audio_stages VALUES(?,0,0,?,'saved transcription')",
            params![runner.job.id, old_manifest],
        )
        .unwrap();
    assert_eq!(
        runner.process(|_| panic!("the changed manifest must stop before provider dispatch")),
        Err(Error::Changed)
    );
    assert_eq!(
        runner.cached(0, 0, &old_manifest).unwrap().as_deref(),
        Some("saved transcription")
    );
}

#[test]
fn cancellation_and_restore_fence_every_late_response() {
    let (dir, store, mut cmd, _) = fixture(1, false);
    let runner = worker(&store);
    let backup = store.lock().unwrap().backup(dir.path()).unwrap();
    runner.dispatch().unwrap();
    cmd.action = Action::Cancel;
    cmd.run = Some(runner.job.run.clone());
    change(&store.lock().unwrap().db, &cmd, None).unwrap();
    assert_eq!(
        runner.publish(Some((0, 0, &"0".repeat(64))), "late"),
        Err(Error::Cancelled)
    );
    let mut locked = store.lock().unwrap();
    locked.restore(&backup).unwrap();
    assert!(next(&locked).unwrap().is_none());
    assert_eq!(next_from(&locked.db, "uncertain"), 1);
    drop(locked);
    assert_eq!(runner.dispatch(), Err(Error::Cancelled));
}

#[test]
fn hierarchical_summary_reuses_checkpoints_and_commits_once_at_new_position() {
    let (dir, store, mut cmd, ws) = fixture(1, true);
    let stt = worker(&store);
    stt.process(|_| {
        stt.dispatch()?;
        Ok("д".repeat(17999) + "😀 end")
    })
    .unwrap();
    let job = worker(&store);
    let mut calls = 0;
    assert_eq!(
        job.process(|payload| {
            let Payload::Summary(_, text, 4000) = payload else {
                panic!()
            };
            calls += 1;
            if calls == 2 {
                return Err(Error::Changed);
            }
            assert_eq!(text.len(), 35998);
            job.dispatch()?;
            Ok("one".into())
        }),
        Err(Error::Changed)
    );
    drop(store);
    let store = Mutex::new(Store::open(dir.path().join("live")).unwrap());
    let job = worker(&store);
    job.process(|payload| {
        job.dispatch()?;
        let Payload::Summary(_, text, limit) = payload else {
            panic!()
        };
        match limit {
            4000 => {
                assert_eq!(text, "😀 end");
                Ok("two".into())
            }
            240000 => {
                assert_eq!(text, "one\n\ntwo");
                Ok("**Summary**\n\nAnswer".into())
            }
            _ => panic!(),
        }
    })
    .unwrap();
    let mut locked = store.lock().unwrap();
    let id = cmd.target.note.to_string();
    let before = locked.note_export(&ws, &id).unwrap().1;
    let mutation = |revision: i64, body: String| {
        serde_json::from_value(json!({"kind":"saveNote","revision":revision,"id":id,"title":"","markdown":body,"links":[],"tags":[]})).unwrap()
    };
    let moved = format!("New text\n\n{before}\n\nTail");
    locked.mutate(&ws, mutation(0, moved.clone())).unwrap();
    let after = format!("New text\n\n{before}\n\n**Summary**\n\nAnswer\n\nTail");
    cmd.action = Action::Claim;
    cmd.run = Some(job.job.run.clone());
    cmd.proposed = Some("incorrect placement".into());
    assert_eq!(change(&locked.db, &cmd, None), Err(Error::Changed));
    cmd.proposed = Some(after.clone());
    let claim = change(&locked.db, &cmd, None).unwrap();
    let ticket = claim["summary"]["run"].as_str().unwrap();
    assert!(locked
        .save_summary(&ws, mutation(0, after.clone()), ticket)
        .is_err());
    assert!(locked
        .save_summary(
            &ws,
            mutation(1, format!("{moved}\n\n**Summary**\n\nAnswer")),
            ticket
        )
        .is_err());
    assert_eq!(next_from(&locked.db, "ready"), 1);
    for _ in 0..2 {
        assert_eq!(
            locked
                .save_summary(&ws, mutation(1, after.clone()), ticket)
                .unwrap(),
            2
        );
    }
    assert_eq!(next_from(&locked.db, "applied"), 1);
    assert_eq!(locked.note_export(&ws, &id).unwrap().1, after);
    assert!(next(&locked).unwrap().is_none());
    cmd.action = Action::Start;
    cmd.run = None;
    change(&locked.db, &cmd, Some(&profile())).unwrap();
    assert!(next(&locked).unwrap().is_none());
    cmd.run = Some(ticket.to_owned());
    let again = change(&locked.db, &cmd, Some(&profile())).unwrap();
    assert_ne!(again["summary"]["id"], claim["summary"]["id"]);
    assert_eq!(again["transcript"], claim["transcript"]);
    assert_eq!(
        change(&locked.db, &cmd, Some(&profile())),
        Err(Error::Changed)
    );
    assert_eq!(next_from(&locked.db, "queued"), 1);
    assert_eq!(next_from(&locked.db, "applied"), 1);
    assert!(next(&locked).unwrap().unwrap().summary);
}

#[test]
fn source_identity_and_nested_markdown() {
    let (_dir, store, cmd, _) = fixture(1, false);
    let t = cmd.target;
    let asset = t.asset.to_string();
    let occurrence = t.occurrence.unwrap().to_string();
    let block = format!("[a](/api/audio/{asset} \"kakdela-audio:{occurrence}\")");
    for body in [format!("> {block}"), format!("* {block}")] {
        assert!(block_end(&body, &asset, &occurrence, true).is_none());
        assert!(block_end(&body, &asset, &occurrence, false).is_some());
    }
    for body in [
        format!("{block}\n\n{block}"),
        format!("text {block}"),
        format!("~~~\n{block}\n~~~"),
        format!("{block} tail"),
    ] {
        assert!(block_end(&body, &asset, &occurrence, false).is_none());
    }
    let runner = worker(&store);
    store
        .lock()
        .unwrap()
        .db
        .execute("UPDATE notes SET markdown='removed'", [])
        .unwrap();
    assert_eq!(runner.dispatch(), Err(Error::Changed));
}

#[test]
fn post_submission_errors_are_never_replayed() {
    let (_dir, store, _, _) = fixture(1, false);
    let job = worker(&store);
    job.dispatch().unwrap();
    job.fail(Error::RateLimit).unwrap();
    let locked = store.lock().unwrap();
    assert_eq!(next_from(&locked.db, "uncertain"), 1);
    assert!(next(&locked).unwrap().is_none());
}

#[test]
fn cancel_during_preparation_and_confirmed_reset_only_remove_unfinished_work() {
    let (_dir, store, mut cmd, _) = fixture(1, true);
    let stt = worker(&store);
    let locked = store.lock().unwrap();
    cmd.action = Action::Cancel;
    cmd.summary = false;
    cmd.run = Some(stt.job.run.clone());
    let result = change(&locked.db, &cmd, None).unwrap();
    assert_eq!(result["transcript"]["status"], "paused");
    assert!(next(&locked).unwrap().is_none());
    cmd.action = Action::Reset;
    assert_eq!(change(&locked.db, &cmd, None), Err(Error::Changed));
    cmd.run = Some(result["transcript"]["run"].as_str().unwrap().to_string());
    assert_eq!(
        change(&locked.db, &cmd, None).unwrap(),
        json!({"summary":null,"transcript":null})
    );
    drop(locked);
    assert_eq!(stt.dispatch(), Err(Error::Cancelled));
}

#[test]
fn shared_transcript_and_summary_survive_backup_without_automatic_inference() {
    let (dir, store, cmd, _) = fixture(1, true);
    let stt = worker(&store);
    stt.process(|_| {
        stt.dispatch()?;
        Ok("transcript".into())
    })
    .unwrap();
    let summary = worker(&store);
    summary
        .process(|_| {
            summary.dispatch()?;
            Ok("**Summary**\n\nAnswer".into())
        })
        .unwrap();
    let backup = store.lock().unwrap().backup(dir.path()).unwrap();
    let mut restored = Store::open(dir.path().join("restore")).unwrap();
    restored.restore(&backup).unwrap();
    assert_eq!(
        state(&restored.db, &cmd.target, false).unwrap().unwrap()["result"],
        "transcript"
    );
    let saved = state(&restored.db, &cmd.target, true).unwrap().unwrap();
    assert_eq!(saved["result"], "**Summary**\n\nAnswer");
    assert_eq!(saved["error"], "RESTORED");
    assert!(next(&restored).unwrap().is_none());
    let other = Target {
        asset: cmd.target.asset,
        note: Uuid::new_v4(),
        occurrence: Some(Uuid::new_v4()),
    };
    assert_eq!(
        state(&restored.db, &other, false).unwrap().unwrap()["result"],
        "transcript"
    );
    assert!(state(&restored.db, &other, true).unwrap().is_none());
}

#[test]
fn legacy_transcription_never_edits_markdown_and_checks_source_on_resume() {
    let (_dir, store, mut cmd, _) = fixture(1, false);
    let db = &store.lock().unwrap().db;
    db.execute("DELETE FROM audio_jobs", []).unwrap();
    let original = format!("[Recording](/api/audio/{})\r\n", cmd.target.asset);
    db.execute("UPDATE notes SET markdown=?", [&original])
        .unwrap();
    cmd.target.occurrence = None;
    change(db, &cmd, Some(&profile())).unwrap();
    assert_eq!(
        db.query_row("SELECT markdown FROM notes", [], |row| row
            .get::<_, String>(0))
            .unwrap(),
        original
    );
    assert_eq!(
        block_end(
            &format!("inline {original}"),
            &cmd.target.asset.to_string(),
            "",
            false
        ),
        None
    );
}

#[test]
fn edit_after_unconfirmed_insertion_fences_another_claim() {
    let (_dir, store, mut cmd, _) = fixture(1, true);
    let stt = worker(&store);
    stt.process(|_| {
        stt.dispatch()?;
        Ok("transcript".into())
    })
    .unwrap();
    let summary = worker(&store);
    summary
        .process(|_| {
            summary.dispatch()?;
            Ok("Answer".into())
        })
        .unwrap();
    let locked = store.lock().unwrap();
    let body: String = locked
        .db
        .query_row("SELECT markdown FROM notes", [], |r| r.get(0))
        .unwrap();
    cmd.action = Action::Claim;
    cmd.run = Some(summary.job.run.clone());
    cmd.proposed = Some(format!("{body}\n\nAnswer\n\n"));
    let claim = change(&locked.db, &cmd, None).unwrap();
    cmd.run = Some(claim["summary"]["run"].as_str().unwrap().into());
    locked
        .db
        .execute("UPDATE notes SET markdown=markdown||' edited'", [])
        .unwrap();
    assert_eq!(
        state(&locked.db, &cmd.target, true).unwrap().unwrap()["error"],
        "COPY_ONLY"
    );
    assert_eq!(change(&locked.db, &cmd, None), Err(Error::Changed));
}

#[test]
fn repeating_a_ready_summary_keeps_the_old_copy_after_reset_and_reopen() {
    let (dir, store, mut cmd, _) = fixture(1, true);
    let stt = worker(&store);
    stt.process(|_| {
        stt.dispatch()?;
        Ok("transcript".into())
    })
    .unwrap();
    let first = worker(&store);
    first
        .process(|_| {
            first.dispatch()?;
            Ok("**Summary**\n\nOriginal".into())
        })
        .unwrap();
    cmd.run = Some(first.job.run);
    let store = store.into_inner().unwrap();
    let p = profile();
    let rerun = change(&store.db, &cmd, Some(&p)).unwrap();
    assert_eq!(rerun["previous"][0], "**Summary**\n\nOriginal");
    assert_eq!(rerun["transcript"]["result"], "transcript");
    assert_eq!(change(&store.db, &cmd, Some(&p)), Err(Error::Changed));
    cmd.action = Action::Cancel;
    cmd.run = Some(rerun["summary"]["run"].as_str().unwrap().to_string());
    let cancelled = change(&store.db, &cmd, None).unwrap();
    cmd.action = Action::Reset;
    cmd.run = Some(cancelled["summary"]["run"].as_str().unwrap().to_string());
    change(&store.db, &cmd, None).unwrap();
    drop(store);
    let store = Store::open(dir.path().join("live")).unwrap();
    cmd.action = Action::Read;
    let read = change(&store.db, &cmd, None).unwrap();
    assert!(read["summary"].is_null());
    assert_eq!(read["previous"], rerun["previous"]);
    assert!(next(&store).unwrap().is_none());
}
