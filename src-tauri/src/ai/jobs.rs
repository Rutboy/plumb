//! Single consumer. SQLite is the queue, the channel is only a wake-up.
use super::{
    decode, main_window, response, speech, transport, Error, Operation, Provider, Result, Service,
};
use crate::{media, store::Store, AppState};
use rusqlite::{params, Connection, OptionalExtension};
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    cell::Cell,
    path::PathBuf,
    sync::{mpsc, Mutex, MutexGuard},
    time::{Duration, Instant},
};
use tauri::{AppHandle, Manager, WebviewWindow};
use uuid::Uuid;
use zeroize::Zeroizing;
const DB: Error = Error::Storage;
pub(super) const MAX_TRANSCRIPT: usize = 750_000;
impl From<rusqlite::Error> for Error {
    fn from(_: rusqlite::Error) -> Self {
        DB
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Target {
    asset: Uuid,
    note: Uuid,
    occurrence: Option<Uuid>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Action {
    Read,
    Claim,
    Start,
    Resume,
    Cancel,
    Reset,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Command {
    target: Target,
    action: Action,
    summary: bool,
    run: Option<String>,
    accept_repeat_spend: Option<bool>,
    proposed: Option<String>,
    expected_provider: Option<String>,
}

pub(super) struct Profile {
    pub(super) provider: Provider,
    pub(super) version: String,
    pub(super) key: Zeroizing<String>,
}
impl Service {
    pub(super) fn profile(&self) -> Result<Profile> {
        let state = self.0.lock().map_err(|_| Error::Credentials)?;
        let vault = &state.vault;
        let provider = vault.selected()?.ok_or(Error::ProviderRequired)?;
        let key = vault
            .read(provider.account())?
            .ok_or(Error::ProviderKeyRequired)?;
        if key.is_empty() || key.len() > 1200 || !key.bytes().all(|b| b.is_ascii_graphic()) {
            return Err(Error::Credentials);
        }
        let version = vault
            .read("audio-version")?
            .map(|s| s.to_string())
            .unwrap_or_default();
        Ok(Profile {
            provider,
            version,
            key,
        })
    }
}

fn source(db: &Connection, asset: &str, note: &str, occ: &str) -> Result<()> {
    let sql = "SELECT markdown FROM notes WHERE id=? AND deleted_at IS NULL AND area='notes'
               AND EXISTS(SELECT 1 FROM attachments WHERE id=? AND kind='audio')";
    let body: String = db
        .query_row(sql, [note, asset], |r| r.get(0))
        .optional()?
        .ok_or(Error::Changed)?;
    block_end(&body, asset, occ, false).ok_or(Error::Changed)?;
    Ok(())
}

pub(crate) fn block_end(body: &str, asset: &str, occ: &str, top_only: bool) -> Option<usize> {
    use pulldown_cmark::{Event, Options, Parser, Tag, TagEnd};
    let expected = format!("/api/audio/{asset}");
    let title = format!("kakdela-audio:{occ}");
    let mut depth = 0;
    let mut end = None;
    let mut previous = None;
    let mut events = Parser::new_ext(
        body,
        Options::ENABLE_GFM
            | Options::ENABLE_TABLES
            | Options::ENABLE_TASKLISTS
            | Options::ENABLE_STRIKETHROUGH,
    )
    .into_offset_iter()
    .peekable();
    while let Some((event, range)) = events.next() {
        match &event {
            Event::Start(Tag::Link {
                dest_url,
                title: label,
                ..
            }) if (occ.is_empty() && dest_url.as_ref() == expected)
                || (!occ.is_empty() && label.as_ref() == title) =>
            {
                // Imported blocks may have no occurrence title. STT only needs
                // the referenced immutable asset, even if it is used twice.
                if occ.is_empty() && !top_only {
                    if matches!(previous, Some(Event::Start(Tag::Paragraph | Tag::Item))) {
                        end = Some(range.end);
                    }
                    depth += 1;
                    previous = Some(event);
                    continue;
                }
                if end.is_some() || dest_url.as_ref() != expected || (top_only && depth != 1) {
                    return None;
                }
                if !matches!(previous, Some(Event::Start(Tag::Paragraph | Tag::Item))) {
                    return None;
                }
                end = Some(range.end);
                depth += 1;
            }
            Event::Start(_) => depth += 1,
            Event::End(TagEnd::Link) => {
                depth -= 1;
                if occ.is_empty() && end == Some(range.end) {
                    if matches!(
                        events.peek(),
                        Some((Event::End(TagEnd::Paragraph | TagEnd::Item), _))
                    ) {
                        return end;
                    }
                    end = None;
                }
                if end == Some(range.end)
                    && !matches!(
                        events.peek(),
                        Some((Event::End(TagEnd::Paragraph | TagEnd::Item), _))
                    )
                {
                    return None;
                }
            }
            Event::End(_) => depth -= 1,
            _ => {}
        }
        previous = Some(event);
    }
    end
}

pub(crate) fn matches_insertion(
    before: &str,
    asset: &str,
    occ: &str,
    result: &str,
    proposed: &str,
) -> bool {
    let Some(offset) = block_end(before, asset, occ, true) else {
        return false;
    };
    let (head, tail) = before.split_at(offset);
    let space = if tail.starts_with("\n\n") { "" } else { "\n\n" };
    !before.contains(result.trim())
        && proposed == format!("{head}\n\n{}{space}{tail}", result.trim())
}

fn state(db: &Connection, t: &Target, summary: bool) -> Result<Option<Value>> {
    let sql = "SELECT id,run,status,error,total,result,
                (SELECT count(*) FROM audio_stages WHERE job=j.id),provider
               FROM audio_jobs j WHERE superseded=0 AND asset=? AND summary=?
               AND (summary=0 OR (note=? AND occurrence=?))";
    let args = params![
        t.asset.to_string(),
        summary,
        t.note.to_string(),
        t.occurrence.map(|id| id.to_string())
    ];
    Ok(db
        .query_row(sql, args, |row| {
            let id: String = row.get(0)?;
            let status: String = row.get(2)?;
            let completed: i64 = row.get(6)?;
            let mut result: Option<String> = row.get(5)?;
            if !summary
                && result.is_none()
                && completed > 0
                && !matches!(status.as_str(), "queued" | "sending")
            {
                result = db.query_row(
                    "SELECT group_concat(text,' ' ORDER BY part) FROM audio_stages WHERE job=?",
                    [&id],
                    |r| r.get(0),
                )?;
            }
            Ok(json!({
                "id":id,"run":row.get::<_,String>(1)?,"status":status,
                "error":row.get::<_,Option<String>>(3)?,"total":row.get::<_,i64>(4)?,
                "result":result,"completed":completed,"provider":row.get::<_,String>(7)?
            }))
        })
        .optional()?)
}

#[derive(Clone, Copy)]
struct Admission<'a> {
    provider: &'static str,
    version: &'a str,
}

fn change_with(
    db: &Connection,
    cmd: &Command,
    speech: Result<Admission<'_>>,
    text: Result<Admission<'_>>,
) -> Result<Value> {
    let t = &cmd.target;
    let asset = t.asset.to_string();
    let note = t.note.to_string();
    let occ = t.occurrence.map(|id| id.to_string()).unwrap_or_default();
    let tx = db.unchecked_transaction()?;
    match cmd.action {
        Action::Read => {}
        Action::Claim => {
            source(&tx, &asset, &note, &occ)?;
            let (before,result):(String,String)=tx.query_row(
               "SELECT markdown,result FROM notes n JOIN audio_jobs j ON n.id=j.note
                WHERE j.run=? AND j.status='ready' AND j.note=? AND coalesce(error,'')<>'COPY_ONLY'",
                params![cmd.run,note],|r|Ok((r.get(0)?,r.get(1)?))).optional()?.ok_or(Error::Changed)?;
            let proposed = cmd.proposed.as_deref().ok_or(Error::InvalidRequest)?;
            if !matches_insertion(&before, &asset, &occ, &result, proposed) {
                return Err(Error::Changed);
            }
            if tx.execute(
                "UPDATE audio_jobs
                 SET run=?,error='REVIEW'
                 WHERE status='ready'
                 AND summary=1
                 AND note=?
                 AND asset=?
                 AND occurrence=?
                 AND run=?",
                params![Uuid::new_v4().to_string(), note, asset, occ, cmd.run],
            )? != 1
            {
                return Err(Error::Changed);
            }
        }
        Action::Reset => {
            // A reset never authorizes paid work or drops a completed result.
            let removed = tx.execute(
                "DELETE FROM audio_jobs WHERE run=? AND asset=? AND summary=?
               AND (summary=0 OR (note=? AND occurrence=?)) AND status IN ('failed','paused')",
                params![cmd.run, asset, cmd.summary, note, occ],
            )?;
            if removed != 1 {
                return Err(Error::Changed);
            }
            if !cmd.summary {
                tx.execute("DELETE FROM audio_jobs WHERE asset=? AND summary=1 AND status IN ('queued','paused')
                 AND NOT EXISTS(SELECT 1 FROM audio_stages WHERE job=audio_jobs.id)",[&asset])?;
            }
        }
        Action::Cancel => {
            let run = cmd.run.as_deref().ok_or(Error::InvalidRequest)?;
            tx.execute(
                "UPDATE audio_jobs
                 SET status=CASE WHEN status='sending' AND provider<>'TINYASR' THEN 'uncertain' ELSE 'paused' END,run=?
                 WHERE asset=?
                 AND run=?
                 AND summary=?
                 AND status IN ('queued','sending')",
                params![Uuid::new_v4().to_string(), asset, run, cmd.summary],
            )?;
        }
        Action::Start | Action::Resume => {
            if cmd.summary && occ.is_empty() {
                return Err(Error::InvalidRequest);
            }
            if !cmd.summary && state(&tx, t, false)?.is_none() {
                speech?;
            }
            source(&tx, &asset, &note, &occ)?;
            for summary in [false, true] {
                if summary && !cmd.summary {
                    break;
                }
                let current = state(&tx, t, summary)?;
                // Resuming a summary always uses the existing transcript job.
                if !summary
                    && cmd.summary
                    && matches!(cmd.action, Action::Resume)
                    && current.is_none()
                {
                    return Err(Error::Changed);
                }
                let admission = if summary { text } else { speech };
                // Only an explicit start against the exact completed ticket
                // can replace it. Replaying a start cannot purchase another run.
                if summary && matches!(cmd.action, Action::Start) && cmd.run.is_some() {
                    if tx.execute(
                        "UPDATE audio_jobs SET superseded=1,
                        error=CASE WHEN status='ready' THEN 'COPY_ONLY' ELSE error END
                        WHERE asset=? AND note=? AND occurrence=? AND run=? AND summary=1
                        AND superseded=0 AND status IN ('applied','ready')",
                        params![asset, note, occ, cmd.run],
                    )? != 1
                    {
                        return Err(Error::Changed);
                    }
                } else if let Some(job) = current {
                    if matches!(
                        job["status"].as_str(),
                        Some("uncertain" | "failed" | "paused")
                    ) {
                        // A stale click, an old receipt or a summary request cannot consent
                        // to another charge on an interrupted transcription.
                        if !matches!(cmd.action, Action::Resume)
                            || cmd.run.as_deref() != job["run"].as_str()
                            || summary != cmd.summary
                            || (job["status"] == "uncertain"
                                && cmd.accept_repeat_spend != Some(true))
                        {
                            return Err(Error::Changed);
                        }
                        let p = admission?;
                        let (provider, version): (String, String) = tx.query_row(
                            "SELECT provider,connection FROM audio_jobs WHERE id=?",
                            [job["id"].as_str()],
                            |r| Ok((r.get(0)?, r.get(1)?)),
                        )?;
                        if !summary
                            && (p.provider != provider
                                || (provider == "TINYASR" && p.version != version)
                                || cmd
                                    .expected_provider
                                    .as_deref()
                                    .is_some_and(|expected| expected != provider))
                        {
                            return Err(Error::Changed);
                        }
                        tx.execute(
                            "UPDATE audio_jobs
                             SET status='queued',run=?,note=?,occurrence=?,provider=?,connection=?,error=NULL
                             WHERE id=?",
                            params![Uuid::new_v4().to_string(),note,occ,p.provider,p.version,job["id"].as_str()],
                        )?;
                    }
                    continue;
                }
                if matches!(cmd.action, Action::Resume) {
                    return Err(Error::Changed);
                }
                let p = admission?;
                if !summary
                    && cmd
                        .expected_provider
                        .as_deref()
                        .is_some_and(|expected| expected != p.provider)
                {
                    return Err(Error::Changed);
                }
                tx.execute(
                    "INSERT INTO audio_jobs(id,asset,note,occurrence,summary,provider,connection,run,status)
                     VALUES(?,?,?,?,?,?,?,?,'queued')",
                    params![Uuid::new_v4().to_string(),asset,note,occ,summary,p.provider,p.version,Uuid::new_v4().to_string()],
                )?;
            }
        }
    }
    let mut result = json!({"transcript":state(&tx,t,false)?,"summary":state(&tx,t,true)?});
    // A previous summary can be the only copy when insertion was unsafe.
    let prior=tx.prepare("SELECT result FROM audio_jobs WHERE superseded=1 AND note=? AND asset=? AND occurrence=? ORDER BY rowid DESC")?
        .query_map(params![note,asset,occ],|row|row.get::<_,String>(0))?.collect::<rusqlite::Result<Vec<_>>>()?;
    if !prior.is_empty() {
        result["previous"] = json!(prior);
    }
    tx.commit()?;
    Ok(result)
}

#[cfg(test)]
fn change(db: &Connection, cmd: &Command, profile: Option<&Profile>) -> Result<Value> {
    let admission = profile
        .map(|p| Admission {
            provider: p.provider.account(),
            version: &p.version,
        })
        .ok_or(Error::ProviderRequired);
    change_with(db, cmd, admission, admission)
}

#[tauri::command]
pub async fn audio_job(app: AppHandle, window: WebviewWindow, command: Command) -> Result<Value> {
    main_window(&window)?;
    tokio::task::spawn_blocking(move || {
        let admit = matches!(command.action, Action::Start | Action::Resume);
        let service = app.state::<Service>();
        let speech = if admit {
            service.speech_profile()
        } else {
            Err(Error::ProviderRequired)
        };
        let text = if admit && command.summary {
            service.profile()
        } else {
            Err(Error::ProviderRequired)
        };
        let response = change_with(
            &app.state::<AppState>().store().map_err(|_| DB)?.db,
            &command,
            speech
                .as_ref()
                .map(|p| Admission {
                    provider: p.provider,
                    version: &p.version,
                })
                .map_err(|e| *e),
            text.as_ref()
                .map(|p| Admission {
                    provider: p.provider.account(),
                    version: &p.version,
                })
                .map_err(|e| *e),
        )?;
        if admit {
            wake(&app)
        }
        Ok(response)
    })
    .await
    .map_err(|_| DB)?
}

struct Job {
    id: String,
    run: String,
    asset: String,
    note: String,
    occ: String,
    provider: String,
    version: String,
    summary: bool,
    file: PathBuf,
    size: u64,
    digest: Option<String>,
    russian: bool,
}
fn next(store: &Store) -> Result<Option<Job>> {
    let sql =
        "SELECT j.id,run,asset,note,occurrence,provider,connection,summary,filename,size,sha256,
                 coalesce((SELECT language='ru' FROM settings WHERE id=1),0)
               FROM audio_jobs j JOIN attachments a ON j.asset=a.id
               WHERE status='queued' AND (summary=0 OR EXISTS(
                 SELECT 1 FROM audio_jobs t WHERE t.asset=j.asset AND t.status='done'))
               ORDER BY j.rowid LIMIT 1";
    Ok(store
        .db
        .query_row(sql, [], |row| {
            Ok(Job {
                id: row.get(0)?,
                run: row.get(1)?,
                asset: row.get(2)?,
                note: row.get(3)?,
                occ: row.get(4)?,
                provider: row.get(5)?,
                version: row.get(6)?,
                summary: row.get(7)?,
                file: store.root.join("media").join(row.get::<_, String>(8)?),
                size: row.get::<_, i64>(9)? as u64,
                digest: row.get(10)?,
                russian: row.get(11)?,
            })
        })
        .optional()?)
}

pub fn wake(app: &AppHandle) {
    let state = app.state::<AppState>();
    let channel = state.audio.get_or_init(|| {
        let (tx, rx) = mpsc::sync_channel(1);
        let app = app.clone();
        std::thread::spawn(move || {
            let state = app.state::<AppState>();
            let Some(store) = state.store.get() else {
                return;
            };
            let service = app.state::<Service>();
            while rx.recv().is_ok() {
                loop {
                    let Ok(did_file) = super::chat::speech_files::queued(store, &service) else {
                        break;
                    };
                    let Ok(job) = lock(store).and_then(|s| next(&s)) else {
                        break;
                    };
                    let Some(job) = job else {
                        if did_file {
                            continue;
                        }
                        break;
                    };
                    let worker = Worker { job, store };
                    let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                        let profile = if worker.job.summary {
                            None
                        } else {
                            let profile = service.speech_profile()?;
                            if profile.provider != worker.job.provider
                                || profile.version != worker.job.version
                            {
                                return Err(Error::Changed);
                            }
                            Some(profile)
                        };
                        worker.process(|payload| worker.infer(&service, profile.as_ref(), payload))
                    }))
                    .unwrap_or(Err(Error::Media));
                    if let Err(e) = result {
                        if worker.fail(e).is_err() {
                            break;
                        }
                    }
                }
            }
        });
        tx
    });
    let _ = channel.try_send(());
}
fn lock(store: &Mutex<Store>) -> Result<MutexGuard<'_, Store>> {
    store.lock().map_err(|_| DB)
}
struct Worker<'a> {
    job: Job,
    store: &'a Mutex<Store>,
}
enum Payload<'a> {
    Speech(&'a [u8]),
    Summary(String, &'a str, usize),
}
impl Worker<'_> {
    fn current(&self, status: &str) -> Result<()> {
        if !lock(self.store)?
            .db
            .prepare("SELECT 1 FROM audio_jobs WHERE run=? AND status=?")?
            .exists([&self.job.run, status])?
        {
            return Err(Error::Cancelled);
        }
        Ok(())
    }
    fn fail(&self, e: Error) -> Result<()> {
        let error = serde_json::to_value(e).map_err(|_| DB)?;
        lock(self.store)?.db.execute(
            "UPDATE audio_jobs
             SET status=CASE WHEN status='sending' AND provider<>'TINYASR' THEN 'uncertain' ELSE 'failed' END,error=?
             WHERE run=?
             AND status IN ('queued','sending')",
            params![error.as_str(), self.job.run],
        )?;
        Ok(())
    }
    fn dispatch(&self) -> Result<()> {
        let j = &self.job;
        let store = lock(self.store)?;
        source(&store.db, &j.asset, &j.note, &j.occ)?;
        if store.db.execute(
            "UPDATE audio_jobs SET status='sending' WHERE run=? AND status='queued'",
            [&j.run],
        )? != 1
        {
            return Err(Error::Cancelled);
        }
        Ok(())
    }
    fn infer(
        &self,
        service: &Service,
        speech_profile: Option<&speech::SpeechProfile>,
        payload: Payload,
    ) -> Result<String> {
        let (instruction, text, limit) = match payload {
            Payload::Speech(wav) => {
                let profile = speech_profile.ok_or(Error::Changed)?;
                service.check_speech(profile, None)?;
                self.dispatch()?;
                self.current("sending")?;
                return tauri::async_runtime::block_on(async {
                    tokio::select! {
                        biased;
                        stopped = self.wait_stopped() => stopped,
                        result = tokio::time::timeout(Duration::from_secs(180), speech::transcribe(service, profile, wav.to_vec())) =>
                            result.unwrap_or(Err(Error::Timeout)),
                    }
                });
            }
            Payload::Summary(instruction, text, limit) => (instruction, text, limit),
        };
        let generation = service.0.lock().map_err(|_| Error::Credentials)?.generation;
        let Profile {
            provider,
            version,
            key,
        } = service.profile()?;
        if provider.account() != self.job.provider || version != self.job.version {
            return Err(Error::Changed);
        }
        let body = transport::request(
            provider,
            Operation {
                id: Uuid::new_v4(),
                instruction,
                text: text.into(),
            },
        )?;
        let request = transport::editor_request(provider, &key, &body)?;
        self.dispatch()?;
        let current = service.profile()?;
        if current.version != version || current.provider != provider || *current.key != *key {
            return Err(Error::Changed);
        }
        self.current("sending")?;
        let execute = async {
            let out = infer_part(request, provider, &key, limit).await?;
            if limit == 0 {
                return Ok(out);
            }
            let label = if self.job.russian {
                "РљСЂР°С‚РєРѕРµ СЃРѕРґРµСЂР¶Р°РЅРёРµ"
            } else {
                "Summary"
            };
            Ok(format!("**{label}**\n\n{}", out.trim()))
        };
        tauri::async_runtime::block_on(async {
            let cancel = async {
                loop {
                    tokio::time::sleep(Duration::from_millis(300)).await;
                    self.current("sending")?;
                    if service.0.lock().map_err(|_| Error::Credentials)?.generation != generation {
                        return Err(Error::Changed);
                    }
                }
            };
            tokio::select! {
            result=tokio::time::timeout(Duration::from_secs(600),execute)=>result.unwrap_or(Err(Error::Timeout)),
            stopped=cancel=>stopped,
            }
        })
    }
    async fn wait_stopped(&self) -> Result<String> {
        loop {
            tokio::time::sleep(Duration::from_millis(100)).await;
            self.current("sending")?;
        }
    }

    fn cached(&self, level: usize, part: usize, digest: &str) -> Result<Option<String>> {
        let saved: Option<(String, String)> = lock(self.store)?
            .db
            .query_row(
                "SELECT digest,text FROM audio_stages WHERE job=? AND level=? AND part=?",
                params![self.job.id, level as i64, part as i64],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        match saved {
            Some((hash, text)) if hash == digest => Ok(Some(text)),
            Some(_) => Err(Error::Changed),
            None => Ok(None),
        }
    }
    fn publish(&self, stage: Option<(usize, usize, &str)>, text: &str) -> Result<()> {
        let j = &self.job;
        let store = lock(self.store)?;
        let tx = store.db.unchecked_transaction()?;
        if let Some((level, part, digest)) = stage {
            if tx.execute(
                "UPDATE audio_jobs SET status='queued' WHERE run=? AND status='sending'",
                [&j.run],
            )? != 1
            {
                return Err(Error::Cancelled);
            }
            tx.execute(
                "INSERT INTO audio_stages VALUES(?,?,?,?,?)",
                params![j.id, level as i64, part as i64, digest, text],
            )?;
        } else {
            let (before, after) = if j.summary {
                ("sending", "ready")
            } else {
                ("queued", "done")
            };
            if tx.execute(
                "UPDATE audio_jobs SET status=?,result=? WHERE run=? AND status=?",
                [after, text, &j.run, before],
            )? != 1
            {
                return Err(Error::Cancelled);
            }
        }
        tx.commit()?;
        Ok(())
    }
    fn process(&self, mut send: impl FnMut(Payload) -> Result<String>) -> Result<()> {
        let j = &self.job;
        let file = &j.file;
        let media_dir = lock(self.store)?.root.join("media");
        if file.parent() != Some(&media_dir) {
            return Err(Error::Media);
        }
        media::directory(&media_dir).map_err(|_| Error::Media)?;
        media::safe_filename(
            &j.asset,
            file.file_name()
                .and_then(|s| s.to_str())
                .ok_or(Error::Media)?,
        )
        .map_err(|_| Error::Media)?;
        let stamp = || -> Result<_> {
            media::directory(&media_dir).map_err(|_| Error::Media)?;
            let info = media::regular_file(file)
                .and_then(|f| Ok(f.metadata()?))
                .map_err(|_| Error::Media)?;
            Ok((info.len(), info.modified().map_err(|_| Error::Media)?))
        };
        let original = stamp()?;
        media::verify_file(file, j.size, j.digest.as_deref()).map_err(|_| Error::Media)?;
        let mut send = |payload: Payload| {
            if stamp()? != original {
                return Err(Error::Changed);
            }
            send(payload)
        };
        if j.summary {
            let mut input: String = lock(self.store)?.db.query_row(
                "SELECT result FROM audio_jobs WHERE asset=? AND status='done'",
                [&j.asset],
                |r| r.get(0),
            )?;
            if input.encode_utf16().count() > MAX_TRANSCRIPT {
                return Err(Error::ContextLimit);
            }
            for level in 0..5 {
                let chunks = split(&input);
                let mut results = Vec::new();
                for (index, chunk) in chunks.iter().enumerate() {
                    let mut instruction = include_str!("summary.txt").to_owned();
                    if chunks.len() == 1 {
                        if level > 0 {
                            instruction.push_str("\nР­С‚Рѕ РёС‚РѕРіРѕРІР°СЏ СЃРІРѕРґРєР° РґР»РёРЅРЅРѕР№ Р·Р°РїРёСЃРё. РћР±СЉРµРґРёРЅРё РїСЂРѕРјРµР¶СѓС‚РѕС‡РЅС‹Рµ СЃРІРѕРґРєРё РІ СЃРІСЏР·РЅС‹Р№ СЂРµР·СѓР»СЊС‚Р°С‚ Р±РµР· РїРѕРІС‚РѕСЂРѕРІ. РЎРѕС…СЂР°РЅРё РєРѕРЅРєСЂРµС‚РЅС‹Рµ СЂРµС€РµРЅРёСЏ Рё СЃР»РµРґСѓСЋС‰РёРµ С€Р°РіРё.")
                        }
                        let value = send(Payload::Summary(instruction, chunk, 240000))?;
                        return self.publish(None, &value);
                    }
                    instruction.push_str("\nР­С‚Рѕ С‡Р°СЃС‚СЊ РґР»РёРЅРЅРѕР№ Р·Р°РїРёСЃРё РёР»Рё РїСЂРѕРјРµР¶СѓС‚РѕС‡РЅС‹Рµ СЃРІРѕРґРєРё. РћС‚РІРµС‚ вЂ” РЅРµ Р±РѕР»РµРµ 3500 СЃРёРјРІРѕР»РѕРІ. РЎРѕС…СЂР°РЅРё РєРѕРЅРєСЂРµС‚РЅС‹Рµ СЂРµС€РµРЅРёСЏ Рё СЃР»РµРґСѓСЋС‰РёРµ С€Р°РіРё.");
                    let hash = digest(chunk.as_bytes());
                    let value = if let Some(value) = self.cached(level, index, &hash)? {
                        value
                    } else {
                        let value = send(Payload::Summary(instruction, chunk, 4000))?;
                        self.publish(Some((level, index, &hash)), &value)?;
                        value
                    };
                    results.push(value);
                }
                input = results.join("\n\n");
            }
            return Err(Error::ContextLimit);
        }
        let open = || media::regular_file(file).map_err(|_| Error::Media);
        let decode_budget = Duration::from_secs(720);
        let deadline = Cell::new(Instant::now() + decode_budget);
        let active = || {
            if Instant::now() >= deadline.get() {
                return Err(Error::Timeout);
            }
            self.current("queued")
        };
        // Preflight length and pin the segment sequence without staging audio.
        let is_webm = file.extension().is_some_and(|ext| ext == "webm");
        let (decoder, hashes) = decode::NoteDecoder::prepare(open, is_webm, active)?;
        let manifest = digest(hashes.concat());
        {
            let store = lock(self.store)?;
            if store.db.execute(
                "UPDATE audio_jobs
                 SET total=?
                 WHERE run=?
                 AND status='queued'
                 AND (total=0 OR total=?)
                 AND NOT EXISTS (
                    SELECT 1 FROM audio_stages WHERE job=? AND level=0 AND digest<>?
                 )",
                params![
                    hashes.len() as i64,
                    j.run,
                    hashes.len() as i64,
                    j.id,
                    manifest
                ],
            )? != 1
            {
                return Err(Error::Changed);
            }
        }
        let mut transcript = String::new();
        let mut part = 0;
        let mut units = 0;
        // Bound both local passes. Provider calls have their own timeouts.
        deadline.set(Instant::now() + decode_budget);
        decoder.decode(open()?, active, |wav| {
            active()?;
            let hash = digest(&wav);
            if hashes.get(part) != Some(&hash) {
                return Err(Error::Changed);
            }
            let value = if let Some(value) = self.cached(0, part, &manifest)? {
                value
            } else {
                let start = Instant::now();
                let value = send(Payload::Speech(&wav))?;
                deadline.set(deadline.get() + start.elapsed());
                self.publish(Some((0, part, &manifest)), &value)?;
                value
            };
            part += 1;
            if !value.is_empty() {
                if !transcript.is_empty() {
                    transcript.push(' ');
                    units += 1;
                }
                units += value.encode_utf16().count();
                if units > MAX_TRANSCRIPT {
                    return Err(Error::OutputLimit);
                }
                transcript.push_str(&value);
            }
            Ok(())
        })?;
        if part != hashes.len() {
            return Err(Error::InvalidResponse);
        }
        if transcript.is_empty() {
            return Err(if j.provider == "TINYASR" {
                Error::NoSpeech
            } else {
                Error::InvalidResponse
            });
        }
        self.publish(None, &transcript)
    }
}

pub(super) async fn infer_part(
    request: reqwest::RequestBuilder,
    provider: Provider,
    key: &str,
    limit: usize,
) -> Result<String> {
    if limit == 0 {
        return speech::submit(request, key).await;
    }
    let res = request.send().await.map_err(response::network_error)?;
    let status = res.status();
    if !status.is_success() {
        return Err(response::http_error(res, status.as_u16()).await);
    }
    let mut out = String::new();
    let mut units = 0;
    response::read(res, provider, key, &mut |part: &str| {
        units += part.encode_utf16().count();
        if units > limit {
            return Err(Error::OutputLimit);
        }
        out.push_str(part);
        Ok(())
    })
    .await?;
    if out.trim().is_empty() {
        return Err(Error::InvalidResponse);
    }

    Ok(out.trim().to_owned())
}
pub(super) fn split(text: &str) -> Vec<&str> {
    let mut chunks = vec![];
    let mut offset = 0;
    let mut units = 0;
    for (i, c) in text.char_indices() {
        if units + c.len_utf16() > 18000 {
            chunks.push(&text[offset..i]);
            offset = i;
            units = 0;
        }
        units += c.len_utf16();
    }
    chunks.push(&text[offset..]);
    chunks
}

pub(crate) fn digest(input: impl AsRef<[u8]>) -> String {
    use std::fmt::Write;
    Sha256::digest(input)
        .iter()
        .fold(String::with_capacity(64), |mut s, byte| {
            write!(&mut s, "{byte:02x}").unwrap();
            s
        })
}

#[tauri::command]
pub fn audio_recovery(
    window: WebviewWindow,
    state: tauri::State<AppState>,
    note: Uuid,
) -> Result<Vec<Value>> {
    main_window(&window)?;
    let store = state.store().map_err(|_| DB)?;
    let mut stmt = store.db.prepare(
        "SELECT asset,occurrence,status FROM audio_jobs WHERE note=? AND summary=1 AND superseded=0 AND status IN ('queued','sending','ready')",
    )?;
    let rows = stmt.query_map([note.to_string()], |r| {
        Ok(json!({
          "asset":r.get::<_,String>(0)?,
          "occurrence":r.get::<_,String>(1)?,
          "status":r.get::<_,String>(2)?
        }))
    })?;
    Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
}

#[cfg(test)]
mod tests;
