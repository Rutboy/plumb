//! Durable personal conversations. The renderer observes SQLite, never owns the request.
mod actions;
mod answer;
mod context;
mod documents;
pub(crate) mod files;
mod memory;
mod provider;
mod recordings;
mod sandbox;
pub(crate) mod speech_files;
mod structured_proof;
#[cfg(test)]
mod tests;
#[cfg(test)]
pub(crate) use tests::search_acceptance::stage4_search_acceptance;
mod web;

use super::{jobs::Profile, main_window, Error, Provider, Result, Service};
use crate::{store::work, AppState};
use rusqlite::{params, Connection, OptionalExtension};
use serde::Deserialize;
use serde_json::{json, Value};
use std::time::Duration;
use tauri::{AppHandle, Manager, WebviewWindow};
use uuid::Uuid;

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum Command {
    Prepare,
    Recovery {
        id: Uuid,
    },
    Followup {
        #[serde(default)]
        files: Vec<files::Key>,
        run: Uuid,
        id: Uuid,
        text: String,
    },
    Files {
        id: Option<Uuid>,
        action: files::Operation,
    },
    Policy {
        id: Uuid,
        mode: actions::Policy,
        epoch: i64,
    },
    Action {
        id: Uuid,
        revision: String,
        command: actions::Operation,
    },
    Projection {
        ticket: Uuid,
        value: Value,
    },
    Source {
        run: Uuid,
        index: usize,
    },
    Scope {
        id: Uuid,
        scope: String,
        revision: i64,
    },
    Memory {
        input: memory::Settings,
    },
    Preference,
    DismissWeb,
    Progress {
        id: Uuid,
    },
    Lookup {
        run: Uuid,
    },
    History {
        query: String,
        offset: usize,
    },
    Read {
        id: Option<Uuid>,
        before: Option<i64>,
    },
    Draft {
        id: Option<Uuid>,
        text: String,
    },
    Web {
        enabled: bool,
    },
    Rename {
        id: Uuid,
        title: String,
    },
    Delete {
        id: Uuid,
    },
    Stop {
        run: Uuid,
    },
    Send {
        id: Option<Uuid>,
        run: Uuid,
        after: Option<Uuid>,
        text: String,
        retry: bool,
        #[serde(default)]
        files: Vec<files::Key>,
        scope: String,
        revision: i64,
        zone: String,
        today: String,
        mode: actions::Policy,
        epoch: i64,
        web: bool,
    },
}

fn checked(s: &str, limit: usize) -> Result<()> {
    if s.contains('\0') || s.encode_utf16().count() > limit {
        Err(Error::InvalidRequest)
    } else {
        Ok(())
    }
}

fn title(text: &str) -> String {
    let compact = text.split_whitespace().collect::<Vec<_>>().join(" ");
    let mut left = 200;
    compact
        .chars()
        .take_while(|c| {
            left -= c.len_utf16() as i32;
            left >= 0
        })
        .collect()
}

fn enabled(db: &Connection) -> Result<bool> {
    Ok(db.query_row("SELECT web FROM chat_settings", [], |r| r.get(0))?)
}

fn rows(db: &Connection, id: &str, before: i64) -> Result<Vec<Value>> {
    page(db, id, before, 21)
}

fn page(db: &Connection, id: &str, before: i64, limit: i64) -> Result<Vec<Value>> {
    let mut stmt = db.prepare(
        "SELECT t.id,t.prompt,r.id,r.answer_id,r.answer,r.status,r.error,r.sources,r.rowid,r.web,(SELECT activity FROM chat_context WHERE run=r.id),EXISTS(SELECT 1 FROM chat_web_blocked WHERE run=r.id),
        EXISTS(SELECT 1 FROM chat_proofs WHERE run=r.id AND json_extract(proof,'$.calendarAccessNotice')=1)
        FROM chat_turns t JOIN chat_runs r ON r.turn=t.id
        WHERE t.conversation=? AND r.rowid<? ORDER BY r.rowid DESC LIMIT ?",
    )?;
    let records=stmt.query_map(params![id,before,limit],|r|{
        let (answer,sources)=web::stored(&r.get::<_,String>(4)?,&r.get::<_,String>(7)?);
        Ok(json!({"turn":r.get::<_,String>(0)?,"text":r.get::<_,String>(1)?,"run":r.get::<_,String>(2)?,
          "answerId":r.get::<_,String>(3)?,"answer":answer,"activity":r.get::<_,Option<String>>(10)?,"status":r.get::<_,String>(5)?,
          "error":r.get::<_,Option<String>>(6)?,"sources":sources,"cursor":r.get::<_,i64>(8)?,"web":r.get::<_,bool>(9)?,"webBlocked":r.get::<_,bool>(11)?,"calendarAccessNotice":r.get::<_,bool>(12)?}))
    })?;
    let mut list = records.collect::<rusqlite::Result<Vec<Value>>>()?;
    for row in &mut list {
        files::history(db, row)?;
        recordings::history(db, row)?;
        memory::readback(db, row)?;
        if row["status"] == "completed" {
            row["actions"] = json!(actions::list(
                db,
                row["run"].as_str().ok_or(Error::Storage)?
            )?)
        }
    }
    Ok(list)
}

