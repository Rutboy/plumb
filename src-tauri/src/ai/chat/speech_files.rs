use super::{files, recordings, *};
use crate::ai::jobs::{self, digest};
use crate::ai::speech::{self, SpeechProfile};
use crate::store::Store;
use std::sync::Mutex;
use std::time::Instant;

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
enum Action {
    Read,
    Start,
    Resume,
    Cancel,
    Reset,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Command {
    owner: Option<Uuid>,
    id: Uuid,
    version: String,
    action: Action,
    run: Option<String>,
    accept_repeat_spend: Option<bool>,
    expected_provider: Option<String>,
}

const STALE: Error = Error::Changed;
const DB: Error = Error::Storage;
const MAX_PARTS: usize = 180;

#[derive(Debug)]
struct Job {
    file: String,
    version: String,
    provider: String,
    connection: String,
    run: String,
    status: String,
    error: Option<String>,
    total: i64,
    result: Option<String>,
}
impl Job {
    fn read(db: &Connection, file: &str) -> Result<Option<Self>> {
        let job = db
            .query_row(
                "SELECT file,version,provider,connection,run,status,error,total,result
             FROM chat_speech_jobs WHERE file=?",
                [file],
                |r| {
                    Ok(Self {
                        file: r.get(0)?,
                        version: r.get(1)?,
                        provider: r.get(2)?,
                        connection: r.get(3)?,
                        run: r.get(4)?,
                        status: r.get(5)?,
                        error: r.get(6)?,
                        total: r.get(7)?,
                        result: r.get(8)?,
                    })
                },
            )
            .optional()?;
        if job
            .as_ref()
            .is_some_and(|job| !(1..=MAX_PARTS as i64).contains(&job.total))
        {
            return Err(STALE);
        }
        Ok(job)
    }

    fn state(&self, db: &Connection) -> Result<Value> {
        let completed: i64 = db.query_row(
            "SELECT count(*) FROM chat_speech_parts WHERE file=?",
            [&self.file],
            |r| r.get(0),
        )?;
        let partial = if self.result.is_none()
            && completed > 0
            && matches!(self.status.as_str(), "paused" | "uncertain" | "failed")
        {
            db.query_row(
                "SELECT group_concat(text,' ' ORDER BY part)
                 FROM chat_speech_parts WHERE file=? AND text<>''",
                [&self.file],
                |r| r.get::<_, Option<String>>(0),
            )?
        } else {
            None
        };
        Ok(json!({
            "id":self.file,"run":self.run,"status":self.status,"provider":self.provider,
            "error":self.error,"total":self.total,"completed":completed,
            "result":self.result.as_ref().or(partial.as_ref())
        }))
    }

    fn matches(&self, profile: &SpeechProfile) -> bool {
        self.provider == profile.provider && self.connection == profile.version
    }

    fn current(&self, db: &Connection, status: &str) -> Result<()> {
        if !db
            .prepare("SELECT 1 FROM chat_speech_jobs WHERE file=? AND run=? AND status=?")?
            .exists(params![self.file, self.run, status])?
        {
            return Err(Error::Cancelled);
        }
        let owner = db.query_row(
            "SELECT owner FROM chat_files WHERE id=?",
            [&self.file],
            |r| r.get::<_, Option<String>>(0),
        )?;
        files::speech_binding(db, owner.as_deref(), &self.file, &self.version)?;
        Ok(())
    }

    fn fail(&self, db: &Connection, error: Error) -> Result<()> {
        db.execute(
            "UPDATE chat_speech_jobs
             SET status=CASE WHEN status='sending' AND provider<>'TINYASR' THEN 'uncertain' ELSE 'failed' END,error=?
             WHERE run=? AND status IN ('queued','sending')",
            params![serde_json::to_value(error).map_err(|_| DB)?.as_str(),self.run],
        )?;
        Ok(())
    }

