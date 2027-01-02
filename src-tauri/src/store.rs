use crate::model::{Error, EventInput, Mutation, Result, WikiBinding, WikiRenameSource};
use rusqlite::{params, Connection, OptionalExtension, Transaction, TransactionBehavior};
use serde_json::{json, Value};
use std::{collections::HashSet, fs, path::PathBuf, time::Duration};
use unicode_normalization::UnicodeNormalization;
use uuid::Uuid;

pub(crate) mod actions;
pub(crate) mod caldav;
pub(crate) mod ics;
pub(crate) mod ics_engine;
pub(crate) mod meetings;
pub(crate) mod storage;
pub(crate) mod subscriptions;
pub(crate) mod transfer;
pub(crate) mod tree;
pub(crate) mod work;
pub(crate) const INTERRUPT_CHAT: &str = "
    UPDATE memory_operations SET status='FAILED',code='NOT_COMMITTED' WHERE status='PENDING';
    DELETE FROM chat_files WHERE turn IS NULL AND generated IS NULL AND created<=unixepoch()-86400
      AND NOT EXISTS(SELECT 1 FROM chat_speech_jobs WHERE file=chat_files.id);
    UPDATE chat_files SET status='FAILED',error='INTERRUPTED' WHERE status='PROCESSING';
    UPDATE chat_stages SET state='unknown' WHERE state='submitted';
    UPDATE chat_runs SET status='interrupted' WHERE status IN ('pending','streaming','searching');
    UPDATE chat_receipts SET outcome='unknown' WHERE outcome='submitted';
    UPDATE chat_speech_jobs
       SET status=CASE WHEN provider='TINYASR' OR status='queued' THEN 'paused' ELSE 'uncertain' END,
           run=lower(hex(randomblob(16)))
       WHERE status IN ('queued','sending');";

pub const MIGRATIONS: &[&str] = &[
    include_str!("../migrations/001_initial.sql"),
    include_str!("../migrations/002_event_time.sql"),
    include_str!("../migrations/003_task_recurrence.sql"),
    include_str!("../migrations/004_wiki_bindings.sql"),
    include_str!("../migrations/005_folder_boards.sql"),
    include_str!("../migrations/006_meetings.sql"),
    include_str!("../migrations/007_checklist.sql"),
    include_str!("../migrations/008_meeting_series.sql"),
    include_str!("../migrations/009_meeting_folder.sql"),
    include_str!("../migrations/010_workspace_links.sql"),
    include_str!("../migrations/011_attachment_integrity.sql"),
    include_str!("../migrations/012_audio_jobs.sql"),
    include_str!("../migrations/013_chat.sql"),
    include_str!("../migrations/014_chat_context.sql"),
    include_str!("../migrations/015_chat_actions.sql"),
    include_str!("../migrations/016_chat_files.sql"),
    include_str!("../migrations/017_memory.sql"),
    include_str!("../migrations/018_chat_continuation.sql"),
    include_str!("../migrations/019_workspace_preferences.sql"),
    include_str!("../migrations/020_meeting_materials.sql"),
    include_str!("../migrations/021_calendar_import.sql"),
    include_str!("../migrations/022_calendar_subscriptions.sql"),
    include_str!("../migrations/023_calendar_accounts.sql"),
    include_str!("../migrations/024_calendar_access.sql"),
    include_str!("../migrations/025_calendar_writes.sql"),
    include_str!("../migrations/026_calendar_chat.sql"),
    include_str!("../migrations/027_note_imports.sql"),
    include_str!("../migrations/028_note_dates.sql"),
    include_str!("../migrations/029_transcription.sql"),
];
const HISTORY_PAGE_SIZE: usize = 50;

pub struct Store {
    pub(crate) root: PathBuf,
    pub(crate) db: Connection,
    pub(crate) storage: storage::Session,
}

impl Store {
    pub fn open(root: PathBuf) -> Result<Self> {
        fs::create_dir_all(&root)?;
        crate::media::directory(&root)?;
        let media = root.join("media");
        let path = root.join("plumb.sqlite3");
        let existing = path.symlink_metadata().is_ok() || path.try_exists()?;
        if existing {
            if crate::media::regular_file(&path)?.metadata()?.len() == 0 {
                return Err(Error::Database);
            }
        } else if media.try_exists()? || root.join("plumb.sqlite3-wal").try_exists()? {
            // A missing database beside managed files is not a first launch.
            return Err(Error::Database);
        }
        for name in [
            "plumb.sqlite3-wal",
            "plumb.sqlite3-shm",
            "plumb.sqlite3-journal",
        ] {
            let sidecar = root.join(name);
            if sidecar.symlink_metadata().is_ok() {
                crate::media::regular_file(&sidecar)?;
            }
        }
        if media.try_exists()? {
            crate::media::directory(&media)?;
        }
        if !existing {
            // Publish only after all migrations. A kill in migration 1 must
            // not make an empty file indistinguishable from a truncated DB.
            let stage = root.join(format!(".init-{}.partial", Uuid::new_v4()));
            let created = (|| -> Result<()> {
                let mut db = Connection::open(&stage)?;
                db.execute_batch("PRAGMA foreign_keys=ON; PRAGMA synchronous=FULL;")?;
                migrate(&mut db)?;
                drop(db);
                fs::rename(&stage, &path)?;
                Ok(())
            })();
            if created.is_err() {
                let _ = fs::remove_file(stage);
            }
            created?;
        }
        let mut db =
            Connection::open_with_flags(&path, rusqlite::OpenFlags::SQLITE_OPEN_READ_WRITE)?;
        db.busy_timeout(Duration::from_secs(5))?;
        let version: i64 = db.pragma_query_value(None, "user_version", |r| r.get(0))?;
        if !(1..=MIGRATIONS.len() as i64).contains(&version) {
            return Err(Error::Database);
        }
        db.execute_batch(
            "PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;",
        )?;
        if existing {
            check_database(&db, false)?;
            crate::media::validate_layout(&db, version as usize).map_err(|_| Error::Database)?;
            validate_workspaces(&db).map_err(|_| Error::Database)?;
        }
        migrate(&mut db)?;
        ics::sweep(&db)?;
        use rusqlite::functions::FunctionFlags;
        db.create_scalar_function(
            "floating_instant",
            2,
            FunctionFlags::SQLITE_UTF8
                | FunctionFlags::SQLITE_DETERMINISTIC
                | FunctionFlags::SQLITE_DIRECTONLY,
            |ctx| {
                let zone = ctx.get::<String>(0)?;
                let wall = ctx.get::<String>(1)?;
                ics_engine::resolve(&zone, &wall)
                    .map(|t| format!("{t:.3}"))
                    .ok_or(rusqlite::Error::InvalidQuery)
            },
        )?;
        db.execute_batch(INTERRUPT_CHAT)?;
        db.execute_batch(caldav::INTERRUPT)?;
        if !exists(&db, "SELECT EXISTS(SELECT 1 FROM settings WHERE id=1)", [])? {
            return Err(Error::Database);
        }
        db.execute(
            "UPDATE audio_jobs
             SET status=CASE WHEN provider='TINYASR' THEN 'paused' ELSE 'uncertain' END
             WHERE status='sending' OR (provider='TINYASR' AND status='queued')",
            [],
        )?;
        repair_search(&mut db)?;
        fs::create_dir_all(&media)?;
        crate::media::directory(&media)?;
        transfer::recover(&root, &db)?;
        let storage = storage::Session::open(&root, &db)?;
        Ok(Self { root, db, storage })
    }