fn active(db: &Connection, run: &str) -> Result<()> {
    if db
        .prepare(
            "SELECT 1 FROM chat_runs WHERE id=? AND status IN ('pending','searching','streaming')",
        )?
        .exists([run])?
    {
        Ok(())
    } else {
        Err(Error::Cancelled)
    }
}

fn finish(db: &Connection, run: &str, status: &str, error: Option<Error>) -> Result<()> {
    let tx = db.unchecked_transaction()?;
    active(&tx, run)?;
    if status == "stopped" {
        tx.execute("DELETE FROM chat_files WHERE generated=?", [run])?;
    }
    let code = json!(error);
    tx.execute(
        "UPDATE chat_runs SET status=?,error=? WHERE id=?",
        params![status, code.as_str(), run],
    )?;
    tx.execute(
        "UPDATE chat_receipts SET outcome='unknown' WHERE run=? AND outcome='submitted'",
        [run],
    )?;
    tx.execute(
        "UPDATE chat_stages SET state='unknown' WHERE run=? AND state='submitted'",
        [run],
    )?;
    tx.commit()?;
    Ok(())
}

fn change(db: &Connection, cmd: Command) -> Result<Value> {
    match cmd {
        Command::Memory { input } => return memory::settings(db, input),
        Command::Recovery { id } => {
            let cursor: Option<i64> = db
                .query_row(
                    "SELECT r.rowid FROM chat_runs r JOIN chat_turns t ON t.id=r.turn
               WHERE t.conversation=? AND r.status IN ('completed','failed','interrupted','stopped')
                 AND (EXISTS(SELECT 1 FROM chat_files WHERE media=1 AND turn=t.id)
                      OR EXISTS(SELECT 1 FROM chat_stages WHERE run=r.id))
               ORDER BY r.rowid DESC LIMIT 1",
                    [id.to_string()],
                    |r| r.get(0),
                )
                .optional()?;
            return match cursor {
                Some(cursor) => page(db, &id.to_string(), cursor.saturating_add(1), 1)?
                    .pop()
                    .ok_or(Error::Changed),
                None => Ok(Value::Null),
            };
        }
        Command::Followup {
            run,
            id,
            text,
            files,
        } => return recordings::append(db, run, id, &text, &files),
        Command::Action {
            id,
            revision,
            command,
        } => return actions::command(db, id, &revision, command),
        Command::Policy { id, mode, epoch } => {
            let tx = db.unchecked_transaction()?;
            actions::set(&tx, &id.to_string(), mode, epoch, None)?;
            tx.commit()?;
        }
        Command::Projection { .. } => return Err(Error::InvalidRequest),
        Command::Scope {
            id,
            scope,
            revision,
        } => {
            let tx = db.unchecked_transaction()?;
            if tx.prepare("SELECT 1 FROM chat_runs r JOIN chat_turns t ON t.id=r.turn WHERE t.conversation=? AND r.status IN ('pending','searching','streaming')")?.exists([id.to_string()])?{return Err(Error::Busy)}
            context::select(&tx, &id.to_string(), &scope, revision, true)?;
            tx.commit()?;
        }
        Command::Source { run, index } => {
            let (answer, raw): (String, String) = db.query_row(
                "SELECT answer,sources FROM chat_runs WHERE id=? AND status='completed'",
                [run.to_string()],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )?;
            let (_, sources) = web::stored(&answer, &raw);
            if let Some(s) = sources.get(index).filter(|v| v["kind"] == "memory") {
                return memory::source(db, &run.to_string(), s);
            }
            if let Some(s) = sources.get(index).filter(|v| v["kind"] == "document") {
                let id = replay(db, &run.to_string())?.ok_or(Error::Changed)?;
                let key = files::Key {
                    id: s["id"]
                        .as_str()
                        .ok_or(Error::Changed)?
                        .parse()
                        .map_err(|_| Error::Changed)?,
                    version: s["revision"].as_str().ok_or(Error::Changed)?.into(),
                };
                files::resolve(db, &id, &key)?;
                return Ok(json!({"file":key.id}));
            }
            let source = sources.get(index).ok_or(Error::Changed)?;
            context::check_workspace_source(db, &run.to_string(), source)?;
            if source["kind"] == "meeting" {
                return context::meeting_source(db, &run.to_string(), source);
            }
            return crate::store::work::resolve(db, source).map_err(|_| Error::Changed);
        }
        Command::DismissWeb => {
            db.execute("INSERT OR IGNORE INTO chat_web_dismissal(id) VALUES(1)", [])?;
        }
        Command::Preference => return Ok(json!(enabled(db)?)),
        Command::History { query, offset } => {
            checked(&query, 1000)?;
            let norm = |s: &str| s.trim().to_lowercase();
            let needle = norm(&query);
            let mut stmt = db.prepare(
                "SELECT id,title,updated FROM chat_conversations ORDER BY updated DESC,id DESC",
            )?;
            let mut list = Vec::new();
            let mut rows = stmt.query([])?;
            let mut skip = offset;
            while let Some(row) = rows.next()? {
                let title: String = row.get(1)?;
                if !norm(&title).contains(&needle) {
                    continue;
                }
                if skip > 0 {
                    skip -= 1;
                    continue;
                }
                list.push(json!({"id":row.get::<_,String>(0)?,"title":title,"updatedAt":row.get::<_,String>(2)?}));
                if list.len() > 30 {
                    break;
                }
            }
            return Ok(json!(list));
        }
        Command::Progress { id } => {
            return page(db, &id.to_string(), i64::MAX, 1)?
                .pop()
                .ok_or(Error::Changed);
        }
        Command::Read { id, before } => {
            let mut result = json!({"documents":files::draft(db,id)?,"web":enabled(db)?,"webDismissed":db.prepare("SELECT 1 FROM chat_web_dismissal")?.exists([])?,"rows":[],"draft":"","title":""});
            if let Some(id) = id {
                let id = id.to_string();
                let (title, draft): (String, String) = db
                    .query_row(
                        "SELECT title,draft FROM chat_conversations WHERE id=?",
                        [&id],
                        |r| Ok((r.get(0)?, r.get(1)?)),
                    )
                    .optional()?
                    .ok_or(Error::Changed)?;
                if let Some((scope, revision)) = context::current(db, &id)? {
                    result["scope"] = json!(scope);
                    result["revision"] = json!(revision);
                }
                let (mode, epoch) = actions::policy(db, &id)?;
                result["mode"] = json!(mode);
                result["epoch"] = json!(epoch);
                result["title"] = json!(title);
                result["draft"] = json!(draft);
                result["rows"] = json!(rows(db, &id, before.unwrap_or(i64::MAX))?);
            } else {
                result["draft"] =
                    json!(db.query_row("SELECT draft FROM chat_settings", [], |r| r
                        .get::<_, String>(0))?);
            }
            return Ok(result);
        }
        Command::Draft { id, text } => {
            checked(&text, 750_000)?;
            if let Some(id) = id {
                if db.execute(
                    "UPDATE chat_conversations SET draft=? WHERE id=?",
                    params![text, id.to_string()],
                )? != 1
                {
                    return Err(Error::Changed);
                }
            } else {
                db.execute("UPDATE chat_settings SET draft=?", [text])?;
            }
        }
        Command::Web { enabled } => {
            let tx = db.unchecked_transaction()?;
            tx.execute("UPDATE chat_settings SET web=?", [enabled])?;
            if !enabled {
                tx.execute("DELETE FROM chat_files WHERE generated IN (SELECT id FROM chat_runs WHERE web=1 AND status IN ('pending','searching','streaming'))",[])?;
                tx.execute("UPDATE chat_stages SET state='unknown' WHERE state='submitted' AND run IN (SELECT id FROM chat_runs WHERE web=1)",[])?;
                tx.execute("UPDATE chat_receipts SET outcome='unknown' WHERE outcome='submitted' AND run IN (SELECT id FROM chat_runs WHERE web=1)",[])?;
                tx.execute("UPDATE chat_runs SET status='stopped' WHERE web=1 AND status IN ('pending','streaming','searching')",[])?;
            }
            tx.commit()?;
        }
        Command::Rename { id, title } => {
            checked(title.trim(), 200)?;
            if title.trim().is_empty()||db.execute("UPDATE chat_conversations SET title=?,updated=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?",params![title.trim(),id.to_string()])?!=1{return Err(Error::Changed)}
        }
        Command::Delete { id } => {
            db.execute(
                "DELETE FROM chat_conversations WHERE id=?",
                [id.to_string()],
            )?;
        }
        Command::Stop { run } => finish(db, &run.to_string(), "stopped", None)?,
        Command::Lookup { run } => return Ok(json!(replay(db, &run.to_string())?)),
        Command::Files { .. } | Command::Prepare | Command::Send { .. } => {
            return Err(Error::InvalidRequest)
        }
    }
    Ok(Value::Null)
}