    async fn wait_stopped(&self, store: &Mutex<Store>, status: &str) -> Result<String> {
        loop {
            tokio::time::sleep(Duration::from_millis(100)).await;
            self.current(&store.lock().map_err(|_| DB)?.db, status)?;
        }
    }
}

fn manifest(meta: &Value) -> Result<(Vec<String>, Option<String>)> {
    if meta["hasAudio"] == false {
        return Err(Error::NoAudio);
    }
    let hashes: Vec<String> = serde_json::from_value(meta["hashes"].clone()).map_err(|_| STALE)?;
    if hashes.is_empty() || hashes.len() > MAX_PARTS || !hashes.iter().all(|h| valid_hash(h)) {
        return Err(Error::Media);
    }
    let ext = match &meta["decoder"] {
        Value::Null => None,
        Value::String(decoder) if decoder == crate::audio_media::DECODER => {
            Some(meta["container"].as_str().ok_or(STALE)?.to_owned())
        }
        _ => return Err(STALE),
    };
    Ok((hashes, ext))
}

fn valid_hash(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
}

fn change(db: &Connection, cmd: Command, profile: Result<SpeechProfile>) -> Result<Value> {
    let file = cmd.id.to_string();
    let owner = cmd.owner.map(|id| id.to_string());
    let run = cmd.run;
    if run.as_ref().is_some_and(|id| id.parse::<Uuid>().is_err()) {
        return Err(Error::InvalidRequest);
    }
    let transaction = db.unchecked_transaction()?;
    // The attachment may move from its draft into history while a job runs.
    // Admission and reads always verify ownership using the new request.
    let meta = files::speech_binding(&transaction, owner.as_deref(), &file, &cmd.version)?;
    let previous = Job::read(&transaction, &file)?;
    if previous
        .as_ref()
        .is_some_and(|job| job.version != cmd.version)
    {
        return Err(STALE);
    }
    match cmd.action {
        Action::Read => {}
        Action::Start if previous.is_some() => {}
        Action::Start | Action::Resume => {
            let (hashes, _) = manifest(&meta)?;
            let profile = profile?;
            if cmd
                .expected_provider
                .as_deref()
                .is_some_and(|expected| expected != profile.provider)
            {
                return Err(STALE);
            }
            if matches!(cmd.action, Action::Start) {
                transaction.execute(
                    "INSERT INTO chat_speech_jobs(file,version,provider,connection,run,status,total)
                     VALUES(?,?,?,?,?,'queued',?)",
                    params![file,cmd.version,profile.provider,profile.version,Uuid::new_v4().to_string(),hashes.len() as i64],
                )?;
            } else {
                let job = previous.ok_or(STALE)?;
                if run.as_deref() != Some(job.run.as_str())
                    || job.total != hashes.len() as i64
                    || !matches!(job.status.as_str(), "paused" | "failed" | "uncertain")
                    || (job.status == "uncertain" && cmd.accept_repeat_spend != Some(true))
                    || job.provider != profile.provider
                    || (job.provider == "TINYASR" && job.connection != profile.version)
                {
                    return Err(STALE);
                }
                transaction.execute(
                    "UPDATE chat_speech_jobs SET run=?,connection=?,status='queued',error=NULL WHERE file=?",
                    params![Uuid::new_v4().to_string(),profile.version,file],
                )?;
            }
        }
        Action::Cancel => {
            if run.is_none() {
                return Err(Error::InvalidRequest);
            }
            transaction.execute(
                "UPDATE chat_speech_jobs
                 SET status=CASE WHEN status='sending' AND provider<>'TINYASR' THEN 'uncertain' ELSE 'paused' END,
                     run=?,error=NULL WHERE file=? AND run=? AND status IN ('queued','sending')",
                params![Uuid::new_v4().to_string(),file,run],
            )?;
        }
        Action::Reset => {
            if transaction.execute(
                "DELETE FROM chat_speech_jobs WHERE file=? AND run=? AND status IN ('paused','failed')",
                params![file,run],
            )? != 1 {
                return Err(STALE);
            }
            // A retained transcript can outlive the usual draft expiry. Reset
            // discards checkpoints and leaves the original in its draft.
            transaction.execute(
                "UPDATE chat_files SET created=unixepoch() WHERE id=? AND turn IS NULL
                 AND created<=unixepoch()-86400",
                [&file],
            )?;
        }
    }
    let state = Job::read(&transaction, &file)?
        .map(|job| job.state(&transaction))
        .transpose()?;
    transaction.commit()?;
    Ok(state.unwrap_or(Value::Null))
}

pub(super) fn command(app: &AppHandle, command: Command) -> Result<Value> {
    if command.version.len() != 131 {
        return Err(Error::InvalidRequest);
    }
    let admit = matches!(command.action, Action::Start | Action::Resume);
    let state = app.state::<AppState>();
    let profile = if admit {
        app.state::<Service>().speech_profile()
    } else {
        Err(Error::ProviderRequired)
    };
    let result = change(&state.store().map_err(|_| DB)?.db, command, profile)?;
    if admit {
        jobs::wake(app);
    }
    Ok(result)
}

pub(crate) fn queued(store: &Mutex<Store>, service: &Service) -> Result<bool> {
    let job =
        {
            let store = store.lock().map_err(|_| DB)?;
            let file: Option<String> = store.db.query_row(
            "SELECT file FROM chat_speech_jobs WHERE status='queued' ORDER BY rowid LIMIT 1", [],
            |r| r.get(0),
        ).optional()?;
            file.map(|file| Job::read(&store.db, &file))
                .transpose()?
                .flatten()
        };
    let Some(job) = job else { return Ok(false) };
    let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        tauri::async_runtime::block_on(process(store, service, &job))
    }))
    .unwrap_or(Err(Error::Media));
    if let Err(error) = result {
        job.fail(&store.lock().map_err(|_| DB)?.db, error)?;
    }
    Ok(true)
}

