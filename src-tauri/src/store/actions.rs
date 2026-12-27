//! Native preconditions, forward mutations and guarded inverses.
//! No model or IPC argument is ever deserialized as a general Mutation.
use super::{apply, valid_day, valid_id, work, Error, Mutation, Result};
use crate::model::BoardAction;
use rusqlite::{params, Connection, OptionalExtension, Transaction};
use serde::Deserialize;
use serde_json::{json, Value};
use uuid::Uuid;

#[derive(Deserialize)]
#[serde(
    tag = "type",
    rename_all = "snake_case",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum Input {
    CreateNote {
        space_id: String,
        folder_id: Option<String>,
        title: String,
        markdown: String,
    },
    EditNote {
        target: Target,
        change: Edit,
    },
    UpdateTask {
        task_id: String,
        change: Task,
    },
    MoveCard {
        space_id: String,
        folder_id: String,
        note_id: String,
        column_id: Option<String>,
        before_id: Option<String>,
    },
}
#[derive(Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "lowercase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum Target {
    Regular { space_id: String, note_id: String },
    Journal { space_id: String, date: String },
}
#[derive(Deserialize)]
#[serde(tag = "operation", rename_all = "lowercase", deny_unknown_fields)]
enum Edit {
    Append {
        text: String,
    },
    Insert {
        start: usize,
        end: usize,
        expected: String,
        text: String,
    },
    Replace {
        start: usize,
        end: usize,
        expected: String,
        text: String,
    },
    Delete {
        start: usize,
        end: usize,
        expected: String,
    },
}
#[derive(Deserialize)]
#[serde(
    tag = "action",
    rename_all = "lowercase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum Task {
    Status { status: String },
    Schedule { planned_date: Value },
}