fn replay(db: &Connection, run: &str) -> Result<Option<String>> {
    Ok(db
        .query_row(
            "SELECT conversation FROM chat_runs r JOIN chat_turns t ON t.id=r.turn WHERE r.id=?",
            [run],
            |r| r.get(0),
        )
        .optional()?)
}

fn admit(db: &Connection, cmd: Command, provider: Provider) -> Result<String> {
    let Command::Send {
        id,
        run,
        after,
        text,
        retry,
        files,
        scope,
        revision,
        zone,
        today,
        mode,
        epoch,
        web,
    } = cmd
    else {
        return Err(Error::InvalidRequest);
    };
    let conversation = id.unwrap_or(run).to_string();
    let run = run.to_string();
    let tx = db.unchecked_transaction()?;
    if web != enabled(&tx)? {
        return Err(Error::Changed);
    }
    checked(&text, 100000)?;
    if !retry && files.is_empty() && id.is_some() && recordings::is_read_command(&text) {
        return Err(Error::InvalidRequest);
    }
    if text.trim().is_empty() && files.is_empty() && !retry {
        return Err(Error::InvalidRequest);
    }

    let now: String = tx.query_row("SELECT strftime('%Y-%m-%dT%H:%M:%fZ','now')", [], |r| {
        r.get(0)
    })?;
    if id.is_none() {
        if retry || after.is_some() {
            return Err(Error::Changed);
        }
        tx.execute(
            "INSERT INTO chat_conversations(id,title,updated) VALUES(?,?,?)",
            params![
                conversation,
                if text.trim().is_empty() {
                    title(
                        files::draft(&tx, id)?
                            .first()
                            .and_then(|r| r["name"].as_str())
                            .ok_or(Error::Changed)?,
                    )
                } else {
                    title(&text)
                },
                now
            ],
        )?;
        tx.execute("UPDATE chat_settings SET draft='' WHERE draft=?", [&text])?;
    }
    let previous = page(&tx, &conversation, i64::MAX, 1)?.into_iter().next();
    let last = previous.as_ref().unwrap_or(&Value::Null);
    if last["run"].as_str() != after.map(|s| s.to_string()).as_deref() {
        return Err(Error::Changed);
    }
    if matches!(
        last["status"].as_str(),
        Some("pending" | "streaming" | "searching")
    ) {
        return Err(Error::Busy);
    }
    let turn = if retry {
        if last["text"] != text
            || !matches!(
                last["status"].as_str(),
                Some("stopped" | "interrupted" | "failed")
            )
        {
            return Err(Error::Changed);
        }
        if text.trim().is_empty() && last["documents"] == json!([]) {
            return Err(Error::Changed);
        }
        last["turn"].as_str().ok_or(Error::Changed)?.to_owned()
    } else {
        let seq: i64 = tx.query_row(
            "SELECT count(*)+1 FROM chat_turns WHERE conversation=?",
            [&conversation],
            |r| r.get(0),
        )?;
        if seq > 101 {
            return Err(Error::ContextLimit);
        }
        let turn = Uuid::new_v4().to_string();
        tx.execute(
            "INSERT INTO chat_turns(id,conversation,seq,prompt) VALUES(?,?,?,?)",
            params![
                turn,
                conversation,
                seq,
                if text.is_empty() { " " } else { &text }
            ],
        )?;
        tx.execute(
            "UPDATE chat_conversations SET draft='' WHERE id=? AND draft=?",
            params![conversation, text],
        )?;
        turn
    };
    files::adopt(&tx, id, &conversation, &turn, &files, retry)?;
    tx.execute(
        "UPDATE chat_conversations SET updated=? WHERE id=?",
        params![now, conversation],
    )?;
    tx.execute(
        "INSERT INTO chat_runs(id,turn,answer_id,provider,web,status) VALUES(?,?,?,?,?,'pending')",
        params![
            run,
            turn,
            Uuid::new_v4().to_string(),
            provider.account(),
            web
        ],
    )?;
    let rev = context::select(&tx, &conversation, &scope, revision, false)?;
    actions::set(&tx, &conversation, mode, epoch, Some(&run))?;
    memory::admit(&tx, &run, retry)?;
    // An explicit retry is a new attempt on the same user turn. Preserve the
    // calendar meaning of that turn when the original attempt had a context.
    let (zone, today) = if retry {
        tx.query_row(
            "SELECT zone,today FROM chat_context WHERE run=?",
            [last["run"].as_str().ok_or(Error::Changed)?],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?
        .unwrap_or((zone, today))
    } else {
        (zone, today)
    };
    context::freeze(&tx, &run, &scope, rev, &zone, &today)?;
    tx.commit()?;
    Ok(conversation)
}

struct Run<'a> {
    store: &'a std::sync::Mutex<crate::store::Store>,
    service: &'a Service,
    #[cfg(test)]
    mock: Option<std::net::SocketAddr>,
    id: String,
    generation: u64,
    events: Option<tauri::ipc::Channel<Value>>,
    profile: Profile,
    speech_profile: Result<super::speech::SpeechProfile>,
}