pub(super) fn confirmed(db: &Connection, file: &str, version: &str) -> Result<Option<String>> {
    let Some(job) = Job::read(db, file)? else {
        return Ok(None);
    };
    // A saved transcript belongs to the immutable attachment. Changing the
    // provider must never turn a summary into another audio upload. Resume
    // unfinished work in the file dialog with its original receipt and consent.
    if job.version != version || job.status != "done" {
        return Err(STALE);
    }
    Ok(job.result)
}

async fn process(store: &Mutex<Store>, service: &Service, job: &Job) -> Result<()> {
    let _slot = recordings::SLOT.acquire().await.map_err(|_| STALE)?;
    let profile = service.speech_profile()?;
    if !job.matches(&profile) {
        return Err(STALE);
    }
    let (meta, data) = {
        let guard = store.lock().map_err(|_| DB)?;
        job.current(&guard.db, "queued")?;
        let owner = guard.db.query_row(
            "SELECT owner FROM chat_files WHERE id=?",
            [&job.file],
            |r| r.get::<_, Option<String>>(0),
        )?;
        (
            files::speech_binding(&guard.db, owner.as_deref(), &job.file, &job.version)?,
            files::original(&guard.db, &job.file)?,
        )
    };
    let (hashes, ext) = manifest(&meta)?;
    if hashes.len() as i64 != job.total {
        return Err(STALE);
    }
    let (sender, mut receiver) = tokio::sync::mpsc::channel(1);
    let worker = tokio::task::spawn_blocking(move || {
        recordings::stream_parts(
            data,
            ext.as_deref(),
            || sender.is_closed(),
            |wav| sender.blocking_send(wav).map_err(|_| Error::Cancelled),
            Instant::now,
        )
    });
    let mut parts = Vec::with_capacity(hashes.len());
    let mut units = 0;
    for (index, hash) in hashes.iter().enumerate() {
        let part = index as i64;
        let next = tokio::select! {
            biased;
            result = job.wait_stopped(store,"queued") => return result.map(|_| ()),
            next = receiver.recv() => next,
        };
        let Some(wav) = next else {
            worker.await.map_err(|_| DB)??;
            return Err(STALE);
        };
        if digest(&wav) != *hash {
            return Err(STALE);
        }
        {
            let lock = store.lock().map_err(|_| DB)?;
            let db = &lock.db;
            job.current(db, "queued")?;
            if let Some((saved, text)) = db
                .query_row(
                    "SELECT digest,text FROM chat_speech_parts WHERE file=? AND part=?",
                    params![job.file, part],
                    |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
                )
                .optional()?
            {
                if saved != *hash {
                    return Err(STALE);
                }
                recordings::account_text(&mut units, &text)?;
                parts.push(text);
                continue;
            }
            let (step, legacy) = recordings::speech_step(&job.version, index, hash, &profile);
            if let Some(text) = recordings::cached_speech(db, &job.file, &step, &legacy, &profile)?
            {
                recordings::account_text(&mut units, &text)?;
                db.execute(
                    "INSERT INTO chat_speech_parts VALUES(?,?,?,?)",
                    params![job.file, part, hash, text],
                )?;
                parts.push(text);
                continue;
            }
            if profile.provider != "TINYASR" && db.prepare(
                "SELECT 1 FROM chat_stages WHERE file=? AND step LIKE 'stt:%' AND state<>'completed'",
            )?.exists([&job.file])? {
                return Err(STALE);
            }
            db.execute(
                "UPDATE chat_speech_jobs SET status='sending' WHERE run=?",
                [&job.run],
            )?;
        }
        let text = tokio::select! {
            biased;
            result = job.wait_stopped(store,"sending") => result,
            result = tokio::time::timeout(Duration::from_secs(180),speech::transcribe(service,&profile,wav)) =>
                result.unwrap_or(Err(Error::Timeout)),
        }?;
        recordings::account_text(&mut units, &text)?;
        {
            let lock = store.lock().map_err(|_| DB)?;
            let tx = lock.db.unchecked_transaction()?;
            job.current(&tx, "sending")?;
            tx.execute(
                "INSERT INTO chat_speech_parts VALUES(?,?,?,?)",
                params![job.file, part, hash, text],
            )?;
            tx.execute(
                "UPDATE chat_speech_jobs SET status='queued' WHERE run=?",
                [&job.run],
            )?;
            tx.commit()?;
        }
        parts.push(text);
    }
    if receiver.recv().await.is_some() {
        return Err(STALE);
    }
    worker.await.map_err(|_| DB)??;
    let text = parts
        .into_iter()
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join(" ");
    if text.is_empty() {
        return Err(if job.provider == "TINYASR" {
            Error::NoSpeech
        } else {
            Error::InvalidResponse
        });
    }
    let lock = store.lock().map_err(|_| DB)?;
    job.current(&lock.db, "queued")?;
    lock.db.execute(
        "UPDATE chat_speech_jobs SET status='done',result=? WHERE run=?",
        params![text, job.run],
    )?;
    Ok(())
}