fn uuid() -> String {
    Uuid::new_v4().to_string()
}
fn parse<T: serde::de::DeserializeOwned>(v: &Value) -> Result<T> {
    serde_json::from_value(v.clone()).map_err(|_| Error::Invalid)
}
fn get<'a>(v: &'a Value, k: &str) -> Result<&'a str> {
    v[k].as_str().ok_or(Error::Invalid)
}
fn ensure(v: bool) -> Result<()> {
    if v {
        Ok(())
    } else {
        Err(Error::Conflict)
    }
}
fn check_text(s: &str) -> Result<()> {
    ensure(!s.contains('\0') && s.encode_utf16().count() <= 100000)
}
fn check_title(s: &str) -> Result<()> {
    ensure(
        !s.trim().is_empty()
            && s.trim() == s
            && s.encode_utf16().count() <= 200
            && !s.chars().any(char::is_control),
    )
}
fn one(db: &Connection, sql: &str, params: impl rusqlite::Params) -> Result<Value> {
    let raw: String = db
        .query_row(sql, params, |r| r.get(0))
        .optional()?
        .ok_or(Error::Missing)?;
    serde_json::from_str(&raw).map_err(|_| Error::Invalid)
}
fn note(db: &Connection, ws: &str, id: &str) -> Result<Value> {
    valid_id(id)?;
    one(db,"SELECT json_object('id',id,'title',title,'markdown',markdown,'revision',revision,'epoch',task_epoch,'day',day,'folderId',folder_id,
 'checklist',json(checklist),'wikiBindings',json(wiki_bindings),
 'tags',json((SELECT json_group_array(value ORDER BY value) FROM references_index WHERE note_id=n.id AND kind='tag')),
 'links',json((SELECT json_group_array(value ORDER BY value) FROM references_index WHERE note_id=n.id AND kind='wiki')),
 'meetings',json((SELECT json_group_array(event_id ORDER BY event_id) FROM meeting_notes JOIN chat_events e ON e.id=event_id WHERE meeting_notes.note_id=n.id)),
 'incoming',json((SELECT json_group_array(src.id ORDER BY src.id) FROM notes src,json_each(src.wiki_bindings) b WHERE src.workspace_id=n.workspace_id AND src.deleted_at IS NULL AND b.value->>'targetId'=n.id)),
 'column', (SELECT column_id FROM card_positions WHERE note_id=n.id),
 'position',(SELECT position FROM card_positions WHERE note_id=n.id))
 FROM notes n WHERE workspace_id=? AND id=? AND deleted_at IS NULL AND area='notes'",params![ws,id])
}
fn location(db: &Connection, ws: &str, folder: Option<&str>) -> Result<Value> {
    valid_id(ws)?;
    if let Some(id) = folder {
        valid_id(id)?
    }
    one(db,"SELECT json_object('space',w.name,'location',coalesce(f.name,''),'parent',f.parent_id,'folderId',f.id,'spaceId',w.id)
 FROM workspaces w LEFT JOIN folders f ON w.id=f.workspace_id AND f.id=?2 AND f.area='notes' AND f.filter IS NULL
 WHERE w.id=?1 AND (?2 IS NULL OR f.id IS NOT NULL)",params![ws,folder])
}
fn placement(
    db: &Connection,
    ws: &str,
    folder: &str,
    id: &str,
    from: Option<&str>,
    to: Option<&str>,
) -> Result<Value> {
    one(db,"SELECT json_object('columnId',p.column_id,
 'next',(SELECT cp.note_id FROM card_positions cp JOIN notes m ON m.id=cp.note_id WHERE cp.column_id=p.column_id AND m.deleted_at IS NULL AND (cp.position,cp.note_id)>(p.position,n.id) ORDER BY cp.position,cp.note_id LIMIT 1),
 'columns',json((SELECT json_group_array(json_object('id',id,'name',name) ORDER BY position,id) FROM kanban_columns WHERE folder_id=?2 AND id IN (?4,?5))),
 'order',json((SELECT json_group_array(json_array(m.id,cp.column_id,cp.position) ORDER BY cp.column_id,cp.position,m.id) FROM notes m LEFT JOIN card_positions cp ON cp.note_id=m.id WHERE m.folder_id=?2 AND m.deleted_at IS NULL AND (cp.column_id IS ?4 OR cp.column_id IS ?5))))
 FROM notes n JOIN folder_preferences f ON f.folder_id=n.folder_id AND f.view_mode='BOARD'
 LEFT JOIN card_positions p ON p.note_id=n.id WHERE n.workspace_id=?1 AND n.folder_id=?2 AND n.id=?3 AND n.deleted_at IS NULL",params![ws,folder,id,from,to])
}
fn offset(text: &str, index: usize) -> Result<usize> {
    let mut pos = 0;
    for (i, c) in text.char_indices() {
        if pos == index {
            return Ok(i);
        }
        pos += c.len_utf16();
    }
    ensure(pos == index)?;
    Ok(text.len())
}
fn edit(text: &str, change: Edit, preview: &mut Value) -> Result<String> {
    let (start, end, expected, added) = match change {
        Edit::Append { text: added } => {
            preview["append"] = json!(true);
            (text.len(), text.len(), String::new(), added)
        }
        Edit::Insert {
            start,
            end,
            expected,
            text: added,
        } => {
            ensure(start == end)?;
            (offset(text, start)?, offset(text, end)?, expected, added)
        }
        Edit::Replace {
            start,
            end,
            expected,
            text: added,
        } => (offset(text, start)?, offset(text, end)?, expected, added),
        Edit::Delete {
            start,
            end,
            expected,
        } => (
            offset(text, start)?,
            offset(text, end)?,
            expected,
            String::new(),
        ),
    };
    ensure(text.get(start..end) == Some(&expected) && expected != added)?;
    let result = format!("{}{}{}", &text[..start], added, &text[end..]);
    check_text(&result)?;
    let old = work::markers(text);
    let new = work::markers(&result);
    ensure(
        (new.len() == old.len() || start == text.len())
            && old
                .iter()
                .zip(new)
                .all(|(a, b)| a.text == b.text && a.marker == b.marker),
    )?;
    ensure(!expected.contains("[[") && !added.contains("[["))?;
    preview["removed"] = json!(expected);
    preview["markdown"] = json!(added);
    preview["contextBefore"] = json!(&text[..start]);
    preview["contextAfter"] = json!(&text[end..]);
    Ok(result)
}
fn new_note(id: &str, day: Option<&str>) -> Value {
    json!({"id":id,"create":true,"day":day,"revision":0,"epoch":0,"markdown":"","checklist":[],"wikiBindings":[],"tags":[],"links":[]})
}
fn column(board: &Value, id: Option<&str>) -> Result<Value> {
    let Some(id) = id else { return Ok(json!("")) };
    board["columns"]
        .as_array()
        .and_then(|list| list.iter().find(|c| c["id"] == id))
        .map(|c| c["name"].clone())
        .ok_or(Error::Missing)
}

pub fn prepare(db: &Connection, scope: &work::Scope, input: Value) -> Result<Value> {
    let action: Input = parse(&input)?;
    let mut p = json!({"today":scope.today,"id":uuid(),"input":input,"preview":{},"before":[]});
    let mut preview = json!({});
    let (ws, folder, id, kind) = match action {
        Input::CreateNote {
            space_id,
            folder_id,
            title,
            markdown,
        } => {
            check_title(&title)?;
            check_text(&markdown)?;
            preview["title"] = json!(title);
            preview["markdown"] = json!(markdown);
            let id = uuid();
            p["before"] = json!([new_note(&id, None)]);
            p["markdown"] = json!(markdown);
            (space_id, folder_id, id, "create")
        }
        Input::EditNote { target, change } => {
            let (ws, n) = match target {
                Target::Regular { space_id, note_id } => {
                    ensure(scope.spaces.contains(&space_id))?;
                    let n = note(db, &space_id, &note_id)?;
                    ensure(n["day"].is_null())?;
                    (space_id, n)
                }
                Target::Journal { space_id, date } => {
                    ensure(scope.spaces.contains(&space_id))?;
                    valid_day(db, &date)?;
                    let id:Option<String>=db.query_row("SELECT id FROM notes WHERE workspace_id=? AND day=? AND deleted_at IS NULL",params![space_id,date],|r|r.get(0)).optional()?;
                    let n = if let Some(id) = id {
                        note(db, &space_id, &id)?
                    } else {
                        ensure(matches!(change, Edit::Append { .. }))?;
                        preview["createsEntry"] = json!(true);
                        new_note(&uuid(), Some(&date))
                    };
                    (space_id, n)
                }
            };
            let md = edit(get(&n, "markdown")?, change, &mut preview)?;
            preview["title"] = n["day"].as_str().map_or(n["title"].clone(), |v| json!(v));
            p["markdown"] = json!(md);
            p["before"] = json!([n]);
            (ws, parse(&n["folderId"])?, get(&n, "id")?.into(), "edit")
        }
        Input::MoveCard {
            space_id,
            folder_id,
            note_id,
            column_id,
            before_id,
        } => {
            ensure(scope.spaces.contains(&space_id))?;
            let n = note(db, &space_id, &note_id)?;
            let board = placement(
                db,
                &space_id,
                &folder_id,
                &note_id,
                n["column"].as_str(),
                column_id.as_deref(),
            )?;
            ensure(board["columnId"] != json!(column_id) || board["next"] != json!(before_id))?;
            if let Some(before) = before_id {
                ensure(before != note_id && column_id.is_some())?;
                let anchor = note(db, &space_id, &before)?;
                ensure(anchor["column"] == json!(column_id) && anchor["folderId"] == folder_id)?;
                preview["anchor"] = anchor["title"].clone();
            }
            preview["title"] = n["title"].clone();
            preview["before"] = column(&board, board["columnId"].as_str())?;
            preview["after"] = column(&board, column_id.as_deref())?;
            p["board"] = board;
            p["before"] = json!([n]);
            (space_id, Some(folder_id), note_id, "move")
        }
        Input::UpdateTask { task_id, change } => {
            valid_id(&task_id)?;
            let rows=super::array(db,"SELECT json_object('space',n.workspace_id,'id',n.id,'ordinal',b.key) FROM notes n,json_each(n.checklist) b WHERE n.workspace_id IN (SELECT value FROM json_each(?)) AND n.deleted_at IS NULL AND n.area='notes' AND b.value->>'id'=? LIMIT 2",params![json!(scope.spaces).to_string(),task_id])?;
            ensure(rows.len() == 1)?;
            let ws = get(&rows[0], "space")?.to_owned();
            let id = get(&rows[0], "id")?.to_owned();
            let n = note(db, &ws, &id)?;
            let i: usize = parse(&rows[0]["ordinal"])?;
            let task = work::markers(get(&n, "markdown")?);
            ensure(task.len() == n["checklist"].as_array().ok_or(Error::Invalid)?.len())?;
            let marker = task.get(i).ok_or(Error::Invalid)?;
            let meta = &n["checklist"][i];
            let date = if n["day"].is_null() {
                &meta["plannedDate"]
            } else {
                &n["day"]
            };
            let mut before = json!({"status":marker.status()});
            let mut after = before.clone();
            match change {
                Task::Status { status } => {
                    ensure(
                        matches!(status.as_str(), "OPEN" | "DONE" | "CANCELED")
                            && marker.status() != status,
                    )?;
                    after["status"] = json!(status)
                }
                Task::Schedule { planned_date } => {
                    if !planned_date.is_null() {
                        valid_day(db, planned_date.as_str().ok_or(Error::Invalid)?)?
                    }
                    ensure(
                        date != &planned_date && (n["day"].is_null() || !planned_date.is_null()),
                    )?;
                    before["date"] = date.clone();
                    after["date"] = planned_date;
                }
            }
            preview["title"] = json!(marker.text);
            preview["sourceTitle"] = if n["day"].is_null() {
                n["title"].clone()
            } else {
                n["day"].clone()
            };
            preview["taskId"] = json!(task_id);
            preview["task"] = json!({"before":before,"after":after});
            p["before"] = json!([n]);
            p["ordinal"] = json!(i);
            (ws, parse(&n["folderId"])?, id, "task")
        }
    };
    ensure(scope.spaces.contains(&ws))?;
    let loc = location(db, &ws, folder.as_deref())?;
    preview["space"] = loc["space"].clone();
    preview["location"] = loc["location"].clone();
    preview["spaceId"] = json!(ws);
    preview["folderId"] = json!(folder);
    preview["kind"] = json!(kind);
    preview["id"] = p["id"].clone();
    p["location"] = loc;
    p["preview"] = preview;
    p["target"] = json!(id);
    Ok(p)
}

fn media(md: &str) -> Vec<String> {
    use pulldown_cmark::{Event, Parser, Tag};
    Parser::new(md)
        .filter_map(|ev| match ev {
            Event::Start(
                Tag::Image {
                    dest_url, title, ..
                }
                | Tag::Link {
                    dest_url, title, ..
                },
            ) if dest_url.starts_with("/api/") => Some(format!("{dest_url}\0{title}")),
            _ => None,
        })
        .collect()
}
fn patch(n: &Value) -> Value {
    json!({"id":n["id"],"day":n["day"],"revision":n["revision"],"epoch":n["epoch"],"create":n["create"]==true,"markdown":n["markdown"],"tags":n["tags"],"links":n["links"],"checklist":n["checklist"],"wikiBindings":n["wikiBindings"]})
}
fn validate_patch(n: &Value, v: &Value) -> Result<()> {
    let before = patch(n);
    for key in ["id", "revision", "epoch", "create", "day"] {
        ensure(before[key] == v[key])?
    }
    let md = get(v, "markdown")?;
    check_text(md)?;
    ensure(work::markers(md).len() == v["checklist"].as_array().ok_or(Error::Invalid)?.len())?;
    parse::<crate::model::ChecklistChange>(v)?;
    Ok(())
}
fn append(base: &str, block: &str) -> String {
    let nl = if base.contains("\r\n") { "\r\n" } else { "\n" };
    let sep = if base.is_empty() || base.ends_with(&format!("{nl}{nl}")) {
        String::new()
    } else if base.ends_with(nl) {
        nl.to_string()
    } else {
        format!("{nl}{nl}")
    };
    let portable = block
        .trim_end_matches(['\n', '\r'])
        .replace("\r\n", "\n")
        .replace('\n', nl);
    format!("{base}{sep}{portable}{nl}")
}
fn validate_task(db: &Connection, p: &mut Value, changes: &[Value]) -> Result<()> {
    ensure((1..=2).contains(&changes.len()))?;
    let ws = get(&p["location"], "spaceId")?.to_owned();
    let n = p["before"][0].clone();
    let i: usize = parse(&p["ordinal"])?;
    let md = get(&n, "markdown")?;
    let markers = work::markers(md);
    let m = markers.get(i).ok_or(Error::Conflict)?;
    let mut entries = n["checklist"].as_array().ok_or(Error::Invalid)?.clone();
    let mut source = md.to_owned();
    let mut moved = vec![];
    let mut target_day = None;
    let mut detached = String::new();
    let after = p["preview"]["task"]["after"].clone();
    let line = md[..m.start].rfind('\n').map_or(0, |i| i + 1);
    let prefix = &md[line..m.start];
    let block = md[m.start..m.end]
        .lines()
        .enumerate()
        .map(|(i, l)| {
            if i == 0 {
                l
            } else {
                l.strip_prefix(prefix).unwrap_or(l)
            }
        })
        .collect::<Vec<_>>()
        .join("\n");
    let size = markers[i..].iter().take_while(|t| t.start < m.end).count();
    if let Some((_, children)) = block.split_once('\n') {
        if !children.trim().is_empty() {
            for k in ["before", "after"] {
                p["preview"]["task"][k]["children"] = json!(children);
            }
        }
    }
    let c = &changes[0];
    validate_patch(&n, c)?;
    if p["input"]["change"]["action"] == "schedule" {
        if n["day"].is_null() {
            entries[i]["plannedDate"] = after["date"].clone()
        } else {
            target_day = Some(get(&after, "date")?.to_owned());
            moved = entries.drain(i..i + size).collect();
            detached = block;
            // Markdown parsers may attach trailing blank separators to the item.
            let actual = get(c, "markdown")?;
            let suffix = actual.strip_prefix(&md[..line]).ok_or(Error::Conflict)?;
            ensure(md.ends_with(suffix) && suffix.len() <= md.len() - line)?;
            let end = md.len() - suffix.len();
            ensure(end >= m.at + 2 && md[line..end].trim_end() == md[line..m.end].trim_end())?;
            source = actual.to_owned();
        }
    } else {
        let status = get(&after, "status")?;
        let value = match status {
            "DONE" => "x",
            "CANCELED" => "-",
            "OPEN" => " ",
            _ => return Err(Error::Invalid),
        };
        source.replace_range(m.at..m.at + 1, value);
        if status != "OPEN" && !entries[i]["recurrence"].is_null() && entries[i]["nextId"].is_null()
        {
            let next = get(&c["checklist"][i], "nextId")?;
            valid_id(next)?;
            entries[i]["nextId"] = json!(next);
            let output = changes.last().ok_or(Error::Invalid)?["checklist"]
                .as_array()
                .ok_or(Error::Invalid)?;
            ensure(output.len() >= size)?;
            moved = output[output.len() - size..].to_vec();
            let date = get(&moved[0], "occurrenceDate")?.to_owned();
            valid_day(db, &date)?;
            let previous = entries[i]["occurrenceDate"]
                .as_str()
                .or(n["day"].as_str())
                .or(entries[i]["plannedDate"].as_str())
                .unwrap_or(get(p, "today")?);
            ensure(next_date(db, &entries[i]["recurrence"], previous)? == date)?;
            for child in moved.iter().skip(1) {
                for k in [
                    "nextId",
                    "seriesId",
                    "recurrence",
                    "occurrenceDate",
                    "plannedDate",
                ] {
                    ensure(child[k].is_null())?
                }
            }
            let mut first = entries[i].clone();
            first["id"] = json!(next);
            first["nextId"] = Value::Null;
            first["occurrenceDate"] = json!(date);
            if n["day"].is_null() {
                first["plannedDate"] = json!(date)
            } else {
                target_day = Some(date.clone())
            }
            ensure(moved[0] == first)?;
            for meta in &moved {
                let id = get(meta, "id")?;
                valid_id(id)?;
                ensure(
                    !db.prepare(
                        "SELECT 1 FROM notes,json_each(checklist) b WHERE b.value->>'id'=?",
                    )?
                    .exists([id])?,
                )?;
            }
            detached = block;
            detached.replace_range(m.at - m.start..m.at - m.start + 1, " ");
            p["preview"]["task"]["next"] = json!({"status":"OPEN","date":date});
        }
    }
    if let Some(day) = target_day {
        ensure(changes.len() == 2)?;
        let dest = &changes[1];
        let id = get(dest, "id")?;
        valid_id(id)?;
        let old = if dest["create"] == true {
            new_note(id, Some(&day))
        } else {
            note(db, &ws, id)?
        };
        ensure(old["day"] == day && id != get(&n, "id")?)?;
        validate_patch(&old, dest)?;
        ensure(dest["markdown"] == append(get(&old, "markdown")?, &detached))?;
        let mut metadata = old["checklist"].as_array().ok_or(Error::Invalid)?.clone();
        metadata.extend(moved);
        ensure(dest["checklist"] == json!(metadata))?;
        validate_bindings(
            &n,
            &old,
            changes,
            line,
            m.end,
            p["input"]["change"]["action"] == "schedule",
        )?;
        p["before"] = json!([n, old]);
        if p["input"]["change"]["action"] == "schedule" {
            p["preview"]["movedTo"] = json!(id);
        }
    } else {
        ensure(changes.len() == 1)?;
        if !moved.is_empty() {
            validate_bindings(&n, &n, changes, line, m.end, false)?;
            entries.extend(moved);
            source = append(&source, &detached)
        } else {
            ensure(c["wikiBindings"] == n["wikiBindings"])?
        }
    }
    ensure(c["markdown"] == source && c["checklist"] == json!(entries))?;
    Ok(())
}

pub fn finalize(db: &Connection, p: &mut Value, projection: Value) -> Result<()> {
    let first = &p["before"][0];
    match get(&p["preview"], "kind")? {
        "task" => {
            validate_task(db, p, projection.as_array().ok_or(Error::Invalid)?)?;
            p["changes"] = projection;
        }
        "edit" | "create" => {
            let mut change = patch(first);
            let md = get(p, "markdown")?;
            ensure(media(get(first, "markdown")?) == media(md))?;
            change["markdown"] = json!(md);
            for field in ["tags", "links"] {
                change[field] = projection[field].clone()
            }
            let count = work::markers(md).len();
            let entries = change["checklist"].as_array_mut().ok_or(Error::Invalid)?;
            while entries.len() < count {
                entries.push(json!({"id":uuid(),"plannedDate":null,"seriesId":null,"nextId":null,"occurrenceDate":null,"recurrence":null}));
            }
            validate_patch(first, &change)?;
            p["changes"] = json!([change]);
        }
        "move" => {}
        _ => return Err(Error::Invalid),
    }
    check_before(db, p)?;
    ensure(p.to_string().len() <= 1_000_000)
}

pub fn destination(
    db: &Connection,
    scope: &work::Scope,
    p: &mut Value,
    title: &str,
    ws: &str,
    folder: Option<&str>,
) -> Result<()> {
    ensure(p["input"]["type"] == "create_note" && scope.spaces.iter().any(|id| id == ws))?;
    check_title(title)?;
    let loc = location(db, ws, folder)?;
    for k in ["space", "location", "spaceId", "folderId"] {
        p["preview"][k] = loc[k].clone()
    }
    p["location"] = loc;
    for k in ["preview", "input"] {
        p[k]["title"] = json!(title)
    }
    p["input"]["spaceId"] = json!(ws);
    p["input"]["folderId"] = json!(folder);
    p["manual"] = json!(true);
    p["nonce"] = json!(uuid());
    Ok(())
}
fn check_before(db: &Connection, p: &Value) -> Result<()> {
    let loc = &p["location"];
    let ws = get(loc, "spaceId")?;
    ensure(location(db, ws, loc["folderId"].as_str())? == *loc)?;
    for n in p["before"].as_array().ok_or(Error::Invalid)? {
        let id = get(n, "id")?;
        if n["create"] == true {
            ensure(!db.prepare("SELECT 1 FROM notes WHERE id=? OR (day=? AND workspace_id=? AND deleted_at IS NULL)")?.exists(params![id,n["day"].as_str(),ws])?)?;
        } else {
            ensure(note(db, ws, id)? == *n)?
        }
    }
    if !p["board"].is_null() {
        ensure(
            placement(
                db,
                ws,
                get(loc, "folderId")?,
                get(p, "target")?,
                p["board"]["columnId"].as_str(),
                p["input"]["columnId"].as_str(),
            )? == p["board"],
        )?
    }
    Ok(())
}
fn live(db: &Connection, p: &Value) -> Result<Value> {
    let ws = get(&p["location"], "spaceId")?;
    let mut rows = vec![];
    for n in p["before"].as_array().ok_or(Error::Invalid)? {
        rows.push(note(db, ws, get(n, "id")?)?)
    }
    let board = if p["board"].is_null() {
        Value::Null
    } else {
        placement(
            db,
            ws,
            get(&p["location"], "folderId")?,
            get(p, "target")?,
            p["board"]["columnId"].as_str(),
            p["input"]["columnId"].as_str(),
        )?
    };
    Ok(
        json!({"notes":rows,"board":board,"location":location(db,ws,p["location"]["folderId"].as_str())?}),
    )
}
fn relocate(tx: &Transaction, ws: &str, p: &Value, undo: bool) -> Result<()> {
    let target = if undo { &p["board"] } else { &p["input"] };
    let action = BoardAction::MoveCard {
        id: get(p, "target")?.into(),
        column_id: parse(&target["columnId"])?,
        before_id: parse(&target[if undo { "next" } else { "beforeId" }])?,
    };
    apply(
        tx,
        ws,
        Mutation::Kanban {
            folder_id: get(&p["location"], "folderId")?.into(),
            action,
        },
    )?;
    Ok(())
}
pub fn perform(tx: &Transaction, p: &Value) -> Result<String> {
    check_before(tx, p)?;
    let ws = get(&p["location"], "spaceId")?;
    if p["input"]["type"] == "move_card" {
        relocate(tx, ws, p, false)?
    } else {
        if p["input"]["type"] == "create_note" {
            apply(
                tx,
                ws,
                Mutation::CreateNote {
                    id: get(p, "target")?.into(),
                    day: None,
                    folder_id: parse(&p["location"]["folderId"])?,
                    area: None,
                    title: Some(get(&p["input"], "title")?.into()),
                },
            )?;
        }
        let mut values = p["changes"].clone();
        if p["input"]["type"] == "create_note" {
            values[0]["create"] = json!(false)
        }
        let changes = parse(&values)?;
        apply(tx, ws, Mutation::ChecklistChange { changes })?;
    }
    Ok(crate::ai::jobs::digest(live(tx, p)?.to_string()))
}
pub fn undo(tx: &Transaction, p: &Value, post: &str) -> Result<()> {
    let current = live(tx, p)?;
    ensure(crate::ai::jobs::digest(current.to_string()) == post)?;
    let ws = get(&p["location"], "spaceId")?;
    if p["input"]["type"] == "move_card" {
        return relocate(tx, ws, p, true);
    }
    let mut changes = vec![];
    for (i, n) in p["before"]
        .as_array()
        .ok_or(Error::Invalid)?
        .iter()
        .enumerate()
    {
        if n["create"] == true {
            apply(
                tx,
                ws,
                Mutation::TrashNote {
                    id: get(n, "id")?.into(),
                },
            )?;
        } else {
            let mut value = patch(n);
            for field in ["revision", "epoch"] {
                value[field] = current["notes"][i][field].clone()
            }
            changes.push(parse(&value)?);
        }
    }
    if !changes.is_empty() {
        apply(tx, ws, Mutation::ChecklistChange { changes })?;
    }
    Ok(())
}

// Independently validate the proposed occurrence against the same anchored
// civil-date rule used in lib/tasks/recurrence.ts. No UTC midnight conversion.
fn next_date(db: &Connection, rule: &Value, after: &str) -> Result<String> {
    let start = get(rule, "startDate")?;
    let interval = rule["interval"]
        .as_i64()
        .filter(|v| (1..=365).contains(v))
        .ok_or(Error::Invalid)?;
    let unit = get(rule, "unit")?;
    valid_day(db, start)?;
    valid_day(db, after)?;
    let date:String=db.query_row("WITH limits AS (SELECT max(?1,date(?2,'+1 day')) AS lower),
 offsets AS (SELECT lower,CAST(julianday(lower)-julianday(?1) AS INTEGER) days,
 (strftime('%Y',lower)-strftime('%Y',?1))*12+strftime('%m',lower)-strftime('%m',?1) months FROM limits),
 anchor AS (SELECT *,?3*iif(?4='YEAR',12,1) step,?3*iif(?4='WEEK',7,1) stride FROM offsets),
 candidates AS (SELECT *,date(?1,'+'||(months/step*step)||' months','floor') candidate FROM anchor)
 SELECT CASE WHEN ?4='WEEKDAY' THEN CASE WHEN strftime('%w',lower) IN ('0','6') THEN date(lower,'weekday 1') ELSE lower END
 WHEN ?4 IN ('DAY','WEEK') THEN date(?1,'+'||((days+stride-1)/stride*stride)||' days')
 WHEN ?4 IN ('MONTH','YEAR') THEN iif(candidate>=lower,candidate,date(?1,'+'||((months/step+1)*step)||' months','floor')) END FROM candidates",params![start,after,interval,unit],|r|r.get(0))?;
    Ok(date)
}

fn binding_map(note: &Value) -> Result<BTreeMap<usize, String>> {
    let mut bindings = BTreeMap::new();
    for v in note["wikiBindings"].as_array().ok_or(Error::Invalid)? {
        let ordinal: usize = parse(&v["ordinal"])?;
        ensure(
            bindings
                .insert(ordinal, get(v, "targetId")?.to_owned())
                .is_none(),
        )?;
    }
    Ok(bindings)
}
use std::collections::BTreeMap;
fn validate_bindings(
    original: &Value,
    base: &Value,
    changes: &[Value],
    start: usize,
    end: usize,
    transfer: bool,
) -> Result<()> {
    let raw = get(original, "markdown")?;
    let same = base["id"] == original["id"];
    let offset = raw[..start].matches("[[").count();
    let size = raw[start..end].matches("[[").count();
    let extra = get(base, "markdown")?.matches("[[").count();
    let mut source = BTreeMap::new();
    let mut dest = if same {
        BTreeMap::new()
    } else {
        binding_map(base)?
    };
    for (i, target) in binding_map(original)? {
        if (offset..offset + size).contains(&i) {
            dest.insert(extra + i - offset, target.clone());
            if transfer {
                continue;
            }
        }
        source.insert(
            if transfer && i >= offset + size {
                i - size
            } else {
                i
            },
            target,
        );
    }
    if same {
        source.extend(dest)
    } else {
        ensure(binding_map(&changes[1])? == dest)?;
    }
    ensure(binding_map(&changes[0])? == source)
}