impl Run<'_> {
    fn with_db<T>(&self, f: impl FnOnce(&Connection) -> Result<T>) -> Result<T> {
        let store = self.store.lock().map_err(|_| Error::Storage)?;
        f(&store.db)
    }

    // Configuration changes and publications have one linearization point.
    fn guarded<T>(&self, f: impl FnOnce(&Connection) -> Result<T>) -> Result<T> {
        let service = self.service;
        let state = service.0.lock().map_err(|_| Error::Credentials)?;
        if state.generation != self.generation {
            return Err(Error::Changed);
        }
        self.with_db(|db| {
            active(db, &self.id)?;
            if !db.prepare(
             "SELECT 1 FROM chat_runs r JOIN chat_turns t ON t.id=r.turn
              JOIN chat_context c ON c.run=r.id JOIN chat_scope s ON s.conversation=t.conversation
              WHERE r.id=? AND c.revision=s.revision AND c.spaces=(
              SELECT json_group_array(id ORDER BY id) FROM workspaces WHERE s.scope='ALL_SPACES' OR id=s.scope)"
            )?.exists([&self.id])?{return Err(Error::Changed)}

            f(db)
        })
    }

    async fn execute(self) {
        let start = std::time::Instant::now();
        self.execute_timed(|until| tokio::time::sleep(until.saturating_sub(start.elapsed())))
            .await
    }

    async fn execute_timed<F: std::future::Future<Output = ()>>(
        self,
        wait: impl Fn(Duration) -> F,
    ) {
        let execution = async {
            let durable=self.guarded(|db|Ok(db.prepare("SELECT 1 FROM chat_runs r JOIN chat_turns t ON t.id=r.turn JOIN chat_files f ON f.owner=t.conversation WHERE r.id=? AND f.turn IS NOT NULL AND media=1")?.exists([&self.id])?))?;
            if !durable {
                return tokio::time::timeout(Duration::from_secs(120), provider::execute(&self))
                    .await
                    .map_err(|_| Error::Timeout)?;
            }
            // Keep the exact continuation (including encrypted reasoning) in this
            // worker. A slice boundary is never a cancellation or a paid retry.
            // Every submission and completed stage has its own SQLite checkpoint.
            let task = provider::execute(&self);
            tokio::pin!(task);
            for slice in 1..=36 {
                let until = Duration::from_secs(slice * 1200);
                tokio::select! {
                    result = &mut task => return result,
                    _ = wait(until) => {
                        self.guarded(|_| Ok(()))?;
                    }
                }
            }
            Err(Error::Timeout)
        };
        let monitor = async {
            loop {
                tokio::time::sleep(Duration::from_millis(150)).await;
                self.guarded(|_| Ok(()))?;
            }
        };
        let result = tokio::select! { result=execution=>result,result=monitor=>result };
        if let Some(channel) = &self.events {
            let _ = channel.send(json!({"kind":"done","run":self.id}));
        }
        if let Err(e) = result {
            let _ = self.with_db(|db| finish(db, &self.id, "failed", Some(e)));
        }
    }
}