pub(super) fn validate(db: &Connection) -> Result<()> {
    let mut statement = db.prepare(
        "SELECT j.file,f.owner FROM chat_speech_jobs j JOIN chat_files f ON j.file=f.id",
    )?;
    let mut rows = statement.query([])?;
    while let Some(row) = rows.next()? {
        let file: String = row.get(0)?;
        let owner: Option<String> = row.get(1)?;
        let job = Job::read(db, &file)?.ok_or(STALE)?;
        if job.run.parse::<Uuid>().is_err() {
            return Err(STALE);
        }
        let meta = files::speech_binding(db, owner.as_deref(), &file, &job.version)?;
        let (hashes, _) = manifest(&meta)?;
        if hashes.len() as i64 != job.total {
            return Err(STALE);
        }
        let mut query = db
            .prepare("SELECT part,digest,text FROM chat_speech_parts WHERE file=? ORDER BY part")?;
        let mut parts = query.query([&file])?;
        let mut index = 0;
        let mut units = 0;
        let mut text = vec![];
        while let Some(part) = parts.next()? {
            let hash: String = part.get(1)?;
            let value: String = part.get(2)?;
            if part.get::<_, i64>(0)? != index as i64 || hashes.get(index) != Some(&hash) {
                return Err(STALE);
            }
            index += 1;
            recordings::account_text(&mut units, &value)?;
            if !value.is_empty() {
                text.push(value);
            }
        }
        if let Some(result) = job.result {
            if index != hashes.len() || text.is_empty() || result != text.join(" ") {
                return Err(STALE);
            }
        }
    }
    Ok(())
}
#[cfg(test)]
mod tests {
    use super::*;
    use crate::ai::decode;

