use crate::model::{Error, EventInput, Mutation, Result, WikiBinding, WikiRenameSource};
use rusqlite::{params, Connection, OptionalExtension, Transaction, TransactionBehavior};
use serde_json::{json, Value};
use std::{collections::HashSet, fs, path::PathBuf, time::Duration};
use uuid::Uuid;

pub const MIGRATIONS: &[&str] = &[
    include_str!("../migrations/001_initial.sql"),
    include_str!("../migrations/002_event_time.sql"),
    include_str!("../migrations/003_task_recurrence.sql"),
    include_str!("../migrations/004_wiki_bindings.sql"),
];
const HISTORY_PAGE_SIZE: usize = 50;

pub struct Store {
    pub(crate) root: PathBuf,
    pub(crate) db: Connection,
}

impl Store {
    pub fn open(root: PathBuf) -> Result<Self> {
        fs::create_dir_all(root.join("media"))?;
        let mut db = Connection::open(root.join("plumb.sqlite3"))?;
        db.busy_timeout(Duration::from_secs(5))?;
        db.execute_batch(
            "PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;",
        )?;
        migrate(&mut db)?;
        Ok(Self { root, db })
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
        }
        tx.commit()?;
        let workspaces = array(
            &self.db,
            "SELECT json_object('id',id,'name',name) FROM workspaces ORDER BY rowid",
            [],
        )?;
        let settings = self.db.query_row("SELECT language, theme FROM settings WHERE id=1", [], |row| {
            Ok(json!({ "language": row.get::<_, String>(0)?, "theme": row.get::<_, String>(1)? }))
        })?;
        Ok(json!({ "workspaces": workspaces, "settings": settings }))
    }

    pub fn snapshot(&self, workspace: &str) -> Result<Value> {
        let p = [workspace];
        let folders = self.folders(workspace)?;
        let notes = self.notes(workspace)?;
        let refs = array(&self.db, "SELECT json_object('noteId',r.note_id,'kind',r.kind,'value',r.value) FROM references_index r JOIN notes n ON n.id=r.note_id WHERE n.workspace_id=?1 AND n.deleted_at IS NULL ORDER BY r.value", p)?;
        let boards = array(&self.db, "SELECT json_object('id',id,'name',name) FROM boards WHERE workspace_id=?1 ORDER BY rowid", p)?;
        let tasks = array(&self.db, "SELECT json_object('id',id,'boardId',board_id,'title',title,'status',status,'dueDay',due_day,'recurrence',recurrence,'repeatAnchor',repeat_anchor) FROM tasks WHERE workspace_id=?1 ORDER BY rowid", p)?;
        let calendars = array(&self.db, "SELECT json_object('id',id,'name',name) FROM calendars WHERE workspace_id=?1 ORDER BY rowid", p)?;
        let events = array(&self.db, "SELECT json_object('id',id,'calendarId',calendar_id,'title',title,'start',start,'end',end,'allDay',json(iif(all_day,'true','false')),'location',location,'description',description,'noteId',note_id,'importKey',import_key) FROM events WHERE workspace_id=?1 ORDER BY start", p)?;
        Ok(
            json!({ "folders": folders, "notes": notes, "references": refs, "boards": boards, "tasks": tasks, "calendars": calendars, "events": events }),
        )
    }

    pub fn wiki_rename_snapshot(&self, workspace: &str) -> Result<Value> {
        valid_id(workspace)?;
        let token = wiki_rename_token(&self.db)?;
        let folders = self.folders(workspace)?;
        let notes = self.notes(workspace)?;
        Ok(json!({ "folders": folders, "notes": notes, "wikiRenameToken": token }))
    }

    fn folders(&self, workspace: &str) -> Result<Vec<Value>> {
        array(&self.db, "SELECT json_object('id',id,'name',name,'parentId',parent_id,'filter',filter) FROM folders WHERE workspace_id=?1 ORDER BY name", [workspace])
    }

    fn notes(&self, workspace: &str) -> Result<Vec<Value>> {
        array(&self.db, "SELECT json_object('id',id,'title',title,'markdown',markdown,'folderId',folder_id,'day',day,'revision',revision,'updatedAt',updated_at,'deletedAt',deleted_at,'area',area,'wikiBindings',json(wiki_bindings)) FROM notes WHERE workspace_id=?1 ORDER BY updated_at DESC, rowid DESC", [workspace])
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

    pub fn mutate(&mut self, workspace: &str, mutation: Mutation) -> Result<Value> {
        let tx = self
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let result = apply(&tx, workspace, mutation)?;
        tx.commit()?;
        Ok(result)
    }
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

pub(crate) fn valid_id(id: &str) -> Result<()> {
    if Uuid::parse_str(id).is_ok_and(|value| value.to_string() == id) {
        Ok(())
    } else {
        Err(Error::Invalid)
    }
}

fn name(value: &str) -> Result<&str> {
    let value = value.trim();
    if value.is_empty() || value.contains('\0') {
        Err(Error::Invalid)
    } else {
        Ok(value)
    }
}

pub(crate) fn serialize_wiki_bindings(
    tx: &Transaction<'_>,
    workspace: &str,
    markdown: &str,
    mut bindings: Vec<WikiBinding>,
) -> Result<String> {
    let possible_occurrences = markdown.match_indices("[[").count();
    bindings.sort_by_key(|binding| binding.ordinal);
    let mut previous = None;
    let mut target = tx.prepare_cached("SELECT workspace_id,day FROM notes WHERE id=?1")?;
    for binding in &bindings {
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
        if scope
            .is_some_and(|(target_workspace, day)| target_workspace != workspace || day.is_some())
        {
            return Err(Error::Invalid);
        }
    }
    serde_json::to_string(&bindings).map_err(|_| Error::Invalid)
}

fn valid_day(db: &Connection, day: &str) -> Result<()> {
    let normalized: Option<String> =
        db.query_row("SELECT date(?1, '+0 days')", [day], |row| row.get(0))?;
    if day.len() == 10 && normalized.as_deref() == Some(day) {
        Ok(())
    } else {
        Err(Error::Invalid)
    }
}

fn wiki_rename_token(db: &Connection) -> Result<String> {
    // total_changes detects writes by this Store. data_version detects writes by
    // another connection before the immediate transaction acquires the database.
    let version: i64 = db.pragma_query_value(None, "data_version", |row| row.get(0))?;
    Ok(format!("{}:{version}", db.total_changes()))
}

fn is_wiki_link(raw: &str) -> bool {
    raw.starts_with("[[") && raw.ends_with("]]") && !raw.contains(['\n', '\r', '\0'])
}

fn apply_wiki_rename(
    tx: &Transaction<'_>,
    workspace: &str,
    target: &str,
    sources: Vec<WikiRenameSource>,
) -> Result<()> {
    let mut ids = HashSet::new();
    for source in sources {
        valid_id(&source.id)?;
        if source.id == target || source.edits.is_empty() || !ids.insert(source.id.clone()) {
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
            .filter(|binding| binding.target_id == target)
            .map(|binding| binding.ordinal)
            .collect();
        let mut next = String::new();
        let mut cursor = 0;
        for edit in source.edits {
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
            "UPDATE notes SET markdown=?2,revision=revision+1,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?1",
            params![source.id, next],
        )?;
        tx.execute(
            "DELETE FROM references_index WHERE note_id=?1 AND kind='wiki'",
            [&source.id],
        )?;
        let mut insert =
            tx.prepare_cached("INSERT OR IGNORE INTO references_index VALUES (?1,'wiki',?2)")?;
        for value in source.links {
            insert.execute(params![source.id, name(&value)?])?;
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

fn save_event(tx: &Transaction, workspace: &str, event: EventInput, importing: bool) -> Result<()> {
    valid_id(&event.id)?;
    if event.all_day {
        valid_day(tx, &event.start)?;
        valid_day(tx, &event.end)?;
        if event.end <= event.start {
            return Err(Error::Invalid);
        }
    } else {
        let valid = exists(
            tx,
            "SELECT coalesce(julianday(?2) >= julianday(?1),0)",
            params![event.start, event.end],
        )?;
        if !valid {
            return Err(Error::Invalid);
        }
    }
    let bindings = params![
        event.id,
        workspace,
        event.calendar_id,
        name(&event.title)?,
        event.start,
        event.end,
        event.all_day,
        event.location,
        event.description,
        event.note_id,
        event.import_key
    ];
    let insert = "INSERT INTO events VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,strftime('%Y-%m-%dT%H:%M:%fZ','now'))";
    if importing {
        tx.execute(&format!("{insert} ON CONFLICT DO NOTHING"), bindings)?;
    } else {
        changed(tx.execute(
            &format!("{insert} ON CONFLICT(id) DO UPDATE SET calendar_id=excluded.calendar_id,title=excluded.title,start=excluded.start,end=excluded.end,all_day=excluded.all_day,location=excluded.location,description=excluded.description,note_id=excluded.note_id,updated_at=excluded.updated_at WHERE events.workspace_id=excluded.workspace_id"),
            bindings,
        )?)?;
    }
    Ok(())
}

fn apply(tx: &Transaction, workspace: &str, mutation: Mutation) -> Result<Value> {
    match mutation {
        Mutation::Workspace { id, name: label } => {
            valid_id(&id)?;
            tx.execute("INSERT INTO workspaces VALUES (?1,?2) ON CONFLICT(id) DO UPDATE SET name=excluded.name", params![id,name(&label)?])?;
        }
        Mutation::Settings { language, theme } => {
            tx.execute(
                "UPDATE settings SET language=?1,theme=?2 WHERE id=1",
                params![language, theme],
            )?;
        }
        Mutation::Folder {
            id,
            parent_id,
            name: label,
            filter,
        } => {
            valid_id(&id)?;
            valid_folder(tx, workspace, parent_id.as_deref())?;
            if let Some(parent) = &parent_id {
                if exists(tx, "WITH RECURSIVE tree(id) AS (SELECT ?1 UNION SELECT f.id FROM folders f JOIN tree t ON t.id=f.parent_id WHERE f.workspace_id=?2) SELECT EXISTS(SELECT 1 FROM tree WHERE id=?3)", params![id,workspace,parent])? {
                    return Err(Error::Invalid);
                }
            }
            if filter.is_some() && exists(tx, "SELECT EXISTS(SELECT 1 FROM folders WHERE parent_id=?2 AND workspace_id=?1 UNION SELECT 1 FROM notes WHERE folder_id=?2 AND workspace_id=?1)", params![workspace,id])? {
                return Err(Error::NotEmpty);
            }
            changed(tx.execute("INSERT INTO folders VALUES (?1,?2,?3,?4,?5) ON CONFLICT(id) DO UPDATE SET parent_id=excluded.parent_id,name=excluded.name,filter=excluded.filter WHERE folders.workspace_id=excluded.workspace_id", params![id,workspace,parent_id,name(&label)?,filter])?)?;
        }
        Mutation::DeleteFolder { id } => {
            if exists(tx, "SELECT EXISTS(SELECT 1 FROM folders WHERE parent_id=?2 AND workspace_id=?1 UNION SELECT 1 FROM notes WHERE folder_id=?2 AND workspace_id=?1)", params![workspace,id])? {
                return Err(Error::NotEmpty);
            }
            changed(tx.execute(
                "DELETE FROM folders WHERE workspace_id=?1 AND id=?2",
                params![workspace, id],
            )?)?;
        }
        Mutation::CreateNote {
            id,
            folder_id,
            day,
            area,
            title,
        } => {
            valid_id(&id)?;
            valid_folder(tx, workspace, folder_id.as_deref())?;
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
                "INSERT INTO notes(id,workspace_id,folder_id,day,area,title) VALUES (?1,?2,?3,?4,?5,?6)",
                params![id, workspace, folder_id, day, area, title],
            )?;
            return Ok(json!(id));
        }
        Mutation::SaveNote {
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
                Some(bindings) => serialize_wiki_bindings(tx, workspace, &markdown, bindings)?,
                None if current.2 == markdown => current.3.clone(),
                // Legacy callers do not know which occurrences moved or disappeared.
                None => "[]".to_owned(),
            };
            if (current.1.as_str(), current.2.as_str(), current.3.as_str())
                == (title.as_str(), markdown.as_str(), bindings.as_str())
            {
                return Ok(json!(current.0));
            }
            if current.0 != revision {
                return Err(Error::Conflict);
            }
            if let Some(plan) = wiki_rename {
                if current.4.is_some() || current.5 == "templates" || current.1 == title {
                    return Err(Error::Invalid);
                }
                if wiki_rename_token(tx)? != plan.token {
                    return Err(Error::Conflict);
                }
                apply_wiki_rename(tx, workspace, &id, plan.sources)?;
            }
            capture_note_revision(tx, &id)?;
            tx.execute("UPDATE notes SET title=?2,markdown=?3,revision=revision+1,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'),wiki_bindings=?4 WHERE id=?1", params![id,title,markdown,bindings])?;
            tx.execute("DELETE FROM references_index WHERE note_id=?1", [&id])?;
            let mut insert =
                tx.prepare_cached("INSERT OR IGNORE INTO references_index VALUES (?1,?2,?3)")?;
            for (kind, values) in [("tag", tags), ("wiki", links)] {
                for value in values {
                    insert.execute(params![id, kind, name(&value)?])?;
                }
            }
            return Ok(json!(revision + 1));
        }
        Mutation::MoveNote {
            id,
            folder_id,
            area,
        } => {
            valid_folder(tx, workspace, folder_id.as_deref())?;
            let area = area.as_deref().unwrap_or("notes");
            if area != "notes" && folder_id.is_some() {
                return Err(Error::Invalid);
            }
            changed(tx.execute("UPDATE notes SET folder_id=?3,area=?4 WHERE workspace_id=?1 AND id=?2 AND day IS NULL AND deleted_at IS NULL", params![workspace,id,folder_id,area])?)?;
        }
        Mutation::TrashNote { id } => {
            changed(tx.execute("UPDATE notes SET deleted_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE workspace_id=?1 AND id=?2 AND deleted_at IS NULL", params![workspace,id])?)?;
        }
        Mutation::RestoreNote { id } => {
            changed(tx.execute("UPDATE notes SET deleted_at=NULL WHERE workspace_id=?1 AND id=?2 AND deleted_at IS NOT NULL", params![workspace,id])?)?;
        }
        Mutation::DeleteNote { id } => {
            tx.execute("UPDATE events SET note_id=NULL WHERE workspace_id=?1 AND note_id=?2 AND EXISTS(SELECT 1 FROM notes WHERE id=?2 AND deleted_at IS NOT NULL)", params![workspace,id])?;
            changed(tx.execute(
                "DELETE FROM notes WHERE workspace_id=?1 AND id=?2 AND deleted_at IS NOT NULL",
                params![workspace, id],
            )?)?;
        }
        Mutation::Board { id, name: label } => save_named(tx, "boards", workspace, &id, &label)?,
        Mutation::DeleteBoard { id } => delete_named(tx, "boards", workspace, &id)?,
        Mutation::Task {
            id,
            board_id,
            title,
            status,
            due_day,
            recurrence,
            next,
        } => {
            valid_id(&id)?;
            if let Some(day) = &due_day {
                valid_day(tx, day)?;
            }
            if recurrence.is_some() && due_day.is_none() {
                return Err(Error::Invalid);
            }
            let previous = tx
                .query_row(
                    "SELECT status,due_day,recurrence,repeat_anchor,next_generated FROM tasks WHERE workspace_id=?1 AND id=?2",
                    params![workspace, id],
                    |row| {
                        Ok((
                            row.get::<_, String>(0)?,
                            row.get::<_, Option<String>>(1)?,
                            row.get::<_, Option<String>>(2)?,
                            row.get::<_, Option<String>>(3)?,
                            row.get::<_, bool>(4)?,
                        ))
                    },
                )
                .optional()?;
            let same_rule = previous
                .as_ref()
                .filter(|(_, due, rule, _, _)| *due == due_day && *rule == recurrence);
            let anchor = recurrence.as_ref().and_then(|_| {
                same_rule
                    .and_then(|(_, _, _, date, _)| date.as_deref())
                    .or(due_day.as_deref())
            });
            let mut generated = same_rule.is_some_and(|(_, _, _, _, value)| *value);
            if let Some(next) = &next {
                valid_id(&next.id)?;
                valid_day(tx, &next.day)?;
                if next.id == id
                    || status != "done"
                    || recurrence.is_none()
                    || due_day.as_ref().is_none_or(|day| next.day <= *day)
                {
                    return Err(Error::Invalid);
                }
            }
            let successor = next.filter(|_| {
                !generated
                    && previous
                        .as_ref()
                        .is_none_or(|(status, ..)| status != "done")
            });
            generated |= successor.is_some();
            let title = name(&title)?;
            changed(tx.execute("INSERT INTO tasks(id,workspace_id,board_id,title,status,due_day,recurrence,repeat_anchor,next_generated) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9) ON CONFLICT(id) DO UPDATE SET board_id=excluded.board_id,title=excluded.title,status=excluded.status,due_day=excluded.due_day,recurrence=excluded.recurrence,repeat_anchor=excluded.repeat_anchor,next_generated=excluded.next_generated WHERE tasks.workspace_id=excluded.workspace_id", params![id,workspace,board_id,title,status,due_day,recurrence,anchor,generated])?)?;
            if let Some(successor) = successor {
                tx.execute("INSERT INTO tasks(id,workspace_id,board_id,title,status,due_day,recurrence,repeat_anchor) VALUES (?1,?2,?3,?4,'todo',?5,?6,?7)", params![successor.id,workspace,board_id,title,successor.day,recurrence,anchor])?;
            }
        }
        Mutation::DeleteTask { id } => delete_named(tx, "tasks", workspace, &id)?,
        Mutation::Calendar { id, name: label } => {
            save_named(tx, "calendars", workspace, &id, &label)?
        }
        Mutation::DeleteCalendar { id } => delete_named(tx, "calendars", workspace, &id)?,
        Mutation::Event { event } => save_event(tx, workspace, event, false)?,
        Mutation::ImportEvents { events } => {
            for event in events {
                save_event(tx, workspace, event, true)?;
            }
        }
        Mutation::DeleteEvent { id } => delete_named(tx, "events", workspace, &id)?,
    }
    Ok(Value::Null)
}

fn save_named(tx: &Transaction, table: &str, workspace: &str, id: &str, label: &str) -> Result<()> {
    valid_id(id)?;
    changed(tx.execute(&format!("INSERT INTO {table} VALUES (?1,?2,?3) ON CONFLICT(id) DO UPDATE SET name=excluded.name WHERE {table}.workspace_id=excluded.workspace_id"), params![id,workspace,name(label)?])?)
}

fn delete_named(tx: &Transaction, table: &str, workspace: &str, id: &str) -> Result<()> {
    changed(tx.execute(
        &format!("DELETE FROM {table} WHERE workspace_id=?1 AND id=?2"),
        params![workspace, id],
    )?)
}