    pub fn bootstrap(&mut self, language: &str) -> Result<Value> {
        let language = if language == "ru" { "ru" } else { "en" };
        let tx = self
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        tx.execute(
            "UPDATE settings SET language = ?1 WHERE language IS NULL",
            [language],
        )?;
        if !exists(&tx, "SELECT EXISTS(SELECT 1 FROM workspaces)", [])? {
            let id = Uuid::new_v4().to_string();
            let name = if language == "ru" {
                "Личное"
            } else {
                "Personal"
            };
            tx.execute("INSERT INTO workspaces VALUES (?1, ?2)", params![id, name])?;
            save_named(
                &tx,
                "calendars",
                &id,
                &Uuid::new_v4().to_string(),
                if language == "ru" {
                    "Встречи"
                } else {
                    "Meetings"
                },
            )?;
        }
        let workspaces = array(
            &tx,
            "SELECT json_object('id',id,'name',name) FROM workspaces ORDER BY rowid",
            [],
        )?;
        let system_workspace_id = system_workspace(&tx)?;
        let default_workspace_id: String = tx.query_row(
            "SELECT coalesce((
                SELECT w.id FROM workspace_preferences p
                JOIN workspaces w ON w.id=p.default_workspace_id WHERE p.id=1
            ), ?1)",
            [&system_workspace_id],
            |row| row.get(0),
        )?;
        let settings = tx.query_row("SELECT language, theme FROM settings WHERE id=1", [], |row| {
            Ok(json!({ "language": row.get::<_, String>(0)?, "theme": row.get::<_, String>(1)? }))
        })?;
        tx.commit()?;
        Ok(json!({
            "workspaces": workspaces,
            "settings": settings,
            "systemWorkspaceId": system_workspace_id,
            "defaultWorkspaceId": default_workspace_id,
        }))
    }

    pub fn snapshot(&self, workspace: &str) -> Result<Value> {
        let p = [workspace];
        let folders = self.folders(workspace)?;
        let meeting_folder = meeting_destination(&self.db, workspace)?;
        let notes = self.notes(workspace)?;
        let refs = array(&self.db, "SELECT json_object('noteId',r.note_id,'kind',r.kind,'value',r.value) FROM references_index r JOIN notes n ON n.id=r.note_id WHERE n.workspace_id=?1 AND n.deleted_at IS NULL ORDER BY r.value", p)?;
        let columns = array(&self.db,"SELECT json_object('id',c.id,'folderId',c.folder_id,'position',c.position,'name',c.name) FROM kanban_columns c JOIN folders f ON f.id=c.folder_id WHERE f.workspace_id=?1 ORDER BY c.position,c.id",p)?;
        let positions = array(&self.db,"SELECT json_object('id',p.note_id,'kanbanColumnId',p.column_id,'kanbanPosition',p.position) FROM card_positions p JOIN notes n ON n.id=p.note_id WHERE n.workspace_id=?1 ORDER BY p.position,p.note_id",p)?;
        let calendars=array(&self.db,"SELECT json_object('id',id,'name',name,'color',color,'description',description,
          'dav',json((SELECT json_object('provider',provider,'revision',revision,
          'writePhase',(SELECT w.phase FROM dav_writes w WHERE w.calendar_id=c.id ORDER BY w.rowid DESC LIMIT 1),
          'rights',json(iif(handle IS NULL,NULL,json_remove(capabilities,'$.timezone'))),'problem',coalesce(connection_problem,problem),'generation',generation,'fresh',json(iif(fresh,'true','false')),'lastSuccess',last_success) FROM visible_dav WHERE calendar_id=c.id)),
          'subscription',json((SELECT json_object('lastSuccess',last_success,'problem',problem) FROM ics_subscriptions WHERE calendar_id=c.id)),
          'spaceIds',json((SELECT json_group_array(s.workspace_id ORDER BY w.rowid) FROM calendar_spaces s JOIN workspaces w ON w.id=s.workspace_id WHERE s.calendar_id=c.id)))
          FROM calendars c WHERE (id NOT IN (SELECT calendar_id FROM dav_calendars) OR id IN (SELECT calendar_id FROM visible_dav)) AND id IN (SELECT calendar_id FROM calendar_spaces WHERE workspace_id=?1) ORDER BY rowid",p)?;
        let (series, slots) = meetings::schedule(&self.db, workspace)?;
        let meeting_notes = array(
            &self.db,
            "SELECT json_object('eventId',m.event_id,'noteId',m.note_id)
          FROM meeting_notes m JOIN active_events e ON e.id=m.event_id JOIN notes n ON n.id=m.note_id
          JOIN calendar_spaces c ON c.calendar_id=e.calendar_id AND c.workspace_id=n.workspace_id
          WHERE n.workspace_id=?1 AND n.deleted_at IS NULL ORDER BY m.rowid",
            p,
        )?;
        let mut events=array(&self.db,"SELECT json_object('id',id,'calendarId',calendar_id,'title',title,'start',start,'end',end,
          'allDay',json(iif(all_day,'true','false')),'location',location,'description',description,
          'readOnly',json(iif(calendar_id IN (SELECT calendar_id FROM external_calendars),'true','false')),
          'importKey',import_key,'details',json(details),'timeZone',time_zone,
          'davWrite',json((SELECT json_patch(json_extract(x.source_time,'$.dav'),json_object('etag',r.etag,'revision',v.revision,
            'update',v.capabilities->'$.update','delete',v.capabilities->'$.delete'))
            FROM ics_instances x JOIN dav_resources r USING(item_id) JOIN visible_dav v ON v.calendar_id=active_events.calendar_id
            WHERE x.event_id=active_events.id AND v.handle IS NOT NULL AND json_extract(x.source_time,'$.dav.etag')=r.etag)),
          'icsSeries',(SELECT item_id FROM ics_instances x JOIN ics_items i ON i.id=x.item_id WHERE x.event_id=active_events.id AND i.recurring),
          'sourceTime',json((SELECT source_time FROM ics_instances x WHERE x.event_id=active_events.id AND NOT moved)))
          FROM active_events WHERE calendar_id IN (SELECT calendar_id FROM calendar_spaces WHERE workspace_id=?1)
          ORDER BY start,id",p)?;
        // The scoped links above already exclude trash and are ordered by rowid.
        // Pick the first visible note once instead of rescanning notes for each event.
        let mut first = std::collections::HashMap::new();
        for link in &meeting_notes {
            if let Some(id) = link["eventId"].as_str() {
                first.entry(id).or_insert(&link["noteId"]);
            }
        }
        for event in &mut events {
            event["noteId"] = event["id"]
                .as_str()
                .and_then(|id| first.get(id).copied())
                .cloned()
                .unwrap_or(Value::Null);
        }
        let mut snapshot =
            json!({"meetingFolder":meeting_folder,"icsStamp":ics::stamp(&self.db,workspace)?});
        for (key, rows) in [
            ("columns", columns),
            ("positions", positions),
            ("folders", folders),
            ("notes", notes),
            ("references", refs),
            ("calendars", calendars),
            ("events", events),
            ("series", series),
            ("slots", slots),
            ("meetingNotes", meeting_notes),
        ] {
            snapshot[key] = Value::Array(rows);
        }
        Ok(snapshot)
    }

    pub fn snapshot_since(&self, workspace: &str, known: &str) -> Result<Value> {
        valid_id(workspace)?;
        // An empty journal day still needs a live destination workspace.
        if !exists(
            &self.db,
            "SELECT EXISTS(SELECT 1 FROM workspaces WHERE id=?1)",
            [workspace],
        )? {
            return Err(Error::Missing);
        }
        let token = format!("{workspace}:{}", change_token(&self.db)?);
        if known == token {
            return Ok(Value::Null);
        }
        let mut state = self.snapshot(workspace)?;
        state["snapshotToken"] = Value::String(token);
        Ok(state)
    }

    // A large import can make the first workspace read exceed the WebView's
    // JSON string limit. Read byte ranges under the same change token instead
    // of retaining a second library or an open transaction between IPC calls.
    pub fn snapshot_text(
        &self,
        workspace: &str,
        token: &str,
        ranges: Vec<(String, usize, usize)>,
    ) -> Result<Vec<u8>> {
        valid_id(workspace)?;
        if ranges.is_empty() || ranges.len() > 1024 {
            return Err(Error::Invalid);
        }
        let tx = self.db.unchecked_transaction()?;
        let current = format!("{workspace}:{}", change_token(&tx)?);
        if token != current {
            return Err(Error::Conflict);
        }
        let mut bytes = Vec::new();
        let mut query=tx.prepare_cached("SELECT substr(CAST(markdown AS BLOB), ?3, ?4) FROM notes WHERE workspace_id=?1 AND id=?2")?;
        for (id, offset, len) in ranges {
            valid_id(&id)?;
            if len == 0 || len > 1024 * 1024 - bytes.len() || offset >= i32::MAX as usize {
                return Err(Error::Invalid);
            }
            let part: Vec<u8> = query
                .query_row(params![workspace, id, offset as i64 + 1, len as i64], |r| {
                    r.get(0)
                })?;
            if part.len() != len {
                return Err(Error::Conflict);
            }
            bytes.extend_from_slice(&part);
        }
        drop(query);
        tx.commit()?;
        Ok(bytes)
    }

    pub fn wiki_rename_snapshot(&self, workspace: &str) -> Result<Value> {
        valid_id(workspace)?;
        let token = change_token(&self.db)?;
        let folders = self.folders(workspace)?;
        let notes = self.notes(workspace)?;
        Ok(json!({ "folders": folders, "notes": notes, "wikiRenameToken": token }))
    }

    fn folders(&self, workspace: &str) -> Result<Vec<Value>> {
        array(&self.db, "SELECT json_object('id',id,'name',name,'parentId',parent_id,'filter',filter,'area',area,'expanded',json(iif(coalesce(expanded,1),'true','false')),'viewMode',coalesce(view_mode,'LIST')) FROM folders LEFT JOIN folder_preferences ON folder_id=id WHERE workspace_id=?1 ORDER BY name", [workspace])
    }

    fn notes(&self, workspace: &str) -> Result<Vec<Value>> {
        array(&self.db, "SELECT json_object('id',id,'title',title,'markdown',markdown,'folderId',folder_id,'day',day,'revision',revision,'updatedAt',updated_at,'deletedAt',deleted_at,'area',area,'checklist',json(checklist),'taskEpoch',task_epoch,'wikiBindings',json(wiki_bindings),
        'audioEntryPending',json(iif(EXISTS(SELECT 1 FROM pending_audio_entries WHERE note_id=notes.id),'true','false'))) FROM notes WHERE workspace_id=?1 ORDER BY updated_at DESC, rowid DESC", [workspace])
    }

    pub fn search(&self, workspace: &str, query: &str) -> Result<Value> {
        let tokens: Vec<String> = query
            .split_whitespace()
            .take(24)
            .filter(|token| token.chars().any(char::is_alphanumeric))
            .map(|token| format!("\"{}\"*", token.replace('"', "\"\"")))
            .collect();
        if tokens.is_empty() {
            return Ok(json!([]));
        }
        Ok(json!(array(&self.db, "SELECT json_quote(n.id) FROM note_search s JOIN notes n ON n.id=s.id WHERE note_search MATCH ?1 AND n.workspace_id=?2 ORDER BY bm25(note_search,0.0,5.0,1.0),n.updated_at DESC", params![tokens.join(" AND "),workspace])?))
    }

    pub fn history(&self, workspace: &str, id: &str) -> Result<Value> {
        Ok(json!(array(&self.db, "SELECT json_object('revision',v.revision,'title',v.title,'markdown',v.markdown,'updatedAt',v.updated_at,'wikiBindings',json(v.wiki_bindings)) FROM note_versions v JOIN notes n ON n.id=v.note_id WHERE n.workspace_id=?1 AND n.id=?2 ORDER BY v.revision DESC", params![workspace,id])?))
    }

    pub fn history_page(&self, workspace: &str, id: &str, before: Option<i64>) -> Result<Value> {
        valid_id(workspace)?;
        valid_id(id)?;
        if before.is_some_and(|revision| revision < 0) {
            return Err(Error::Invalid);
        }
        let mut revisions = array(&self.db, "SELECT json_object('revision',v.revision,'updatedAt',v.updated_at) FROM note_versions v JOIN notes n ON n.id=v.note_id WHERE n.workspace_id=?1 AND n.id=?2 AND v.revision <= coalesce(?3 - 1, 9223372036854775807) ORDER BY v.revision DESC LIMIT ?4", params![workspace, id, before, HISTORY_PAGE_SIZE as i64 + 1])?;
        let next_cursor = if revisions.len() > HISTORY_PAGE_SIZE {
            revisions.truncate(HISTORY_PAGE_SIZE);
            revisions.last().and_then(|row| row["revision"].as_i64())
        } else {
            None
        };
        Ok(json!({ "revisions": revisions, "nextCursor": next_cursor }))
    }

    pub fn history_snapshot(&self, workspace: &str, id: &str, revision: i64) -> Result<Value> {
        valid_id(workspace)?;
        valid_id(id)?;
        if revision < 0 {
            return Err(Error::Invalid);
        }
        let snapshot: String = self.db.query_row(
            "SELECT json_object('revision',v.revision,'title',v.title,'markdown',v.markdown,'updatedAt',v.updated_at,'wikiBindings',json(v.wiki_bindings)) FROM note_versions v JOIN notes n ON n.id=v.note_id WHERE n.workspace_id=?1 AND n.id=?2 AND v.revision=?3",
            params![workspace, id, revision],
            |row| row.get(0),
        )?;
        serde_json::from_str(&snapshot).map_err(|_| Error::Database)
    }

    pub fn note_export(&self, workspace: &str, id: &str) -> Result<(String, String, bool)> {
        valid_id(workspace)?;
        valid_id(id)?;
        Ok(self.db.query_row(
            "SELECT coalesce(day,title),markdown,coalesce(language='ru',0) FROM notes,settings WHERE notes.workspace_id=?1 AND notes.id=?2 AND settings.id=1",
            params![workspace, id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )?)
    }

    // Commit the application receipt alongside history, projections and note.
    pub fn save_summary(
        &mut self,
        workspace: &str,
        mutation: Mutation,
        run: &str,
    ) -> Result<Value> {
        let Mutation::SaveNote { id, markdown, .. } = &mutation else {
            return Err(Error::Invalid);
        };
        let tx = self
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let sql = "SELECT markdown,asset,occurrence,result,status
                 FROM audio_jobs j JOIN notes n ON n.id=j.note
                 WHERE j.run=? AND n.id=? AND n.workspace_id=? AND j.summary=1
                   AND ((j.status='ready' AND j.error='REVIEW') OR j.status='applied')";
        let (before, asset, occ, result, status): (String, String, String, String, String) = tx
            .query_row(sql, params![run, id, workspace], |r| {
                Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?))
            })
            .optional()?
            .ok_or(Error::Conflict)?;
        if status == "applied" {
            if markdown != &before {
                return Err(Error::Conflict);
            }
        } else {
            if !crate::ai::jobs::matches_insertion(&before, &asset, &occ, &result, markdown) {
                return Err(Error::Conflict);
            }
            tx.execute(
                "UPDATE audio_jobs SET status='applied',error=NULL WHERE run=?",
                [run],
            )?;
        }
        let value = apply(&tx, workspace, mutation)?;
        tx.commit()?;
        Ok(value)
    }

    pub fn mutate(&mut self, workspace: &str, mutation: Mutation) -> Result<Value> {
        let tx = self
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let result = apply(&tx, workspace, mutation)?;
        #[cfg(test)]
        crate::tests::checkpoint("save-before");
        tx.commit()?;
        #[cfg(test)]
        crate::tests::checkpoint("save-after");
        Ok(result)
    }
}