#[tauri::command]
pub async fn speech_file(app: AppHandle, window: WebviewWindow, command: Value) -> Result<Value> {
    main_window(&window)?;
    let command = serde_json::from_value(command).map_err(|_| Error::InvalidRequest)?;
    tokio::task::spawn_blocking(move || speech_files::command(&app, command))
        .await
        .map_err(|_| Error::Storage)?
}

#[tauri::command]
pub async fn chat(
    app: AppHandle,
    window: WebviewWindow,
    command: Value,
    events: Option<tauri::ipc::JavaScriptChannelId>,
) -> Result<Value> {
    main_window(&window)?;
    let events = events.map(|v| v.channel_on(window.as_ref().clone()));
    let cmd: Command = serde_json::from_value(command).map_err(|_| Error::InvalidRequest)?;
    tokio::task::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let service = app.state::<Service>();
        if let Command::Files { id, action } = cmd {
            return files::command(&app, id, action);
        }
        if let Command::Projection { ticket, value } = cmd {
            let reply = service
                .0
                .lock()
                .map_err(|_| Error::Credentials)?
                .projections
                .remove(&ticket)
                .ok_or(Error::Changed)?;
            reply.send(value).map_err(|_| Error::Changed)?;
            return Ok(Value::Null);
        }
        if matches!(cmd, Command::Prepare) {
            let ticket = Uuid::new_v4();
            service
                .0
                .lock()
                .map_err(|_| Error::Credentials)?
                .chat_ticket = Some(ticket);
            return Ok(json!(ticket));
        }
        // A timeout may race a delayed IPC command. Lookup either observes the
        // committed run or retires its unconsumed ticket before reporting absence.
        if let Command::Lookup { run } = &cmd {
            let mut connection = service.0.lock().map_err(|_| Error::Credentials)?;
            if connection.chat_ticket == Some(*run) {
                connection.chat_ticket = None;
            }
            return change(&state.store().map_err(|_| Error::Storage)?.db, cmd);
        }
        let Command::Send { run, .. } = &cmd else {
            return change(&state.store().map_err(|_| Error::Storage)?.db, cmd);
        };
        let id = run.to_string();
        if let Some(conversation) = replay(&state.store().map_err(|_| Error::Storage)?.db, &id)? {
            return Ok(json!(conversation));
        }
        let profile = service.profile()?;
        let speech_profile = service.speech_profile();
        let (conversation, generation) = {
            let mut connection = service.0.lock().map_err(|_| Error::Credentials)?;
            let store = state.store().map_err(|_| Error::Storage)?;
            if let Some(conversation) = replay(&store.db, &id)? {
                return Ok(json!(conversation));
            }
            if connection.chat_ticket != Some(*run) {
                return Err(Error::Changed);
            }
            connection.chat_ticket = None;
            (
                admit(&store.db, cmd, profile.provider)?,
                connection.generation,
            )
        };
        tauri::async_runtime::spawn(async move {
            let state = app.state::<AppState>();
            let service = app.state::<Service>();
            if let Some(store) = state.store.get() {
                Run {
                    store,
                    service: &service,
                    id,
                    generation,
                    events,
                    profile,
                    speech_profile,
                    #[cfg(test)]
                    mock: None,
                }
                .execute()
                .await;
            }
        });
        Ok(json!(conversation))
    })
    .await
    .map_err(|_| Error::Storage)?
}