    #[test]
    fn standalone_checkpoints_keep_owner_manifest_and_local_recovery() {
        let (dir, store) = super::super::tests::library();
        let wav = decode::wav(&[1; 16_000]);
        let file = files::register(&store.db, None, "recording.wav", &wav).unwrap();
        let meta = recordings::inspect(wav, "wav", || true).unwrap();
        files::publish(&store.db, &file, &file, Ok(meta)).unwrap();
        let doc = files::draft(&store.db, None).unwrap().pop().unwrap();
        let version = doc["version"].as_str().unwrap();
        let command = |owner, action, run| Command {
            owner,
            id: file.parse().unwrap(),
            version: version.to_string(),
            action,
            run,
            accept_repeat_spend: None,
            expected_provider: Some("TINYASR".into()),
        };
        let initial = change(
            &store.db,
            command(None, Action::Read, None),
            Err(Error::ProviderRequired),
        )
        .unwrap();
        assert_eq!(initial, Value::Null);
        let fake_run = Uuid::new_v4().to_string();
        store
            .db
            .execute(
                "INSERT INTO chat_speech_jobs(file,version,provider,connection,run,status,total)
             VALUES(?,?,'TINYASR','pinned:ru',?,'sending',1)",
                params![file, version, fake_run],
            )
            .unwrap();
        let meta = files::speech_binding(&store.db, None, &file, version).unwrap();
        store
            .db
            .execute(
                "INSERT INTO chat_speech_parts VALUES(?,0,?,'Сохранённый текст')",
                params![file, meta["hashes"][0].as_str().unwrap()],
            )
            .unwrap();
        store
            .db
            .execute("UPDATE chat_files SET created=0 WHERE id=?", [&file])
            .unwrap();
        assert_eq!(
            change(
                &store.db,
                command(Some(Uuid::new_v4()), Action::Read, None),
                Err(Error::ProviderRequired)
            ),
            Err(STALE),
        );
        let backups = dir.path().join("backups");
        std::fs::create_dir(&backups).unwrap();
        let backup = store.backup(&backups).unwrap();
        let mut restored = Store::open(dir.path().join("restored")).unwrap();
        restored.restore(&backup).unwrap();
        drop(store);
        let reopened = Store::open(dir.path().join("live")).unwrap();
        for store in [restored, reopened] {
            let state = change(
                &store.db,
                command(None, Action::Read, None),
                Err(Error::ProviderRequired),
            )
            .unwrap();
            assert_eq!(state["status"], "paused");
            assert_eq!(state["provider"], "TINYASR");
            assert_eq!(state["result"], "Сохранённый текст");
            assert_eq!(state["completed"], 1);
            assert_eq!(confirmed(&store.db, &file, version), Err(STALE));
            let fresh_run = state["run"].as_str().unwrap().to_string();
            assert_ne!(fresh_run, fake_run);
            assert_eq!(
                change(
                    &store.db,
                    command(None, Action::Reset, Some(fake_run.clone())),
                    Err(Error::ProviderRequired)
                ),
                Err(STALE),
            );
            let reset = change(
                &store.db,
                command(None, Action::Reset, Some(fresh_run)),
                Err(Error::ProviderRequired),
            )
            .unwrap();
            assert_eq!(reset, Value::Null);
            assert!(files::original(&store.db, &file).is_ok());
            assert_eq!(files::draft(&store.db, None).unwrap().len(), 1);
        }
    }

    #[tokio::test]
    async fn incompatible_cloud_admission_and_uncertain_retry_are_rejected() {
        let (dir, store) = super::super::tests::library();
        let wav = decode::wav(&[1; 16_000]);
        let file = files::register(&store.db, None, "recording.wav", &wav).unwrap();
        let meta = recordings::inspect(wav, "wav", || true).unwrap();
        files::publish(&store.db, &file, &file, Ok(meta)).unwrap();
        let doc = files::draft(&store.db, None).unwrap().pop().unwrap();
        let version = doc["version"].as_str().unwrap().to_owned();
        let service = Service::fixture(dir.path());
        service
            .configure(Some(crate::ai::Change::Select {
                provider: Some(Provider::OpenAI),
            }))
            .await
            .unwrap();
        service
            .configure(Some(crate::ai::Change::Save {
                provider: Provider::OpenAI,
                key: "test".into(),
            }))
            .await
            .unwrap();
        service
            .change_speech(crate::ai::speech_settings::SpeechChange::Select {
                provider: Some(Provider::OpenAI.into()),
            })
            .unwrap();
        let command = |expected: &str, action, run, consent| Command {
            owner: None,
            id: file.parse().unwrap(),
            version: version.clone(),
            action,
            run,
            accept_repeat_spend: consent,
            expected_provider: Some(expected.into()),
        };
        assert_eq!(
            change(
                &store.db,
                command("TINYASR", Action::Start, None, None),
                service.speech_profile()
            ),
            Err(STALE),
        );
        let state = change(
            &store.db,
            command("OPENAI", Action::Start, None, None),
            service.speech_profile(),
        )
        .unwrap();
        assert_eq!(state["status"], "queued");
        let run = state["run"].as_str().unwrap();
        store
            .db
            .execute(
                "UPDATE chat_speech_jobs SET status='sending' WHERE run=?",
                [run],
            )
            .unwrap();
        let cancelled = change(
            &store.db,
            command("OPENAI", Action::Cancel, Some(run.to_owned()), None),
            Err(Error::ProviderRequired),
        )
        .unwrap();
        let ticket = cancelled["run"].as_str().unwrap().to_owned();
        assert_eq!(cancelled["status"], "uncertain");
        assert_eq!(
            change(
                &store.db,
                command("OPENAI", Action::Resume, Some(ticket.clone()), None),
                service.speech_profile()
            ),
            Err(STALE),
        );
        let resumed = change(
            &store.db,
            command("OPENAI", Action::Resume, Some(ticket), Some(true)),
            service.speech_profile(),
        )
        .unwrap();
        assert_eq!(resumed["status"], "queued");
    }
}