pub(crate) fn check_database(db: &Connection, full: bool) -> Result<()> {
    let check = if full {
        "integrity_check"
    } else {
        "quick_check"
    };
    let result: String = db.pragma_query_value(None, check, |r| r.get(0))?;
    if result != "ok" || db.prepare("PRAGMA foreign_key_check")?.exists([])? {
        return Err(Error::Database);
    }
    Ok(())
}

fn repair_search(db: &mut Connection) -> Result<()> {
    // A rebuild can only project the remaining facts. Never mine history.
    let stale_memory="SELECT (SELECT count(*) FROM memory_search)<>(SELECT count(*) FROM memory_facts)
        OR EXISTS(SELECT rowid,body,attributes FROM memory_facts EXCEPT SELECT rowid,body,attributes FROM memory_search)";
    if exists(db, stale_memory, [])? {
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        tx.execute_batch("DELETE FROM memory_search;
            INSERT INTO memory_search(rowid,body,attributes) SELECT rowid,body,attributes FROM memory_facts;")?;
        tx.commit()?;
    }
    let divergent = "SELECT (SELECT count(*) FROM note_search)<>(SELECT count(*) FROM notes WHERE deleted_at IS NULL)
        OR EXISTS(SELECT id,title,markdown FROM notes WHERE deleted_at IS NULL EXCEPT SELECT id,title,markdown FROM note_search)";
    if exists(db, divergent, [])? {
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        tx.execute_batch(
            "DELETE FROM note_search;
            INSERT INTO note_search SELECT id,title,markdown FROM notes WHERE deleted_at IS NULL;",
        )?;
        tx.commit()?;
    }
    Ok(())
}

pub(crate) fn migrate(db: &mut Connection) -> Result<()> {
    let version: i64 = db.pragma_query_value(None, "user_version", |row| row.get(0))?;
    let version = usize::try_from(version).map_err(|_| Error::Database)?;
    if version > MIGRATIONS.len() {
        return Err(Error::Database);
    }
    for (index, sql) in MIGRATIONS.iter().enumerate().skip(version) {
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        tx.execute_batch(sql)?;
        tx.pragma_update(None, "user_version", (index + 1) as i64)?;
        #[cfg(test)]
        crate::tests::checkpoint("migration");
        tx.commit()?;
    }
    Ok(())
}

pub(crate) fn array(
    db: &Connection,
    sql: &str,
    params: impl rusqlite::Params,
) -> Result<Vec<Value>> {
    let mut statement = db.prepare(sql)?;
    let rows = statement.query_map(params, |row| row.get::<_, String>(0))?;
    rows.map(|row| serde_json::from_str(&row?).map_err(|_| Error::Database))
        .collect()
}

fn exists(db: &Connection, sql: &str, params: impl rusqlite::Params) -> Result<bool> {
    Ok(db.query_row(sql, params, |row| row.get(0))?)
}

fn system_workspace(db: &Connection) -> Result<String> {
    Ok(db.query_row(
        "SELECT id FROM workspaces ORDER BY rowid LIMIT 1",
        [],
        |row| row.get(0),
    )?)
}

pub(crate) fn valid_id(id: &str) -> Result<()> {
    if Uuid::parse_str(id).is_ok_and(|value| value.to_string() == id) {
        Ok(())
    } else {
        Err(Error::Invalid)
    }
}

// Keep the workspace boundary aligned with spaceIdSchema in src/lib/space.ts.
// UUID parsing alone also accepts non-RFC variants rejected by the router.
fn valid_workspace_id(id: &str) -> Result<()> {
    valid_id(id)?;
    if matches!(
        id,
        "00000000-0000-0000-0000-000000000000" | "ffffffff-ffff-ffff-ffff-ffffffffffff"
    ) || matches!(id.as_bytes()[14], b'1'..=b'8')
        && matches!(id.as_bytes()[19], b'8' | b'9' | b'a' | b'b')
    {
        return Ok(());
    }
    Err(Error::Invalid)
}

pub(crate) fn validate_workspaces(db: &Connection) -> Result<()> {
    let mut statement = db.prepare("SELECT id,name FROM workspaces")?;
    let mut rows = statement.query([])?;
    while let Some(row) = rows.next()? {
        valid_workspace_id(&row.get::<_, String>(0)?)?;
        name(&row.get::<_, String>(1)?)?;
    }
    Ok(())
}

fn name(value: &str) -> Result<&str> {
    let value = value.trim();
    if value.is_empty() || value.contains('\0') {
        Err(Error::Invalid)
    } else {
        Ok(value)
    }
}

// Keep ES String.trim and KakDela's spaceNameKey in the same order.
fn trim_workspace_name(value: &str) -> &str {
    value.trim_matches(|c| {
        matches!(
            c, '\u{0009}'..='\u{000d}' | '\u{0020}' | '\u{00a0}' | '\u{1680}'
                | '\u{2000}'..='\u{200a}' | '\u{2028}' | '\u{2029}' | '\u{202f}'
                | '\u{205f}' | '\u{3000}' | '\u{feff}'
        )
    })
}

fn workspace_name_key(value: &str) -> String {
    trim_workspace_name(value)
        .nfkc()
        .collect::<String>()
        .to_lowercase()
}

fn set_workspace_name(tx: &Transaction<'_>, id: &str, value: &str) -> Result<()> {
    valid_workspace_id(id)?;
    let value = trim_workspace_name(value);
    // Interactive UI validates its 100-unit limit. Portable imports already
    // support names up to 200 units and use this same storage path.
    if value.is_empty() || value.contains('\0') {
        return Err(Error::Invalid);
    }
    let previous: Option<String> = tx
        .query_row("SELECT name FROM workspaces WHERE id=?", [id], |r| r.get(0))
        .optional()?;
    // Keep an unchanged legacy name accessible even in a restored collision.
    if previous.as_deref() == Some(value) {
        return Ok(());
    }
    let key = workspace_name_key(value);
    let mut statement = tx.prepare("SELECT name FROM workspaces WHERE id<>?")?;
    for existing in statement.query_map([id], |row| row.get::<_, String>(0))? {
        if workspace_name_key(&existing?) == key {
            return Err(Error::SpaceNameConflict);
        }
    }
    tx.execute(
        "INSERT INTO workspaces VALUES (?1,?2) ON CONFLICT(id) DO UPDATE SET name=excluded.name",
        params![id, value],
    )?;
    Ok(())
}

pub(crate) fn serialize_wiki_bindings(
    tx: &Transaction<'_>,
    workspace: &str,
    source: &str,
    markdown: &str,
    mut bindings: Vec<WikiBinding>,
) -> Result<String> {
    let possible_occurrences = markdown.match_indices("[[").count();
    bindings.sort_by_key(|binding| binding.ordinal);
    let mut previous = None;
    let mut target = tx.prepare_cached("SELECT workspace_id,day FROM notes WHERE id=?1")?;
    for binding in &mut bindings {
        if binding.ordinal >= possible_occurrences || previous == Some(binding.ordinal) {
            return Err(Error::Invalid);
        }
        previous = Some(binding.ordinal);
        valid_id(&binding.target_id)?;
        let scope: Option<(String, Option<String>)> = target
            .query_row([&binding.target_id], |row| Ok((row.get(0)?, row.get(1)?)))
            .optional()?;
        // A missing destination may be a deleted note. Keep the opaque binding
        // so another note with its former title cannot take over the link.
        if let Some((target_workspace, day)) = scope {
            if day.is_some() {
                return Err(Error::Invalid);
            }
            if target_workspace != workspace {
                // A still-mounted editor can report the old ID after its target
                // moved. Only the exact previously bound source can retain it.
                binding.target_id = tx
                    .query_row(
                        "SELECT l.alias_id FROM moved_wiki_links l
                  JOIN notes n ON n.id=?1 JOIN json_each(n.wiki_bindings) b
                  WHERE l.target_id=?2 AND b.value->>'targetId'=l.alias_id",
                        params![source, binding.target_id],
                        |row| row.get(0),
                    )
                    .optional()?
                    .ok_or(Error::Invalid)?;
            }
        } else if let Some(local) = tx
            .query_row(
                "SELECT n.id FROM moved_wiki_links l JOIN notes n ON n.id=l.target_id
          WHERE l.alias_id=?1 AND n.workspace_id=?2",
                params![binding.target_id, workspace],
                |r| r.get::<_, String>(0),
            )
            .optional()?
        {
            binding.target_id = local;
        }
    }
    serde_json::to_string(&bindings).map_err(|_| Error::Invalid)
}

pub(crate) fn valid_day(db: &Connection, day: &str) -> Result<()> {
    let normalized: Option<String> =
        db.query_row("SELECT date(?1, '+0 days')", [day], |row| row.get(0))?;
    if day.len() == 10 && !day.starts_with("0000") && normalized.as_deref() == Some(day) {
        Ok(())
    } else {
        Err(Error::Invalid)
    }
}

fn change_token(db: &Connection) -> Result<String> {
    // total_changes detects writes by this Store. data_version detects writes by
    // another connection before the immediate transaction acquires the database.
    let version: i64 = db.pragma_query_value(None, "data_version", |row| row.get(0))?;
    Ok(format!("{}:{version}", db.total_changes()))
}

fn is_wiki_link(raw: &str) -> bool {
    let Some(body) = raw
        .strip_prefix("[[")
        .and_then(|raw| raw.strip_suffix("]]"))
    else {
        return false;
    };
    !body.is_empty()
        && !body.contains(['\n', '\r', '\0'])
        && !body.contains("[[")
        && !body.contains("]]")
}

fn apply_wiki_rename(
    tx: &Transaction<'_>,
    workspace: &str,
    targets: &HashSet<String>,
    exclude: Option<&str>,
    sources: &[WikiRenameSource],
) -> Result<()> {
    let mut ids = HashSet::new();
    for source in sources {
        valid_id(&source.id)?;
        if Some(source.id.as_str()) == exclude
            || source.edits.is_empty()
            || !ids.insert(source.id.clone())
        {
            return Err(Error::Invalid);
        }
        let (revision, current, bindings): (i64, String, String) = tx.query_row(
            "SELECT revision,markdown,wiki_bindings FROM notes WHERE workspace_id=?1 AND id=?2 AND deleted_at IS NULL AND area!='templates'",
            params![workspace, source.id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )?;
        if revision != source.revision {
            return Err(Error::Conflict);
        }
        let bindings: Vec<WikiBinding> =
            serde_json::from_str(&bindings).map_err(|_| Error::Database)?;
        let mut bound_ordinals: HashSet<usize> = bindings
            .into_iter()
            .filter(|binding| targets.contains(&binding.target_id))
            .map(|binding| binding.ordinal)
            .collect();
        let mut next = String::new();
        let mut cursor = 0;
        for edit in &source.edits {
            if edit.from < cursor
                || edit.from >= edit.to
                || current.get(edit.from..edit.to) != Some(edit.expected.as_str())
                || !is_wiki_link(&edit.expected)
                || !is_wiki_link(&edit.replacement)
                || !bound_ordinals.remove(&edit.ordinal)
            {
                return Err(Error::Invalid);
            }
            next.push_str(&current[cursor..edit.from]);
            next.push_str(&edit.replacement);
            cursor = edit.to;
        }
        next.push_str(&current[cursor..]);
        if next == current {
            continue;
        }
        capture_note_revision(tx, &source.id)?;
        tx.execute(
            "UPDATE notes SET markdown=?2,revision=revision+1,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'),
                modified_at=CASE WHEN day IS NULL THEN strftime('%Y-%m-%dT%H:%M:%fZ','now') END WHERE id=?1",
            params![source.id, next],
        )?;
        tx.execute(
            "DELETE FROM references_index WHERE note_id=?1 AND kind='wiki'",
            [&source.id],
        )?;
        let mut insert =
            tx.prepare_cached("INSERT OR IGNORE INTO references_index VALUES (?1,'wiki',?2)")?;
        for value in &source.links {
            insert.execute(params![source.id, name(value)?])?;
        }
    }
    Ok(())
}

fn capture_note_revision(tx: &Transaction<'_>, id: &str) -> Result<()> {
    tx.execute("INSERT INTO note_versions(note_id,revision,title,markdown,updated_at,wiki_bindings) SELECT id,revision,title,markdown,updated_at,wiki_bindings FROM notes WHERE id=?1", [id])?;
    Ok(())
}

fn changed(count: usize) -> Result<()> {
    if count == 0 {
        Err(Error::Missing)
    } else {
        Ok(())
    }
}

fn valid_folder(tx: &Transaction, workspace: &str, folder: Option<&str>) -> Result<()> {
    if let Some(id) = folder {
        if !exists(tx, "SELECT EXISTS(SELECT 1 FROM folders WHERE workspace_id=?1 AND id=?2 AND filter IS NULL)", params![workspace,id])? {
            return Err(Error::Invalid);
        }
    }
    Ok(())
}

fn meeting_destination(db: &Connection, ws: &str) -> Result<Option<String>> {
    Ok(db.query_row("SELECT f.id FROM folders f JOIN folder_preferences p ON f.id=p.folder_id WHERE f.workspace_id=?1 AND f.area='notes' AND f.filter IS NULL AND p.meeting_notes=1",[ws],|r|r.get(0)).optional()?)
}

pub(crate) fn valid_interval(db: &Connection, start: &str, end: &str, all_day: bool) -> Result<()> {
    if all_day {
        valid_day(db, start)?;
        valid_day(db, end)?;
        if end <= start {
            return Err(Error::Invalid);
        }
    } else if !exists(
        db,
        "SELECT coalesce(julianday(?2) >= julianday(?1),0)",
        [start, end],
    )? {
        return Err(Error::Invalid);
    }
    Ok(())
}

fn save_event(tx: &Transaction, workspace: &str, event: EventInput, importing: bool) -> Result<()> {
    valid_id(&event.id)?;
    if let Some(zone) = &event.time_zone {
        meetings::validate_zone(zone)?;
    }
    subscriptions::writable(tx, &event.calendar_id)?;
    subscriptions::editable(tx, &event.id)?;
    let owner = meetings::calendar_anchor(tx, workspace, &event.calendar_id)?;
    if importing && !event.all_day {
        meetings::instant(&event.start)?;
        meetings::instant(&event.end)?;
    }
    valid_interval(tx, &event.start, &event.end, event.all_day)?;
    if !importing
        && !event.all_day
        && meetings::instant(&event.end)? <= meetings::instant(&event.start)?
        && !(event.end == event.start
            && exists(
                tx,
                "SELECT EXISTS(SELECT 1 FROM events WHERE id=? AND start=? AND end=?)",
                params![event.id, event.start, event.end],
            )?)
    {
        return Err(Error::Invalid);
    }
    if let Some(key) = &event.import_key {
        if !importing
            && !exists(
                tx,
                "SELECT EXISTS(SELECT 1 FROM events WHERE id=? AND import_key=?)",
                params![event.id, key],
            )?
        {
            return Err(Error::Conflict);
        }
        if key.len() > 8192 {
            return Err(Error::Invalid);
        }
        if let Ok(value) = serde_json::from_str::<Value>(key) {
            if let Some(uid) = value[0].as_str() {
                if exists(tx,"SELECT EXISTS(SELECT 1 FROM ics_items i WHERE i.calendar_id=?1 AND i.uid=?2 AND NOT EXISTS(SELECT 1 FROM ics_instances x WHERE x.item_id=i.id AND x.event_id=?3 AND x.identity=?4))",params![event.calendar_id,uid,event.id,key])? {return Err(Error::Conflict)}
            }
        }
    }
    let details = event.details.unwrap_or_else(|| json!({}));
    if !details.is_object() || details.to_string().len() > 131072 {
        return Err(Error::Invalid);
    }
    let bindings = params![
        event.id,
        owner,
        event.calendar_id,
        name(&event.title)?,
        event.start,
        event.end,
        event.all_day,
        event.location,
        event.description,
        Option::<String>::None,
        event.import_key,
        details.to_string(),
        event.time_zone
    ];
    let insert = "INSERT INTO events VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,strftime('%Y-%m-%dT%H:%M:%fZ','now'),?12,?13)";
    if importing {
        if tx.execute(&format!("{insert} ON CONFLICT DO NOTHING"), bindings)? == 0 {
            return Ok(());
        }
    } else {
        if exists(
            tx,
            "SELECT EXISTS(SELECT 1 FROM events WHERE id=?1 AND import_key IS NOT ?2)",
            params![event.id, event.import_key],
        )? {
            return Err(Error::Conflict);
        }
        changed(tx.execute(
            &format!("{insert} ON CONFLICT(id) DO UPDATE SET calendar_id=excluded.calendar_id,title=excluded.title,start=excluded.start,end=excluded.end,all_day=excluded.all_day,location=excluded.location,description=excluded.description,note_id=excluded.note_id,updated_at=excluded.updated_at,details=excluded.details,time_zone=coalesce(excluded.time_zone,events.time_zone) WHERE events.workspace_id=excluded.workspace_id AND events.calendar_id=excluded.calendar_id AND EXISTS(SELECT 1 FROM active_events WHERE id=excluded.id)"),
            bindings,
        )?)?;
    }
    if let Some(note) = event.note_id {
        if !exists(
            tx,
            "SELECT EXISTS(SELECT 1 FROM meeting_notes WHERE event_id=?1 AND note_id=?2)",
            params![event.id, note],
        )? {
            meetings::link(tx, workspace, &event.id, &note)?;
        }
    }
    Ok(())
}

fn validate_checklist(tx: &Transaction, entries: &[crate::model::ChecklistEntry]) -> Result<()> {
    let mut identities = HashSet::new();
    for entry in entries {
        valid_id(&entry.id)?;
        if !identities.insert(&entry.id) {
            return Err(Error::Invalid);
        }
        for key in [&entry.series_id, &entry.next_id].into_iter().flatten() {
            valid_id(key)?
        }
        for date in [&entry.planned_date, &entry.occurrence_date]
            .into_iter()
            .flatten()
        {
            valid_day(tx, date)?
        }
        if let Some(rule) = &entry.recurrence {
            if rule["version"] != 1
                || !matches!(
                    rule["unit"].as_str(),
                    Some("DAY" | "WEEKDAY" | "WEEK" | "MONTH" | "YEAR")
                )
                || !matches!(rule["interval"].as_i64(), Some(1..=365))
            {
                return Err(Error::Invalid);
            }
            valid_day(tx, rule["startDate"].as_str().ok_or(Error::Invalid)?)?;
        }
    }
    Ok(())
}

pub(crate) fn validate_task_metadata(tx: &Transaction) -> Result<()> {
    let mut statement = tx.prepare("SELECT checklist FROM notes WHERE checklist<>'[]'")?;
    for row in statement.query_map([], |r| r.get::<_, String>(0))? {
        let entries: Vec<crate::model::ChecklistEntry> =
            serde_json::from_str(&row?).map_err(|_| Error::Backup)?;
        validate_checklist(tx, &entries).map_err(|_| Error::Backup)?;
    }
    Ok(())
}

// Only editor saves can revive detached entries. Coordinated Journal
// transfers and Trash merges already validate both participating notes.
fn validate_added_task_ids(
    tx: &Transaction,
    id: &str,
    entries: &[crate::model::ChecklistEntry],
) -> Result<()> {
    if entries.is_empty() {
        return Ok(());
    }
    let ids = serde_json::to_string(&entries.iter().map(|e| &e.id).collect::<Vec<_>>())
        .map_err(|_| Error::Invalid)?;
    if exists(
        tx,
        "WITH added AS (SELECT value AS uuid FROM json_each(?2)
        EXCEPT SELECT item.value->>'id' FROM notes n, json_each(n.checklist) item WHERE n.id=?1)
        SELECT EXISTS(SELECT 1 FROM added JOIN notes n ON n.id<>?1 AND n.checklist<>'[]'
        JOIN json_each(n.checklist) task ON task.value->>'id'=added.uuid)",
        params![id, ids],
    )? {
        return Err(Error::Conflict);
    }
    Ok(())
}

fn write_checklist(
    tx: &Transaction,
    id: &str,
    entries: &[crate::model::ChecklistEntry],
) -> Result<()> {
    validate_checklist(tx, entries)?;
    let payload = serde_json::to_string(entries).map_err(|_| Error::Invalid)?;
    tx.execute(
        "UPDATE notes SET checklist=?2,task_epoch=task_epoch+1 WHERE id=?1 AND checklist<>?2",
        params![id, payload],
    )?;
    Ok(())
}

fn write_references(
    tx: &Transaction,
    id: &str,
    tags: Vec<String>,
    links: Vec<String>,
) -> Result<()> {
    tx.execute("DELETE FROM references_index WHERE note_id=?1", [&id])?;
    let mut insert =
        tx.prepare_cached("INSERT OR IGNORE INTO references_index VALUES (?1,?2,?3)")?;
    for (kind, values) in [("tag", tags), ("wiki", links)] {
        for value in values {
            insert.execute(params![id, kind, name(&value)?])?;
        }
    }
    Ok(())
}

fn apply(tx: &Transaction, workspace: &str, mutation: Mutation) -> Result<Value> {
    match &mutation {
        Mutation::MoveEvent { id, .. }
        | Mutation::SetRecurrence { id, .. }
        | Mutation::DeleteSeries { id }
        | Mutation::DeleteEvent { id } => subscriptions::editable(tx, id)?,
        _ => (),
    }
    // Check the planning snapshot before any writes advance total_changes.
    // The existing tree operation and all source patches roll back together.
    let tree_plan = match &mutation {
        Mutation::Folder {
            id,
            wiki_rename: Some(plan),
            ..
        } => Some((id, true, None, plan)),
        Mutation::MoveFolder {
            id,
            wiki_rename: Some(plan),
            destination,
            ..
        } => Some((id, true, destination.as_deref(), plan)),
        Mutation::MoveNote {
            id,
            wiki_rename: Some(plan),
            destination,
            ..
        } => Some((id, false, destination.as_deref(), plan)),
        _ => None,
    };
    if let Some((id, folder, destination, plan)) = tree_plan {
        if destination.is_some_and(|dest| dest != workspace) {
            return Err(Error::Invalid);
        }
        if change_token(tx)? != plan.token {
            return Err(Error::Conflict);
        }
        if !plan.sources.is_empty() {
            let targets = tree::path_targets(tx, workspace, id, folder)?;
            apply_wiki_rename(tx, workspace, &targets, None, &plan.sources)?;
        }
    }
    match mutation {
        Mutation::Workspace { id, name: label } => set_workspace_name(tx, &id, &label)?,
        Mutation::Settings { language, theme } => {
            tx.execute(
                "UPDATE settings SET language=?1,theme=?2 WHERE id=1",
                params![language, theme],
            )?;
        }
        Mutation::DefaultWorkspace { id } => {
            valid_workspace_id(&id)?;
            if !exists(tx, "SELECT EXISTS(SELECT 1 FROM workspaces WHERE id=?1)", [&id])? {
                return Err(Error::Invalid);
            }
            tx.execute(
                "INSERT INTO workspace_preferences (id, default_workspace_id) VALUES (1, ?1)
                 ON CONFLICT(id) DO UPDATE SET default_workspace_id=excluded.default_workspace_id",
                [&id],
            )?;
        }
        Mutation::DeleteWorkspace { id } => tree::delete_workspace(tx, &id)?,
        Mutation::Folder {
            wiki_rename: _,
            id,
            parent_id,
            name,
            filter,
            board,
        } => tree::folder(
            tx,
            workspace,
            &id,
            parent_id.as_deref(),
            &name,
            filter.as_deref(),
            board,
        )?,
        Mutation::MoveFolder {
            wiki_rename: _,
            id,
            parent_id,
            area,
            destination,
        } => tree::move_folder(
            tx,
            workspace,
            &id,
            parent_id.as_deref(),
            area.as_deref(),
            destination.as_deref().unwrap_or(workspace),
        )?,
        Mutation::DeleteFolder { id, recursive } => {
            tree::delete_folder(tx, workspace, &id, recursive)?
        }
        Mutation::FolderExpanded { id, expanded } => tree::expand(tx, workspace, &id, expanded)?,
        Mutation::FolderView { id, view_mode } => tree::view(tx, workspace, &id, &view_mode)?,
        Mutation::Kanban { folder_id, action } => tree::board(tx, workspace, &folder_id, action)?,
        Mutation::CreateNote {
            id,
            folder_id,
            day,
            area,
            title,
        } => {
            valid_id(&id)?;
            if tree::area(tx, workspace, folder_id.as_deref(), area.as_deref())? == "archive" {
                return Err(Error::Invalid);
            }
            let title = title.as_deref().map(name).transpose()?.unwrap_or_default();
            if title.encode_utf16().count() > 200 {
                return Err(Error::Invalid);
            }
            if let Some(day) = &day {
                valid_day(tx, day)?;
                let existing: Option<String> = tx.query_row("SELECT id FROM notes WHERE workspace_id=?1 AND day=?2 AND deleted_at IS NULL", params![workspace,day], |r| r.get(0)).optional()?;
                if let Some(existing) = existing {
                    return Ok(json!(existing));
                }
            }
            let area = area.as_deref().unwrap_or("notes");
            if area != "notes" && (folder_id.is_some() || day.is_some()) {
                return Err(Error::Invalid);
            }
            tx.execute(
                "INSERT INTO notes(id,workspace_id,folder_id,day,area,title,created_at,modified_at)
                 VALUES (?1,?2,?3,?4,?5,?6,
                   CASE WHEN ?4 IS NULL THEN strftime('%Y-%m-%dT%H:%M:%fZ','now') END,
                   CASE WHEN ?4 IS NULL THEN strftime('%Y-%m-%dT%H:%M:%fZ','now') END)",
                params![id, workspace, folder_id, day, area, title],
            )?;
            return Ok(json!(id));
        }
        Mutation::SaveChatNote { id, answer, folder_id, title, markdown, tags, links } => {
            valid_id(&answer)?;
            valid_id(&id)?;
            if markdown.encode_utf16().count() > 100_000 || markdown.contains('\0')
                || markdown.trim().is_empty() || title.trim().is_empty()
            {
                return Err(Error::Invalid);
            }
            let digest = crate::ai::jobs::digest(json!([workspace, answer, folder_id, title, markdown]).to_string());
            let prior: Option<String> = tx.query_row(
                "SELECT digest FROM chat_saves WHERE operation=?", [&id], |r| r.get(0),
            ).optional()?;
            if let Some(previous) = prior {
                return if previous == digest { Ok(json!(id)) } else { Err(Error::Conflict) };
            }
            if !exists(tx, "SELECT EXISTS(SELECT 1 FROM chat_runs WHERE answer_id=? AND answer<>'')", [&answer])?
                || tree::area(tx, workspace, folder_id.as_deref(), None)? != "notes"
            {
                return Err(Error::Invalid);
            }
            apply(tx, workspace, Mutation::CreateNote {
                id: id.clone(), folder_id, area: None, day: None, title: Some(title.clone()),
            })?;
            apply(tx, workspace, Mutation::SaveNote {
                id: id.clone(), title, markdown, revision: 0, links, tags, task_epoch: None,
                checklist: None, wiki_bindings: None, wiki_rename: None, expected_wiki_token: None,
            })?;
            tx.execute(
                "INSERT INTO chat_saves(operation,answer,digest) VALUES(?,?,?)",
                params![id, answer, digest],
            )?;
            return Ok(json!(id));
        }
        Mutation::RecoverDraft { id, title, markdown, tags, links } => {
            // A recovery copy has a stable new ID. Never edit an existing note.
            valid_id(&id)?;
            if exists(
                tx,
                "SELECT EXISTS(SELECT 1 FROM notes WHERE workspace_id=?1 AND id=?2 AND title=?3 AND markdown=?4 AND deleted_at IS NULL)",
                params![workspace, id, title, markdown],
            )? {
                return Ok(json!(id));
            }
            tx.execute(
                "INSERT INTO notes(id,workspace_id,title,markdown,created_at,modified_at)
                 VALUES(?1,?2,?3,?4,strftime('%Y-%m-%dT%H:%M:%fZ','now'),strftime('%Y-%m-%dT%H:%M:%fZ','now'))",
                params![id, workspace, title, markdown],
            )?;
            write_references(tx, &id, tags, links)?;
            return Ok(json!(id));
        }
        Mutation::RepairReferences { id, revision, tags, links } => {
            if !exists(
                tx,
                "SELECT EXISTS(SELECT 1 FROM notes WHERE workspace_id=?1 AND id=?2 AND revision=?3)",
                params![workspace, id, revision],
            )? {
                return Err(Error::Conflict);
            }
            write_references(tx, &id, tags, links)?;
        }
        Mutation::IndexChecklist {
            id,
            revision,
            count,
        } => {
            // Backfill only missing bindings. Never create or rewrite a document on read.
            let (markers,encoded):(usize,String)=tx.query_row("SELECT length(markdown)-length(replace(markdown,'[','')),checklist FROM notes WHERE workspace_id=?1 AND id=?2 AND revision=?3",
 params![workspace,id,revision],|r|Ok((r.get::<_,i64>(0)? as usize,r.get(1)?)))?;
            if count > markers || count > 100_000 {
                return Err(Error::Invalid);
            }
            let mut entries: Vec<crate::model::ChecklistEntry> =
                serde_json::from_str(&encoded).map_err(|_| Error::Invalid)?;
            if entries.len() < count {
                entries.resize_with(count, || crate::model::ChecklistEntry {
                    id: Uuid::new_v4().to_string(),
                    planned_date: None,
                    recurrence: None,
                    occurrence_date: None,
                    series_id: None,
                    next_id: None,
                });
                write_checklist(tx, &id, &entries)?;
            }
        }
        Mutation::ChecklistChange { changes } => {
            if changes.is_empty() || changes.len() > 2 {
                return Err(Error::Invalid);
            }
            for change in changes {
                if change.create {
                    let day = change.day.as_deref().ok_or(Error::Invalid)?;
                    valid_day(tx, day)?;
                    valid_id(&change.id)?;
                    tx.execute(
                        "INSERT INTO notes(id,workspace_id,day) VALUES(?1,?2,?3)",
                        params![change.id, workspace, day],
                    )?;
                }
                let title:String=tx.query_row("SELECT title FROM notes WHERE workspace_id=?1 AND id=?2 AND revision=?3 AND task_epoch=?4 AND day IS ?5 AND area='notes' AND deleted_at IS NULL",params![workspace,change.id,change.revision,change.epoch,change.day],|row|row.get(0)).optional()?.ok_or(Error::Conflict)?;
                apply(
                    tx,
                    workspace,
                    Mutation::SaveNote {
                        expected_wiki_token: None,
                        task_epoch: None,
                        id: change.id,
                        revision: change.revision,
                        title,
                        markdown: change.markdown,
                        tags: change.tags,
                        links: change.links,
                        wiki_bindings: Some(change.wiki_bindings),
                        wiki_rename: None,
                        checklist: Some(change.checklist),
                    },
                )?;
            }
        }
        Mutation::KeepSaved {id,revision,task_epoch,title,markdown,wiki_bindings} => {
            valid_id(&id)?;
            if !exists(tx,"SELECT EXISTS(SELECT 1 FROM notes WHERE workspace_id=?1 AND id=?2 AND revision=?3 AND task_epoch=?4 AND deleted_at IS NULL)",params![workspace,id,revision,task_epoch])?{
                return Err(Error::Conflict);
            }
            let bindings=serialize_wiki_bindings(tx,workspace,&id,&markdown,wiki_bindings)?;
            // Keep both snapshots without ever publishing the rejected draft
            // to search, backlinks or the checklist.
            capture_note_revision(tx,&id)?;
            tx.execute("INSERT INTO note_versions(note_id,revision,title,markdown,updated_at,wiki_bindings) VALUES(?1,?2+1,?3,?4,strftime('%Y-%m-%dT%H:%M:%fZ','now'),?5)",params![id,revision,title,markdown,bindings])?;
            tx.execute("UPDATE notes SET revision=revision+2 WHERE id=?1",[id])?;
            return Ok(json!(revision+2));
        }
        Mutation::SaveNote {
            expected_wiki_token,
            task_epoch,
            checklist,
            id,
            revision,
            title,
            markdown,
            tags,
            links,
            wiki_bindings,
            wiki_rename,
        } => {
            let current: (i64, String, String, String, Option<String>, String) = tx.query_row("SELECT revision,title,markdown,wiki_bindings,day,area FROM notes WHERE workspace_id=?1 AND id=?2 AND deleted_at IS NULL", params![workspace,id], |row| Ok((row.get(0)?,row.get(1)?,row.get(2)?,row.get(3)?,row.get(4)?,row.get(5)?)))?;
            let bindings = match wiki_bindings {
                Some(bindings) => serialize_wiki_bindings(tx, workspace,&id, &markdown, bindings)?,
                None if current.2 == markdown => current.3.clone(),
                // Legacy callers do not know which occurrences moved or disappeared.
                None => "[]".to_owned(),
            };
            let identical = (current.1.as_str(), current.2.as_str(), current.3.as_str())
                == (title.as_str(), markdown.as_str(), bindings.as_str());
            // A lost IPC receipt may replay the last committed save. Never apply
            // stale task metadata or a second rename while acknowledging it.
            if identical && revision.checked_add(1) == Some(current.0) {
                let payload = checklist.as_ref().map(serde_json::to_string)
                    .transpose().map_err(|_| Error::Invalid)?;
                if exists(
                    tx,
                    "SELECT EXISTS(SELECT 1 FROM notes WHERE id=?1
                    AND (?2 IS NULL OR checklist=?2)
                    AND (?3 IS NULL OR task_epoch IN (?3,?3+1)))",
                    params![id, payload, task_epoch],
                )? {
                    return Ok(json!(current.0));
                }
            }
            // A conflict choice may depend on a moved target even if the
            // other writer removed the source link and its binding.
            if let Some(token) = expected_wiki_token {
                if change_token(tx)? != token {
                    return Err(Error::Conflict);
                }
            }
            if let Some(plan) = &wiki_rename {
                if change_token(tx)? != plan.token {
                    return Err(Error::Conflict);
                }
            }
            if let Some(epoch) = task_epoch {
                if !exists(
                    tx,
                    "SELECT EXISTS(SELECT 1 FROM notes WHERE id=?1 AND task_epoch=?2)",
                    params![id, epoch],
                )? {
                    return Err(Error::Conflict);
                }
            }
            if let Some(entries) = checklist {
                if current.0 != revision {
                    return Err(Error::Conflict);
                }
                if task_epoch.is_some() {
                    validate_added_task_ids(tx,&id,&entries)?;
                }
                write_checklist(tx, &id, &entries)?;
            }
            if identical && current.0 == revision {
                return Ok(json!(current.0));
            }
            if current.0 != revision {
                return Err(Error::Conflict);
            }
            if let Some(plan) = wiki_rename {
                if current.4.is_some() || current.5 == "templates" || current.1 == title {
                    return Err(Error::Invalid);
                }
                apply_wiki_rename(tx, workspace, &HashSet::from([id.clone()]),Some(&id), &plan.sources)?;
            }
            capture_note_revision(tx, &id)?;
            tx.execute(
                "UPDATE notes SET title=?2,markdown=?3,revision=revision+1,
                    updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'),wiki_bindings=?4,
                    modified_at=CASE WHEN day IS NULL AND (title<>?2 OR markdown<>?3)
                                     THEN strftime('%Y-%m-%dT%H:%M:%fZ','now') ELSE modified_at END
                 WHERE id=?1",
                params![id,title,markdown,bindings],
            )?;
            write_references(tx, &id, tags, links)?;
            return Ok(json!(revision + 1));
        }
        Mutation::MoveNote {
            wiki_rename: _,
            id,
            folder_id,
            area,
            destination,
        } => tree::move_note(
            tx,
            workspace,
            &id,
            folder_id.as_deref(),
            area.as_deref(),
            destination.as_deref().unwrap_or(workspace),
        )?,
        Mutation::TrashNote { id } => {
            changed(tx.execute("UPDATE notes SET deleted_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE workspace_id=?1 AND id=?2 AND deleted_at IS NULL", params![workspace,id])?)?;
        }
        Mutation::MoveEvent {
            id,
            previous_start,
            previous_end,
            time_zone,
            start,
            end,
            all_day,
        } => {
            if let Some(zone) = &time_zone { meetings::validate_zone(zone)?; }
            if all_day {
                valid_day(tx, &start)?;
                valid_day(tx, &end)?;
                if end <= start {
                    return Err(Error::Invalid);
                }
            } else if meetings::instant(&end)? <= meetings::instant(&start)? {
                return Err(Error::Invalid);
            }
            if tx.execute("UPDATE events SET start=?5,end=?6,all_day=?7,time_zone=coalesce(?8,time_zone),updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE calendar_id IN (SELECT calendar_id FROM calendar_spaces WHERE workspace_id=?1) AND id=?2 AND start=?3 AND end=?4 AND EXISTS(SELECT 1 FROM active_events WHERE id=?2)",params![workspace,id,previous_start,previous_end,start,end,all_day,time_zone])?!=1{return Err(Error::Conflict)}
        }
        Mutation::MergeJournal {
            epoch,
            source_epoch,
            checklist,
            id,
            target,
            revision,
            mode,
            tags,
            links,
            wiki_bindings,
        } => {
            let (current,trash,title,rev):(String,String,String,i64)=tx.query_row(
                "SELECT n.markdown,t.markdown,n.title,n.revision FROM notes n JOIN notes t ON n.workspace_id=t.workspace_id AND t.day=n.day
                WHERE n.workspace_id=?1 AND n.id=?2 AND t.id=?3 AND t.deleted_at IS NOT NULL AND n.deleted_at IS NULL AND n.task_epoch=?4 AND t.task_epoch=?5",params![workspace,target,id,epoch,source_epoch],
                |r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?)))?;
            if rev != revision {
                return Err(Error::Conflict);
            }
            let markdown = match mode.as_str() {
                "replace" => trash,
                "append" => format!("{current}\n\n{trash}"),
                _ => return Err(Error::Invalid),
            };
            apply(
                tx,
                workspace,
                Mutation::SaveNote {
                    expected_wiki_token: None,
                    task_epoch: None,
                    checklist: Some(checklist),
                    id: target.clone(),
                    revision,
                    title,
                    markdown,
                    tags,
                    links,
                    wiki_bindings: Some(wiki_bindings),
                    wiki_rename: None,
                },
            )?;
            tx.execute(
                "INSERT OR IGNORE INTO meeting_notes SELECT event_id,?2 FROM meeting_notes m JOIN notes n ON n.id=m.note_id WHERE n.workspace_id=?1 AND m.note_id=?3",
                params![workspace, target, id],
            )?;
            apply(tx, workspace, Mutation::DeleteNote { id })?;
        }
        Mutation::RestoreNote { id } => {
            // Keep a surviving or replacement note first in the Journal.
            let links = tx.prepare("SELECT event_id FROM meeting_notes WHERE note_id=?1")?
                .query_map([&id], |r| r.get::<_,String>(0))?.collect::<rusqlite::Result<Vec<_>>>()?;
            for event in links {
                tx.execute("UPDATE meeting_notes SET rowid=(SELECT max(rowid)+1 FROM meeting_notes) WHERE event_id=?1 AND note_id=?2", params![event,id])?;
            }
            changed(tx.execute("UPDATE notes SET deleted_at=NULL WHERE workspace_id=?1 AND id=?2 AND deleted_at IS NOT NULL", params![workspace,id])?)?;
        }
        Mutation::DeleteNote { id } => {
            changed(tx.execute(
                "DELETE FROM notes WHERE workspace_id=?1 AND id=?2 AND deleted_at IS NOT NULL",
                params![workspace, id],
            )?)?;
        }
        Mutation::Calendar {
            space_ids,
            id,
            name: label,
            color,
            description,
        } => {
            if label.trim().encode_utf16().count() > 200 { return Err(Error::Invalid); }
            let owner=if exists(tx,"SELECT EXISTS(SELECT 1 FROM calendars WHERE id=?1)",[&id])?{
              meetings::calendar_anchor(tx,workspace,&id)?
            } else {workspace.to_owned()};
            if exists(tx,"SELECT EXISTS(SELECT 1 FROM calendars JOIN dav_calendars ON id=calendar_id WHERE id=? AND name<>?)",params![id,label.trim()])?{return Err(Error::Invalid)}
            save_named(tx, "calendars", &owner, &id, &label)?;
            if let Some(ids)=space_ids {meetings::set_spaces(tx,&id,&owner,ids)?;}
            if color
                .as_ref()
                .is_some_and(|c| c.len() > 24 || !c.chars().all(|v| v.is_ascii_lowercase()))
                || description
                    .as_ref()
                    .is_some_and(|s| s.encode_utf16().count() > 4000)
            {
                return Err(Error::Invalid);
            }
            tx.execute("UPDATE calendars SET color=coalesce(?2,color),description=coalesce(?3,description) WHERE id=?1",params![id,color,description])?;
        }
        Mutation::ImportCalendar {
            space_ids,
            color,
            id,
            name: label,
            events,
        } => {
            valid_id(&id)?;
            if color.len() > 24 || !color.chars().all(|v| v.is_ascii_lowercase()) {
                return Err(Error::Invalid);
            }
            tx.execute(
                "INSERT INTO calendars(id,workspace_id,name,color) VALUES(?1,?2,?3,?4)",
                params![id, workspace, name(&label)?, color],
            )?;
            for event in events {
                if event.calendar_id != id {
                    return Err(Error::Invalid);
                }
                save_event(tx, workspace, event, true)?;
            }
            if let Some(ids)=space_ids {meetings::set_spaces(tx,&id,workspace,ids)?;}
        }
        Mutation::CreateSeries {
            event,
            series_id,
            definition,
        } => {
            valid_id(&series_id)?;
            let id = event.id.clone();
            // The UI can lose the snapshot read after commit. Recognize an
            // exact retry without updating the seed or allocating new slots.
            if exists(tx, "SELECT EXISTS(SELECT 1 FROM events WHERE id=?1)", [&id])? {
                if exists(tx, "SELECT EXISTS(SELECT 1 FROM active_events e
                    JOIN calendar_spaces c ON c.calendar_id=e.calendar_id
                    JOIN meeting_slots s ON s.event_id=e.id JOIN meeting_series r ON r.id=s.series_id
                    WHERE c.workspace_id=?1 AND e.id=?2 AND r.id=?3 AND r.definition=?4
                    AND e.calendar_id=?5 AND e.title=?6 AND e.start=?7 AND e.end=?8
                    AND e.all_day=?9 AND e.time_zone IS ?10 AND e.location=?11 AND e.description=?12
                    AND e.details=?13 AND r.revision=1)",
                    params![workspace,id,series_id,definition.to_string(),event.calendar_id,event.title.trim(),event.start,event.end,event.all_day,event.time_zone,event.location,event.description,event.details.unwrap_or_else(||json!({})).to_string()])? {
                    return Ok(Value::Null);
                }
                return Err(Error::Conflict);
            }
            meetings::check_seed(tx,&event,&definition)?;
            save_event(tx, workspace, event, false)?;
            meetings::create(tx, workspace, &id, &series_id, &definition)?;
        }
        Mutation::SetRecurrence { id, definition } => {
            meetings::set_rule(tx, workspace, &id, definition.as_ref())?
        }
        Mutation::DeleteSeries { id } => {if !ics::delete_series(tx,workspace,&id)?{ meetings::delete_series(tx, workspace, &id)?; }},
        Mutation::MaterializeMeetings { occurrences } => {
            meetings::materialize(tx, workspace, occurrences)?
        }
        Mutation::UnlinkMeetingNote { id, note_id } => {
            changed(tx.execute("DELETE FROM meeting_notes WHERE event_id=?1 AND note_id=?2 AND EXISTS(SELECT 1 FROM active_events e JOIN calendar_spaces c ON c.calendar_id=e.calendar_id JOIN notes n ON n.workspace_id=c.workspace_id WHERE e.id=?1 AND n.id=?2 AND c.workspace_id=?3)",params![id,note_id,workspace])?)?;
        }
        Mutation::MeetingFolder { id } => {
            tx.execute("UPDATE folder_preferences SET meeting_notes=0 WHERE folder_id IN(SELECT id FROM folders WHERE workspace_id=?1)",[workspace])?;
            if let Some(id) = id {
                if tree::area(tx, workspace, Some(&id), None)? != "notes" {
                    return Err(Error::Invalid);
                }
                tx.execute("INSERT INTO folder_preferences(folder_id,meeting_notes) VALUES(?1,1) ON CONFLICT(folder_id) DO UPDATE SET meeting_notes=1",[id])?;
            }
        }
        Mutation::DismissAudioEntry { id } => {
            tx.execute("DELETE FROM pending_audio_entries WHERE note_id=?1 AND EXISTS(SELECT 1 FROM notes WHERE id=?1 AND workspace_id=?2 AND deleted_at IS NULL)",params![id,workspace])?;
        }
        Mutation::LinkMeetingNote { id, note_id, title, audio } => {
            if audio && title.is_none() { return Err(Error::Invalid); }
            if title.is_some() && !exists(tx, "SELECT EXISTS(SELECT 1 FROM meeting_notes WHERE event_id=?1 AND note_id=?2)", params![id,note_id])? {
                apply(
                    tx,
                    workspace,
                    Mutation::CreateNote {
                        id: note_id.clone(),
                        folder_id: meeting_destination(tx, workspace)?,
                        day: None,
                        area: None,
                        title,
                    },
                )?;
                if audio {
                    tx.execute("INSERT INTO pending_audio_entries VALUES(?1)", [&note_id])?;
                }
            }
            meetings::link(tx, workspace, &id, &note_id)?;
        }
        Mutation::DeleteCalendar { id } => {
          if exists(tx,"SELECT EXISTS(SELECT 1 FROM dav_calendars WHERE calendar_id=?)",[&id])?{return Err(Error::Invalid)}
          let owner=meetings::calendar_anchor(tx,workspace,&id)?;
          delete_named(tx,"calendars",&owner,&id)?;
        }
        Mutation::Event { event } => save_event(tx, workspace, event, false)?,
        Mutation::ImportEvents { events } => {
            for event in events {
                save_event(tx, workspace, event, true)?;
            }
        }
        Mutation::DeleteEvent {id}=>changed(tx.execute("DELETE FROM events WHERE id=?1 AND EXISTS(SELECT 1 FROM active_events WHERE id=?1) AND calendar_id IN (SELECT calendar_id FROM calendar_spaces WHERE workspace_id=?2)",params![id,workspace])?)?,
    }
    Ok(Value::Null)
}

fn save_named(tx: &Transaction, table: &str, workspace: &str, id: &str, label: &str) -> Result<()> {
    valid_id(id)?;
    changed(tx.execute(&format!("INSERT INTO {table}(id,workspace_id,name) VALUES (?1,?2,?3) ON CONFLICT(id) DO UPDATE SET name=excluded.name WHERE {table}.workspace_id=excluded.workspace_id"), params![id,workspace,name(label)?])?)
}

fn delete_named(tx: &Transaction, table: &str, workspace: &str, id: &str) -> Result<()> {
    changed(tx.execute(
        &format!("DELETE FROM {table} WHERE workspace_id=?1 AND id=?2"),
        params![workspace, id],
    )?)
}
