//! Local transaction boundary for note destinations, folder preferences and Kanban.
use super::{apply, changed, exists, name, valid_folder, valid_id};
use crate::model::{BoardAction, Error, Mutation, Result};
use rusqlite::{params, Transaction};
use uuid::Uuid;

const TREE: &str = "WITH RECURSIVE tree(id) AS (
    SELECT id FROM folders WHERE id=?2 AND workspace_id=?1
    UNION SELECT f.id FROM folders f JOIN tree t ON t.id=f.parent_id WHERE f.workspace_id=?1
)";

pub(super) fn path_targets(
    tx: &Transaction,
    ws: &str,
    id: &str,
    folder: bool,
) -> Result<std::collections::HashSet<String>> {
    let predicate = if folder { "folder_id IN tree" } else { "id=?2" };
    let mut statement=tx.prepare(&format!("{TREE} SELECT id FROM notes WHERE workspace_id=?1 AND deleted_at IS NULL AND day IS NULL AND area!='templates' AND {predicate}"))?;
    let ids = statement
        .query_map(params![ws, id], |row| row.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    Ok(ids)
}

pub(crate) fn validate_restored_tree(tx: &Transaction) -> Result<()> {
    if exists(tx,"WITH RECURSIVE reachable(id) AS (
        SELECT id FROM folders WHERE parent_id IS NULL UNION
        SELECT f.id FROM folders f JOIN reachable r ON r.id=f.parent_id
    ) SELECT EXISTS(
        SELECT 1 FROM folders WHERE id NOT IN reachable
        UNION ALL SELECT 1 FROM folders f JOIN folders p ON p.id=f.parent_id WHERE p.area<>f.area OR p.filter IS NOT NULL
        UNION ALL SELECT 1 FROM notes n JOIN folders f ON n.folder_id=f.id WHERE n.area<>f.area OR f.filter IS NOT NULL
        UNION ALL SELECT 1 FROM card_positions p JOIN notes n ON n.id=p.note_id WHERE n.folder_id IS NOT p.folder_id OR p.column_id IS NULL
    )",[])? {return Err(Error::Backup)}
    Ok(())
}

pub(super) fn delete_workspace(tx: &Transaction, id: &str) -> Result<()> {
    valid_id(id)?;
    let system_workspace = super::system_workspace(tx)?;
    if id == system_workspace {
        return Err(Error::Invalid);
    }
    for table in ["boards", "notes", "folders"] {
        if exists(
            tx,
            &format!("SELECT EXISTS(SELECT 1 FROM {table} WHERE workspace_id=?1)"),
            [id],
        )? {
            return Err(Error::NotEmpty);
        }
    }
    // A calendar is independent of the workspace whose FK anchors its events.
    // The last link follows the calendar back to the personal workspace.
    let mut statement = tx.prepare("SELECT id FROM calendars WHERE workspace_id=?1")?;
    let calendars = statement
        .query_map([id], |r| r.get::<_, String>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    for calendar in calendars {
        let mut query = tx.prepare(
            "SELECT workspace_id FROM calendar_links WHERE calendar_id=?1 ORDER BY rowid",
        )?;
        let mut spaces = query
            .query_map([&calendar], |r| r.get::<_, String>(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        if spaces.is_empty() {
            spaces.push(system_workspace.clone());
        }
        super::meetings::set_spaces(tx, &calendar, id, spaces)?;
    }
    changed(tx.execute("DELETE FROM workspaces WHERE id=?1", [id])?)?;
    tx.execute(
        "DELETE FROM workspace_preferences WHERE id=1 AND default_workspace_id=?1",
        [id],
    )?;
    Ok(())
}

pub(super) fn area(
    tx: &Transaction,
    ws: &str,
    parent: Option<&str>,
    requested: Option<&str>,
) -> Result<String> {
    valid_id(ws)?;
    valid_folder(tx, ws, parent)?;
    if let Some(parent) = parent {
        let inherited: String =
            tx.query_row("SELECT area FROM folders WHERE id=?1", [parent], |r| {
                r.get(0)
            })?;
        if requested.is_some_and(|a| a != inherited) {
            return Err(Error::Invalid);
        }
        return Ok(inherited);
    }
    match requested.unwrap_or("notes") {
        a @ ("notes" | "archive" | "templates") => Ok(a.to_owned()),
        _ => Err(Error::Invalid),
    }
}

pub(super) fn unique_name(
    tx: &Transaction,
    ws: &str,
    id: &str,
    parent: Option<&str>,
    area: &str,
    label: &str,
) -> Result<()> {
    if matches!(label, "." | "..")
        || label.contains(['/', '\\'])
        || label.chars().any(char::is_control)
        || label.encode_utf16().count() > 200
    {
        return Err(Error::Invalid);
    }
    let mut statement = tx.prepare(
        "SELECT name FROM folders WHERE workspace_id=?1 AND id<>?2 AND parent_id IS ?3 AND area=?4",
    )?;
    let key = label.to_lowercase();
    for row in statement.query_map(params![ws, id, parent, area], |r| r.get::<_, String>(0))? {
        if row?.to_lowercase() == key {
            return Err(Error::Conflict);
        }
    }
    Ok(())
}

pub(super) fn folder(
    tx: &Transaction,
    ws: &str,
    id: &str,
    parent: Option<&str>,
    label: &str,
    filter: Option<&str>,
    board: bool,
) -> Result<()> {
    valid_id(id)?;
    let label = name(label)?;
    let existing = exists(
        tx,
        "SELECT EXISTS(SELECT 1 FROM folders WHERE workspace_id=?1 AND id=?2)",
        params![ws, id],
    )?;
    if existing {
        // Renames cannot change parent, area or saved-search semantics.
        let current: String = tx.query_row(
            "SELECT area FROM folders WHERE id=?1 AND parent_id IS ?2 AND filter IS ?3",
            params![id, parent, filter],
            |r| r.get(0),
        )?;
        unique_name(tx, ws, id, parent, &current, label)?;
        changed(tx.execute("UPDATE folders SET name=?2 WHERE id=?1", params![id, label])?)?;
    } else {
        if area(tx, ws, parent, None)? != "notes" {
            return Err(Error::Invalid);
        }
        unique_name(tx, ws, id, parent, "notes", label)?;
        tx.execute(
            "INSERT INTO folders(id,workspace_id,parent_id,name,filter) VALUES (?1,?2,?3,?4,?5)",
            params![id, ws, parent, label, filter],
        )?;
        if let Some(parent) = parent {
            expand(tx, ws, parent, true)?;
        }
    }
    if board {
        view(tx, ws, id, "BOARD")?;
    }
    Ok(())
}

pub(super) fn move_folder(
    tx: &Transaction,
    ws: &str,
    id: &str,
    parent: Option<&str>,
    requested: Option<&str>,
    dest: &str,
) -> Result<()> {
    let a = area(tx, dest, parent, requested)?;
    if a == "templates"
        || exists(
            tx,
            &format!("{TREE} SELECT EXISTS(SELECT 1 FROM tree WHERE id=?3)"),
            params![ws, id, parent],
        )?
    {
        return Err(Error::Invalid);
    }
    let label: String = tx.query_row(
        "SELECT name FROM folders WHERE workspace_id=?1 AND id=?2",
        params![ws, id],
        |r| r.get(0),
    )?;
    unique_name(tx, dest, id, parent, &a, &label)?;
    // Related rows must cross spaces together. Previously trashed notes stay in their source space.
    tx.execute_batch("PRAGMA defer_foreign_keys=ON")?;
    if ws != dest {
        tx.execute(&format!("{TREE} UPDATE notes SET folder_id=NULL WHERE folder_id IN tree AND deleted_at IS NOT NULL"),params![ws,id])?;
    }
    tx.execute(
        &format!("{TREE} UPDATE notes SET workspace_id=?3,area=?4 WHERE folder_id IN tree"),
        params![ws, id, dest, a],
    )?;
    changed(tx.execute(&format!("{TREE} UPDATE folders SET workspace_id=?3,area=?4,parent_id=CASE WHEN id=?2 THEN ?5 ELSE parent_id END WHERE id IN tree"),params![ws,id,dest,a,parent])?)?;
    if let Some(parent) = parent {
        expand(tx, dest, parent, true)?;
    }
    if ws != dest {
        reconcile_links(tx, ws, dest)?;
    }
    Ok(())
}

// Match KakDela's source locator semantics: keep UUID identity within the
// workspace and an opaque token across workspaces. Only the binding metadata
// changes, including in history. Note text, revisions and edit times are stable.
fn reconcile_links(tx: &Transaction, ws: &str, dest: &str) -> Result<()> {
    for (table, source_id) in [("notes", "v.id"), ("note_versions", "v.note_id")] {
        let mut query = tx.prepare(&format!(
            "SELECT DISTINCT v.rowid,n.workspace_id,v.wiki_bindings
          FROM {table} v JOIN notes n ON n.id={source_id}
          JOIN json_each(v.wiki_bindings) b
          LEFT JOIN moved_wiki_links l ON l.alias_id=b.value->>'targetId'
          JOIN notes t ON t.id=coalesce(l.target_id,b.value->>'targetId')
          WHERE n.workspace_id IN (?1,?2) AND t.day IS NULL AND
          ((l.alias_id IS NULL AND t.workspace_id<>n.workspace_id)
          OR (l.alias_id IS NOT NULL AND t.workspace_id=n.workspace_id))"
        ))?;
        let rows = query
            .query_map(params![ws, dest], |r| {
                Ok((
                    r.get::<_, i64>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                ))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let mut update = tx.prepare(&format!(
            "UPDATE {table} SET wiki_bindings=?1 WHERE rowid=?2"
        ))?;
        for (row, workspace, encoded) in rows {
            let mut bindings: Vec<crate::model::WikiBinding> =
                serde_json::from_str(&encoded).map_err(|_| Error::Database)?;
            for binding in &mut bindings {
                let target = &binding.target_id;
                tx.execute(
                    "INSERT OR IGNORE INTO moved_wiki_links(target_id,alias_id)
                  SELECT id,?3 FROM notes WHERE id=?1 AND workspace_id<>?2 AND day IS NULL",
                    params![target, workspace, Uuid::new_v4().to_string()],
                )?;
                binding.target_id = tx.query_row(
                    "SELECT coalesce((
                    SELECT CASE WHEN t.workspace_id=?2 THEN t.id ELSE l.alias_id END
                    FROM moved_wiki_links l JOIN notes t ON t.id=l.target_id
                    WHERE l.alias_id=?1 OR l.target_id=?1),?1)",
                    params![target, workspace],
                    |r| r.get(0),
                )?;
            }
            update.execute(params![
                serde_json::to_string(&bindings).map_err(|_| Error::Database)?,
                row
            ])?;
        }
    }
    Ok(())
}

pub(crate) fn validate_aliases(tx: &Transaction) -> Result<()> {
    let mut aliases = tx.prepare(
        "SELECT l.alias_id,t.day,n.id FROM moved_wiki_links l
        LEFT JOIN notes t ON t.id=l.target_id LEFT JOIN notes n ON n.id=l.alias_id",
    )?;
    let mut rows = aliases.query([])?;
    while let Some(row) = rows.next()? {
        valid_id(&row.get::<_, String>(0)?).map_err(|_| Error::Backup)?;
        if row.get::<_, Option<String>>(1)?.is_some() || row.get::<_, Option<String>>(2)?.is_some()
        {
            return Err(Error::Backup);
        }
    }
    Ok(())
}

pub(super) fn move_note(
    tx: &Transaction,
    ws: &str,
    id: &str,
    parent: Option<&str>,
    requested: Option<&str>,
    dest: &str,
) -> Result<()> {
    let a = area(tx, dest, parent, requested)?;
    changed(tx.execute("UPDATE notes SET folder_id=?3,area=?4,workspace_id=?5 WHERE workspace_id=?1 AND id=?2 AND day IS NULL AND deleted_at IS NULL",params![ws,id,parent,a,dest])?)?;
    if let Some(parent) = parent {
        expand(tx, dest, parent, true)?;
    }
    if ws != dest {
        reconcile_links(tx, ws, dest)?;
    }
    Ok(())
}

pub(super) fn delete_folder(tx: &Transaction, ws: &str, id: &str, recursive: bool) -> Result<()> {
    if !recursive && exists(tx,"SELECT EXISTS(SELECT 1 FROM folders WHERE workspace_id=?1 AND parent_id=?2 UNION SELECT 1 FROM notes WHERE workspace_id=?1 AND folder_id=?2 AND deleted_at IS NULL)",params![ws,id])? {return Err(Error::NotEmpty)}
    tx.execute(&format!("{TREE} UPDATE notes SET folder_id=NULL,deleted_at=coalesce(deleted_at,strftime('%Y-%m-%dT%H:%M:%fZ','now')) WHERE folder_id IN tree"),params![ws,id])?;
    changed(tx.execute(
        &format!("{TREE} DELETE FROM folders WHERE id IN tree"),
        params![ws, id],
    )?)
}

pub(super) fn expand(tx: &Transaction, ws: &str, id: &str, expanded: bool) -> Result<()> {
    valid_folder(tx, ws, Some(id))?;
    tx.execute("INSERT INTO folder_preferences(folder_id,expanded) VALUES(?1,?2) ON CONFLICT(folder_id) DO UPDATE SET expanded=excluded.expanded",params![id,expanded])?;
    Ok(())
}

pub(super) fn view(tx: &Transaction, ws: &str, id: &str, mode: &str) -> Result<()> {
    if area(tx, ws, Some(id), None)? != "notes" || !matches!(mode, "LIST" | "BOARD") {
        return Err(Error::Invalid);
    }
    tx.execute("INSERT INTO folder_preferences(folder_id,view_mode) VALUES(?1,?2) ON CONFLICT(folder_id) DO UPDATE SET view_mode=excluded.view_mode",params![id,mode])?;
    if mode == "BOARD"
        && !exists(
            tx,
            "SELECT EXISTS(SELECT 1 FROM kanban_columns WHERE folder_id=?1)",
            [id],
        )?
    {
        let labels = if exists(tx, "SELECT language IS 'ru' FROM settings", [])? {
            ["Запланировано", "В работе", "Готово"]
        } else {
            ["Planned", "In progress", "Done"]
        };
        for (position, label) in labels.iter().enumerate() {
            tx.execute(
                "INSERT INTO kanban_columns VALUES(?1,?2,?3,?4)",
                params![Uuid::new_v4().to_string(), id, label, position as i64],
            )?;
        }
    }
    Ok(())
}

fn column_name(label: &str) -> Result<&str> {
    let label = name(label)?;
    if label.encode_utf16().count() > 200 {
        return Err(Error::Invalid);
    }
    Ok(label)
}

pub(super) fn board(tx: &Transaction, ws: &str, folder: &str, action: BoardAction) -> Result<()> {
    if area(tx, ws, Some(folder), None)? != "notes" {
        return Err(Error::Invalid);
    }
    let mut statement =
        tx.prepare("SELECT id FROM kanban_columns WHERE folder_id=?1 ORDER BY position,id")?;
    let mut columns = statement
        .query_map([folder], |r| r.get::<_, String>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    if columns.is_empty() {
        return Err(Error::Missing);
    }
    match action {
        BoardAction::AddColumn { id, name } => {
            valid_id(&id)?;
            tx.execute("INSERT INTO kanban_columns SELECT ?1,?2,?3,max(position)+1 FROM kanban_columns WHERE folder_id=?2",params![id,folder,column_name(&name)?])?;
        }
        BoardAction::RenameColumn { id, name } => {
            changed(tx.execute(
                "UPDATE kanban_columns SET name=?3 WHERE folder_id=?1 AND id=?2",
                params![folder, id, column_name(&name)?],
            )?)?;
        }
        BoardAction::OrderColumn { id, before_id } => {
            let current = columns
                .iter()
                .position(|v| v == &id)
                .ok_or(Error::Missing)?;
            if before_id.as_ref() == Some(&id) {
                return Ok(());
            }
            columns.remove(current);
            let index = match before_id {
                None => columns.len(),
                Some(before) => columns
                    .iter()
                    .position(|v| *v == before)
                    .ok_or(Error::Missing)?,
            };
            columns.insert(index, id);
            for (position, column) in columns.iter().enumerate() {
                tx.execute(
                    "UPDATE kanban_columns SET position=?2 WHERE id=?1 AND position<>?2",
                    params![column, position as i64],
                )?;
            }
        }
        BoardAction::DeleteColumn { id } => {
            if columns.len() == 1 {
                return Err(Error::NotEmpty);
            }
            changed(tx.execute(
                "DELETE FROM kanban_columns WHERE folder_id=?1 AND id=?2",
                params![folder, id],
            )?)?;
        }
        BoardAction::CreateCard {
            id,
            column_id,
            title,
        } => {
            apply(
                tx,
                ws,
                Mutation::CreateNote {
                    id: id.clone(),
                    folder_id: Some(folder.to_owned()),
                    day: None,
                    area: None,
                    title: (!title.trim().is_empty()).then_some(title),
                },
            )?;
            position(tx, folder, &id, Some(&column_id), None)?;
        }
        BoardAction::MoveCard {
            id,
            column_id,
            before_id,
        } => {
            if !exists(tx,"SELECT EXISTS(SELECT 1 FROM notes WHERE folder_id=?1 AND id=?2 AND deleted_at IS NULL)",params![folder,id])? {return Err(Error::Missing)}
            position(tx, folder, &id, column_id.as_deref(), before_id.as_deref())?;
        }
    }
    Ok(())
}

fn position(
    tx: &Transaction,
    folder: &str,
    id: &str,
    column: Option<&str>,
    before: Option<&str>,
) -> Result<()> {
    let Some(column) = column else {
        if before.is_some() {
            return Err(Error::Invalid);
        }
        tx.execute("DELETE FROM card_positions WHERE note_id=?1", [id])?;
        return Ok(());
    };
    if before == Some(id)
        && exists(
            tx,
            "SELECT EXISTS(SELECT 1 FROM card_positions WHERE note_id=?1 AND column_id=?2)",
            params![id, column],
        )?
    {
        return Ok(());
    }
    let mut statement=tx.prepare("SELECT note_id,position FROM card_positions JOIN notes ON note_id=id WHERE column_id=?1 AND note_id<>?2 AND deleted_at IS NULL ORDER BY position,note_id")?;
    let siblings = statement
        .query_map(params![column, id], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, f64>(1)?))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let index = match before {
        None => siblings.len(),
        Some(key) => siblings
            .iter()
            .position(|v| v.0 == key)
            .ok_or(Error::Missing)?,
    };
    let left = if index == 0 {
        0.0
    } else {
        siblings[index - 1].1
    };
    let right = siblings.get(index).map_or(left + 2048.0, |v| v.1);
    let mut rank = left + (right - left) / 2.0;
    if rank <= left || rank >= right || !rank.is_finite() {
        for (i, (note, _)) in siblings.iter().enumerate() {
            tx.execute(
                "UPDATE card_positions SET position=?2 WHERE note_id=?1",
                params![note, (i as i64 + 1) * 1024],
            )?;
        }
        rank = (index * 1024 + 512) as f64;
    }
    tx.execute("INSERT INTO card_positions VALUES(?1,?2,?3,?4) ON CONFLICT(note_id) DO UPDATE SET column_id=excluded.column_id,position=excluded.position",params![id,folder,column,rank])?;
    Ok(())
}
