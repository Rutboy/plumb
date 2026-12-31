//! Scoped local reads. No network, UI or conversation dependencies.
use super::{array, valid_day, valid_id, Error, Result};
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashSet};

mod connections;
mod selection;
#[cfg(test)]
mod tests;
use selection::{DateBounds, Selection};

pub struct Scope {
    pub spaces: Vec<String>,
    pub today: String,
    pub zone: String,
}

pub const READS: &[(&str,&str,&str)] = &[
 ("search_notes","Find ranked Markdown excerpts, not a census. Use short distinctive RU/EN stems. Follow with read_note_content.","query spaceId folderId meetingId"),
 ("find_entities","Discover by title or structure. Note date bounds use local civil dates, From inclusive and Before exclusive. Journal dates use the stored civil day. boardOnly selects active boards. Ask which one for ambiguous matches.","entity query spaceId folderId columnId noteId day tag createdFrom createdBefore modifiedFrom modifiedBefore journalFrom journalBefore sort boardOnly unassigned"),
 ("read_note_content","Canonical Markdown by noteId or spaceId + day. limit 1..3 chunks. Exact UTF16 offsets.","noteId spaceId day heading"),
 ("browse_structure","Spaces, folders and boards with their columns. For cards use find_entities by folderId.","spaceId folderId query"),
 ("get_entity_context","Resolve a note or folder by entityId.","entityId spaceId"),
 ("get_entity_connections","Use direction to list individual wiki and Journal links. Select by noteId or spaceId plus day. Omit direction and day for the legacy related notes and meetings view.","noteId spaceId day direction"),
 ("find_tasks","Verified checkboxes. OPEN includes scheduled. boardOnly selects tasks on active boards. Filter by source for project work.","query spaceId folderId columnId noteId day status planning from to source recurrence meetingId meetingIds noteIds boardOnly unassigned"),
 ("get_task_context","One bound checkbox by taskId, including source and occurrence.","taskId spaceId"),
 ("find_meetings","Calendar occurrences. Use inclusive local dates from/to (up to 62 days), a relative period, or start/end ISO instants with offsets (exclusive end). hasNote yes/no. Filter source by NATIVE, EXTERNAL, YANDEX or CALDAV. PARTIAL AUTHORIZED_LOCAL_MEETINGS covers only locally imported meetings. Never infer absence or a complete external total.","query spaceId meetingId calendarId from to noteId recurrence hasNote source period start end"),
 ("get_meeting_context","Meeting, details and linked note IDs. Supply meetingId or seriesId and original slot YYYY-MM-DD for a computed native occurrence.","meetingId spaceId seriesId slot"),
 ("aggregate_entities","Use for totals before pagination. entity required. Note period groups use the local day of last modification. Date bounds are half-open. boardOnly selects active boards. A null count means the exact total is unavailable.","entity groupBy spaceId folderId columnId noteId day status planning source recurrence hasNote calendarId from to meetingId meetingIds noteIds query period start end tag createdFrom createdBefore modifiedFrom modifiedBefore journalFrom journalBefore boardOnly unassigned"),
 ("query_work_context","Join via meetingId, folderId or noteId. For a union use meetingIds or noteIds (up to 12) instead of a single ID. MEETING_CONTENT reads linked notes. Other operations return bound tasks.","operation query spaceId meetingId meetingIds folderId columnId noteId noteIds status from to"),
];
fn choices(field: &str) -> &'static [&'static str] {
    match field {
        "hasNote" => &["yes", "no"],
        "entity" => &[
            "note", "journal", "task", "meeting", "folder", "board", "card",
        ],
        "operation" => &[
            "MEETINGS_TASKS",
            "MEETING_CONTENT",
            "BOARD_TASKS",
            "LINKED_TASKS",
            "SOURCES_TASKS",
        ],
        "status" => &["ALL", "OPEN", "DONE", "CANCELED", "SCHEDULED", "OVERDUE"],
        "planning" => &[
            "ANY", "ON", "RANGE", "UNDATED", "TODAY", "UPCOMING", "OVERDUE",
        ],
        "source" => &[
            "ANY", "NOTE", "JOURNAL", "NATIVE", "EXTERNAL", "YANDEX", "CALDAV",
        ],
        "period" => &["TODAY", "TOMORROW", "UPCOMING_WEEK", "PAST_WEEK"],
        "sort" => &["created_desc", "updated_desc", "date_desc"],
        "direction" => &["incoming", "outgoing", "both"],
        "recurrence" => &["ANY", "RECURRING", "NON_RECURRING"],
        "groupBy" => &[
            "space",
            "status",
            "plannedDate",
            "sourceType",
            "folder",
            "column",
            "hasNote",
            "period",
            "recurring",
        ],
        _ => &[],
    }
}
pub fn schemas() -> Vec<Value> {
    let mut schemas = Vec::new();
    for &(name, description, fields) in READS {
        let limit = if name == "read_note_content" { 3 } else { 20 };
        let mut properties = json!({
            "limit":{"type":["integer","null"],"minimum":1,"maximum":limit},
            "cursor":{"type":["integer","null"],"minimum":0}
        });
        if selection::cursor_tool(name) {
            properties["cursor"] = json!({"anyOf":[
                {"type":"string","maxLength":90},
                {"type":"integer","minimum":0},
                {"type":"null"}
            ],"description":"Pass the previous nextCursor unchanged with the same filters and limit."});
        }
        for key in fields.split_whitespace() {
            let mut field = match key {
                "meetingIds" | "noteIds" => {
                    json!({"type":["array","null"],"items":{"type":"string"},"minItems":1,"maxItems":12})
                }
                "boardOnly" | "unassigned" => json!({"type":["boolean","null"]}),
                _ => json!({"type":["string","null"]}),
            };
            if !choices(key).is_empty() {
                let mut values = match (name, key) {
                    ("find_meetings", "source") => {
                        json!(["ANY", "NATIVE", "EXTERNAL", "YANDEX", "CALDAV"])
                    }
                    ("find_tasks", "source") => json!(["ANY", "NOTE", "JOURNAL"]),
                    _ => json!(choices(key)),
                };
                values.as_array_mut().unwrap().push(Value::Null);
                field["enum"] = values;
            }
            properties[key] = field;
        }
        let required = properties.as_object().unwrap().keys().collect::<Vec<_>>();
        schemas.push(json!({
            "type":"function", "name":name, "description":description, "strict":true,
            "parameters":{"type":"object","properties":properties,"required":required,"additionalProperties":false}
        }));
    }
    schemas
}

#[derive(Clone, Debug)]
pub struct Query {
    pub name: String,
    pub args: Value,
    pub kind: String,
    pub spaces: Vec<String>,
    pub today: String,
    pub interval: Option<Value>,
    zone: String,
    run: Option<uuid::Uuid>,
    pub calendar_proof: Option<String>,
    pub window: Option<(String, String)>,
    limit: usize,
    skip: usize,
    selection: Option<String>,
    dates: DateBounds,
}
fn string<'a>(v: &'a Value, k: &str) -> &'a str {
    v[k].as_str().unwrap_or("")
}
// Normalize the civil projection separately from the precise half-open
// filter. Replaying a proof derives the same window from the frozen context.
fn meeting_window(db: &Connection, s: &Scope, a: &Value) -> Result<Option<(String, String)>> {
    let dates = |day: &str, lo: i64, hi: i64| -> Result<(String, String)> {
        Ok(db.query_row(
            "SELECT date(?1,?2||' days'),date(?1,?3||' days')",
            params![day, lo, hi],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?)
    };
    if let Some(slot) = a["slot"].as_str() {
        // A stored move is selected by its original slot even outside the
        // projected days. Allow the full difference between two civil zones.
        return dates(slot, -2, 2).map(Some);
    }
    let precise = !a["start"].is_null() || !a["end"].is_null();
    if u8::from(precise) + u8::from(!a["from"].is_null()) + u8::from(!a["period"].is_null()) > 1
        || a["hasNote"] == "no" && !a["noteId"].is_null()
    {
        return Err(Error::Invalid);
    }
    if precise {
        let instant = |key| -> Result<i64> {
            let raw = string(a, key);
            let ts = raw.parse::<jiff::Timestamp>().map_err(|_| Error::Invalid)?;
            if raw.as_bytes().get(10) != Some(&b'T')
                || !db.query_row("SELECT julianday(?) IS NOT NULL", [raw], |r| {
                    r.get::<_, bool>(0)
                })?
            {
                return Err(Error::Invalid);
            }
            Ok(ts.as_millisecond())
        };
        let (start, end) = (instant("start")?, instant("end")?);
        if !(1..=31 * 86400000).contains(&(end - start)) {
            return Err(Error::Invalid);
        }
        let day = |ms| {
            jiff::Timestamp::from_millisecond(ms)
                .and_then(|ts| ts.in_tz(&s.zone))
                .map(|z| z.strftime("%Y-%m-%d").to_string())
                .map_err(|_| Error::Invalid)
        };
        return Ok(Some((day(start)?, day(end - 1)?)));
    }
    Ok(match string(a, "period") {
        "TODAY" => Some(dates(&s.today, 0, 0)?),
        "TOMORROW" => Some(dates(&s.today, 1, 1)?),
        "PAST_WEEK" => Some(dates(&s.today, -7, -1)?),
        "UPCOMING_WEEK" => Some(dates(&s.today, 0, 6)?),
        _ => a["from"]
            .as_str()
            .map(|from| (from.to_owned(), string(a, "to").to_owned())),
    })
}

impl Query {
    pub fn parse(db: &Connection, s: &Scope, name: &str, a: Value) -> Result<Self> {
        let fields = READS.iter().find(|t| t.0 == name).ok_or(Error::Invalid)?.2;
        for (k, v) in a.as_object().ok_or(Error::Invalid)? {
            if k == "cursor" {
                continue;
            }
            if k == "limit" {
                if !v.is_null() && v.as_u64().is_none_or(|n| n > 100000) {
                    return Err(Error::Invalid);
                }
                continue;
            }
            if !fields.split_whitespace().any(|f| f == k) {
                return Err(Error::Invalid);
            }
            if v.is_null() {
                continue;
            }
            if matches!(k.as_str(), "boardOnly" | "unassigned") {
                if !v.is_boolean() {
                    return Err(Error::Invalid);
                }
                continue;
            }
            if matches!(k.as_str(), "meetingIds" | "noteIds") {
                let ids = v
                    .as_array()
                    .filter(|v| (1..=12).contains(&v.len()))
                    .ok_or(Error::Invalid)?;
                for id in ids {
                    valid_id(id.as_str().ok_or(Error::Invalid)?)?;
                }
                if !a[k.trim_end_matches('s')].is_null() {
                    return Err(Error::Invalid);
                }
                continue;
            }
            let t = v
                .as_str()
                .filter(|v| !v.trim().is_empty() && v.len() <= 512 && !v.contains('\0'))
                .ok_or(Error::Invalid)?;
            if k.ends_with("Id") {
                valid_id(t)?
            }
            if matches!(k.as_str(), "day" | "from" | "to" | "slot") || selection::date_key(k) {
                valid_day(db, t)?
            }
            if !choices(k).is_empty() && !choices(k).contains(&t) {
                return Err(Error::Invalid);
            }
        }
        let id = string(&a, "spaceId");
        let spaces = s
            .spaces
            .iter()
            .filter(|w| id.is_empty() || *w == id)
            .cloned()
            .collect::<Vec<_>>();
        if spaces.is_empty() {
            return Err(Error::Missing);
        }
        let op = string(&a, "operation");
        let required = match name {
            "search_notes" => "query",
            "get_entity_context" => "entityId",
            "get_task_context" => "taskId",
            "get_meeting_context" if !a["seriesId"].is_null() || !a["slot"].is_null() => {
                if !a["meetingId"].is_null() || a["seriesId"].is_null() {
                    return Err(Error::Invalid);
                }
                "slot"
            }
            "get_meeting_context" => "meetingId",
            "aggregate_entities" => "entity",
            "read_note_content" if !a["day"].is_null() && !id.is_empty() => "day",
            "get_entity_connections" if a["day"].is_string() => {
                if !a["noteId"].is_null() || id.is_empty() {
                    return Err(Error::Invalid);
                }
                "day"
            }
            "read_note_content" | "get_entity_connections" => "noteId",
            "query_work_context" => match op {
                "MEETINGS_TASKS" | "MEETING_CONTENT" if a["meetingIds"].is_array() => "meetingIds",
                "MEETINGS_TASKS" | "MEETING_CONTENT" => "meetingId",
                "SOURCES_TASKS" if a["noteIds"].is_array() => "noteIds",
                "BOARD_TASKS" => "folderId",
                "LINKED_TASKS" | "SOURCES_TASKS" => "noteId",
                _ => return Err(Error::Invalid),
            },
            _ => "",
        };
        if !required.is_empty() && a[required].is_null() {
            return Err(Error::Invalid);
        }
        let kind = match name {
            "find_tasks" | "get_task_context" => "task",
            "find_meetings" | "get_meeting_context" => "meeting",
            "query_work_context" if op != "MEETING_CONTENT" => "task",
            "browse_structure" => "structure",
            "get_entity_connections" => "connections",
            "get_entity_context" => "context",
            _ => a["entity"].as_str().unwrap_or_else(|| {
                if selection::journal_dates(&a) || a["sort"] == "date_desc" {
                    "journal"
                } else if selection::note_dates(&a)
                    || matches!(string(&a, "sort"), "created_desc" | "updated_desc")
                {
                    "note"
                } else {
                    "document"
                }
            }),
        }
        .to_owned();
        if (a["noteIds"].is_array() || a["meetingIds"].is_array())
            && !matches!(
                kind.as_str(),
                "document" | "card" | "note" | "journal" | "task"
            )
        {
            return Err(Error::Invalid);
        }
        if kind == "task" {
            let planning = string(&a, "planning");
            let status = string(&a, "status");
            if matches!(
                (status, planning),
                ("DONE" | "CANCELED", "OVERDUE" | "UPCOMING")
                    | ("SCHEDULED" | "OVERDUE", "UNDATED")
                    | ("OVERDUE", "TODAY" | "UPCOMING")
            ) || (a["source"] == "NOTE" && !a["day"].is_null())
                || (planning == "ON" && !a["to"].is_null())
                || (planning == "RANGE" && a["from"].is_null() && a["to"].is_null())
            {
                return Err(Error::Invalid);
            }
        }
        let allowed = match kind.as_str() {
            "task" => "status plannedDate sourceType recurring folder column",
            "meeting" => "hasNote period recurring",
            "note" | "card" => "folder column period",
            "journal" => "period",
            _ => "",
        };
        if let Some(g) = a["groupBy"].as_str() {
            if g != "space" && !allowed.split_whitespace().any(|f| f == g) {
                return Err(Error::Invalid);
            }
        }
        for key in [
            "status",
            "planning",
            "period",
            "start",
            "end",
            "source",
            "recurrence",
            "calendarId",
            "hasNote",
            "from",
            "to",
            "meetingId",
            "folderId",
            "columnId",
            "noteId",
            "day",
            "tag",
        ] {
            if a[key].is_null() {
                continue;
            }
            let ok = match key {
                "status" | "planning" => kind == "task",
                "period" | "start" | "end" => kind == "meeting",
                "source" => match string(&a, "source") {
                    "NOTE" | "JOURNAL" => kind == "task",
                    "ANY" => matches!(kind.as_str(), "task" | "meeting"),
                    _ => kind == "meeting",
                },
                "recurrence" | "from" | "to" => matches!(kind.as_str(), "task" | "meeting"),
                "calendarId" | "hasNote" => kind == "meeting",
                "folderId" => kind != "meeting" && kind != "journal",
                "columnId" => matches!(kind.as_str(), "card" | "note" | "document" | "task"),
                "noteId" => !matches!(kind.as_str(), "folder" | "board"),
                "day" => matches!(
                    kind.as_str(),
                    "document" | "journal" | "task" | "connections"
                ),
                "tag" => !matches!(kind.as_str(), "folder" | "board" | "meeting"),
                _ => true,
            };
            if !ok {
                return Err(Error::Invalid);
            }
        }
        if kind == "meeting"
            && (a["from"].is_null() != a["to"].is_null()
                || !db.query_row(
                    "SELECT coalesce(julianday(?)-julianday(?)<62,1)",
                    params![a["to"].as_str(), a["from"].as_str()],
                    |r| r.get::<_, bool>(0),
                )?)
        {
            return Err(Error::Invalid);
        }
        if !a["meetingId"].is_null() && matches!(kind.as_str(), "folder" | "board") {
            return Err(Error::Invalid);
        }
        if !a["from"].is_null() && !a["to"].is_null() && string(&a, "from") > string(&a, "to") {
            return Err(Error::Invalid);
        }
        if a["planning"] == "ON" && a["from"].is_null() {
            return Err(Error::Invalid);
        }
        let dates = DateBounds::parse(&kind, &s.zone, &a)?;
        let board_only = a["boardOnly"] == true || a["unassigned"] == true;
        if (!a["boardOnly"].is_null() || !a["unassigned"].is_null())
            && !matches!(kind.as_str(), "note" | "card" | "task" | "document")
        {
            return Err(Error::Invalid);
        }
        if board_only && (a["source"] == "JOURNAL" || !a["day"].is_null())
            || a["unassigned"] == true && !a["columnId"].is_null()
        {
            return Err(Error::Invalid);
        }
        let max = if name == "read_note_content" { 3 } else { 20 };
        let limit = a["limit"].as_u64().unwrap_or(max.min(10)) as usize;
        if limit == 0 || limit > max as usize {
            return Err(Error::Invalid);
        }
        let selection = (matches!(name, "find_entities" | "aggregate_entities")
            && matches!(kind.as_str(), "document" | "note" | "card" | "journal")
            || matches!(name, "find_tasks" | "aggregate_entities" | "find_entities")
                && kind == "task"
                && board_only
            || name == "get_entity_connections" && selection::directed(&a))
        .then(|| selection::binding(s, name, &spaces, &a, limit));
        let skip = selection::cursor_offset(&a["cursor"], selection.is_some())?;
        Ok(Self {
            name: name.into(),
            window: if kind == "meeting" {
                meeting_window(db, s, &a)?
            } else {
                None
            },
            args: a,
            kind,
            spaces,
            today: s.today.clone(),
            zone: s.zone.clone(),
            interval: None,
            run: None,
            calendar_proof: None,
            limit,
            skip,
            selection,
            dates,
        })
    }

    // Only the native run can supply a ceiling. Plain store callers keep
    // the local-only views, including action and memory resolution.
    pub fn bind(&mut self, db: &Connection, run: &str) -> Result<()> {
        if self.args["source"] == "NATIVE"
            || self.args["seriesId"].is_string()
            || matches!(self.kind.as_str(), "structure" | "folder" | "board")
        {
            return Ok(());
        }
        self.run = Some(run.parse().map_err(|_| Error::Invalid)?);
        self.calendar_proof = self.live_proof(db)?;
        Ok(())
    }
    fn live_proof(&self, db: &Connection) -> Result<Option<String>> {
        let Some(run) = self.run else { return Ok(None) };
        let (raw,missing):(String,bool)=db.query_row("SELECT json_group_array(json_array(f.calendar_id,f.workspace_id,f.revision) ORDER BY f.calendar_id,f.workspace_id), count(*)<>count(l.run)
            FROM chat_dav_scope f LEFT JOIN chat_dav_live l USING(run,calendar_id,workspace_id,revision)
            WHERE f.run=? AND f.workspace_id IN (SELECT value FROM json_each(?))",
            params![run.to_string(),json!(self.spaces).to_string()],|r|Ok((r.get(0)?,r.get(1)?)))?;
        if missing {
            return Err(Error::Conflict);
        }
        Ok((raw != "[]").then(|| crate::ai::jobs::digest(raw)))
    }
    // Only a parsed native UUID is interpolated, never model or renderer text.
    fn authorized(&self, sql: &str) -> String {
        let run = self.run.map(|r| r.to_string()).unwrap_or_default();
        format!("WITH chat_calendar_spaces AS (
            SELECT calendar_id,workspace_id FROM main.chat_calendar_spaces
            UNION ALL SELECT calendar_id,workspace_id FROM chat_dav_live WHERE run='{run}'
        ), chat_events AS (SELECT * FROM active_events WHERE calendar_id IN (SELECT calendar_id FROM chat_calendar_spaces)) {sql}")
    }
    pub fn run(&self, db: &Connection) -> Result<Value> {
        if self.live_proof(db)? != self.calendar_proof {
            return Err(Error::Conflict);
        }
        let mut out = Rows {
            selection: self.selection.as_ref().map(|_| Selection::new(self)),
            ..Rows::default()
        };
        let spaces = json!(self.spaces).to_string();
        let a = &self.args;
        // A missing narrow filter is unavailable, never evidence of a zero count.
        if db.query_row(
            "SELECT count(*) FROM workspaces WHERE id IN (SELECT value FROM json_each(?))",
            [&spaces],
            |r| r.get::<_, i64>(0),
        )? != self.spaces.len() as i64
        {
            return Err(Error::Missing);
        }
        if self.selection.is_some() {
            if self.kind == "connections" {
                self.connections(db, &mut out)?;
                return out.page(self, BTreeMap::new());
            }
            let columns = self.selection_columns(db, &spaces)?;
            self.notes(db, &spaces, &[], &mut out)?;
            return out.page(self, columns);
        }
        let folders=array(db,"SELECT json_object('kind',iif(p.view_mode='BOARD','board','folder'),'id',f.id,'spaceId',f.workspace_id,'title',f.name,'parentId',f.parent_id,
 'columns',json((SELECT json_group_array(json_object('id',id,'name',name) ORDER BY position,id) FROM kanban_columns WHERE folder_id=f.id)))
 FROM folders f LEFT JOIN folder_preferences p ON p.folder_id=f.id WHERE f.workspace_id IN (SELECT value FROM json_each(?)) AND f.area='notes' ORDER BY f.id LIMIT 5001",[&spaces])?;
        if folders.len() > 5000 {
            return Err(Error::TooLarge);
        }
        let mut cols = BTreeMap::new();
        for f in &folders {
            if !matches_filter(a, "folderId", &f["id"]) {
                continue;
            }
            if f["kind"] == "board" {
                for c in f["columns"].as_array().into_iter().flatten() {
                    cols.insert(string(c, "id").to_owned(), c["name"].clone());
                }
            }
            if (self.kind == "structure"
                || f["kind"] == self.kind
                || (self.kind == "context" && a["entityId"] == f["id"]))
                && self.matches(string(f, "title"))
            {
                out.add(f.clone());
            }
        }
        if self.kind == "structure" {
            for w in array(db,"SELECT json_object('kind','space','id',id,'spaceId',id,'title',name) FROM workspaces WHERE id IN (SELECT value FROM json_each(?)) ORDER BY id",[&spaces])?{
 if a["folderId"].is_null() && self.matches(string(&w,"title")){out.add(w)}
 }
        }
        if !a["folderId"].is_null() && !folders.iter().any(|f| f["id"] == a["folderId"]) {
            return Err(Error::Missing);
        }
        if let Some(c) = a["columnId"].as_str() {
            if !cols.contains_key(c) {
                return Err(Error::Missing);
            }
        }
        if (self.kind == "card" || a["operation"] == "BOARD_TASKS")
            && a["folderId"].is_string()
            && !folders
                .iter()
                .any(|f| f["id"] == a["folderId"] && f["kind"] == "board")
        {
            return Err(Error::Missing);
        }
        if self.kind == "meeting" || self.kind == "connections" {
            self.meetings(db, &spaces, &mut out)?;
        }
        if !matches!(
            self.kind.as_str(),
            "structure" | "folder" | "board" | "meeting"
        ) {
            self.notes(db, &spaces, &folders, &mut out)?;
        }
        if matches!(
            self.name.as_str(),
            "get_task_context" | "get_entity_context" | "get_meeting_context"
        ) && out.items.is_empty()
            && !out.unavailable
        {
            return Err(Error::Missing);
        }
        out.page(self, cols)
    }

    fn board_only(&self) -> bool {
        self.kind == "card"
            || self.args["boardOnly"] == true
            || self.args["unassigned"] == true
            || self.args["columnId"].is_string()
            || self.args["groupBy"] == "column"
    }

    fn selection_columns(&self, db: &Connection, spaces: &str) -> Result<BTreeMap<String, Value>> {
        let folder = self.args["folderId"].as_str();
        let column = self.args["columnId"].as_str();
        if let Some(id) = folder {
            if !db
                .prepare_cached(
                    "SELECT 1 FROM folders WHERE id=?1 AND area='notes'
                    AND workspace_id IN (SELECT value FROM json_each(?2))",
                )?
                .exists(params![id, spaces])?
            {
                return Err(Error::Missing);
            }
        }
        if column.is_none() && self.args["groupBy"] != "column" {
            return Ok(BTreeMap::new());
        }
        let mut stmt = db.prepare_cached(
            "SELECT c.id, c.name FROM kanban_columns c
            JOIN folder_preferences p ON p.folder_id=c.folder_id AND p.view_mode='BOARD'
            JOIN folders f ON f.id=c.folder_id AND f.area='notes'
            WHERE f.workspace_id IN (SELECT value FROM json_each(?1))
            AND (?2 IS NULL OR f.id=?2) AND (?3 IS NULL OR c.id=?3)
            ORDER BY c.id LIMIT 30001",
        )?;
        let mut rows = stmt.query(params![spaces, folder, column])?;
        let mut columns = BTreeMap::new();
        while let Some(row) = rows.next()? {
            if columns.len() >= 30_000 {
                return Err(Error::TooLarge);
            }
            columns.insert(row.get(0)?, json!(row.get::<_, String>(1)?));
        }
        if column.is_some() && columns.is_empty() {
            return Err(Error::Missing);
        }
        Ok(columns)
    }

    fn matches(&self, label: &str) -> bool {
        label
            .to_lowercase()
            .contains(&string(&self.args, "query").trim().to_lowercase())
    }
    pub fn series_stamp(&self, db: &Connection) -> Result<String> {
        // Expansion covers one snapshot. A newly added or changed series can
        // affect a previous empty range even before its next slot exists.
        let raw:String=db.query_row("SELECT json_group_array(json_array(id,calendar_id,revision,until_date) ORDER BY id)
            FROM (SELECT id,calendar_id,revision,until_date FROM meeting_series UNION ALL SELECT id,calendar_id,1,until_date FROM ics_items WHERE recurring AND NOT deleted) WHERE calendar_id IN (
                SELECT calendar_id FROM chat_calendar_spaces WHERE workspace_id IN (SELECT value FROM json_each(?1)))
            AND (?2 IS NULL OR calendar_id=?2)",
            params![json!(self.spaces).to_string(),self.args["calendarId"].as_str()],|r|r.get(0))?;
        Ok(crate::ai::jobs::digest(raw))
    }
    fn computed(&self, db: &Connection) -> Result<String> {
        let Some(interval) = self.interval.as_ref().filter(|v| v["batches"].is_array()) else {
            return Ok("[]".into());
        };
        let batches: Vec<Vec<crate::model::Occurrence>> =
            serde_json::from_value(interval["batches"].clone()).map_err(|_| Error::Invalid)?;
        if batches.len() != self.spaces.len() || batches.iter().map(Vec::len).sum::<usize>() > 5000
        {
            return Err(Error::TooLarge);
        }
        let (from, to) = self.window.as_ref().ok_or(Error::Invalid)?;
        let until: String = db.query_row("SELECT date(?,'+1 day')", [to], |r| r.get(0))?;
        let mut rows = BTreeMap::new();
        for (ws, batch) in self.spaces.iter().zip(batches) {
            super::ics::preview(db, ws, from, &until, &self.zone, &mut rows)?;
            for row in batch {
                let mut d = super::meetings::check_occurrence(db, ws, &row)?;
                let cal:Option<String>=db.query_row("SELECT calendar_id FROM meeting_series WHERE id=?1 AND NOT EXISTS(SELECT 1 FROM meeting_slots WHERE series_id=?1 AND slot=?2)",params![row.series_id,row.slot],|r|r.get(0)).optional()?;
                if let Some(cal) = cal {
                    d["calendar"] = json!(cal);
                    d["series"] = json!(row.series_id);
                    d["slot"] = json!(row.slot);
                    d["start"] = json!(row.start);
                    d["end"] = json!(row.end);
                    rows.insert((row.series_id, row.slot), d);
                    if rows.len() > 5000 {
                        return Err(Error::TooLarge);
                    }
                }
            }
        }
        let mut result = vec![];
        let mut bytes = 0;
        for (key, mut d) in rows {
            let hash = crate::ai::jobs::digest(json!(key).to_string());
            d["id"] = json!(uuid::Uuid::parse_str(&hash[..32]).map_err(|_| Error::Invalid)?);
            bytes += d.to_string().len();
            if bytes > 16 * 1024 * 1024 {
                return Err(Error::TooLarge);
            }
            result.push(d);
        }
        Ok(json!(result).to_string())
    }
    fn meetings(&self, db: &Connection, spaces: &str, out: &mut Rows) -> Result<()> {
        let a = &self.args;
        if let Some(id) = a["calendarId"].as_str() {
            if !db.prepare(&self.authorized("SELECT 1 FROM chat_calendar_spaces WHERE calendar_id=? AND workspace_id IN (SELECT value FROM json_each(?))"))?.exists(params![id,spaces])?{return out.deny_meeting(self)}
        }
        if let Some(id) = a["noteId"].as_str() {
            if !db.prepare("SELECT 1 FROM notes WHERE id=? AND workspace_id IN (SELECT value FROM json_each(?)) AND deleted_at IS NULL AND area='notes'")?.exists(params![id,spaces])?{return Err(Error::Missing)}
        }
        let interval = self.interval.as_ref().unwrap_or(&Value::Null);
        if self.window.is_some() && interval["seriesStamp"] != self.series_stamp(db)? {
            return Err(Error::Conflict);
        }
        let provider = match string(a, "source") {
            "CALDAV" => Some("CALDAV"),
            "YANDEX" => Some("YANDEX"),
            _ => None,
        };
        let remote_only = provider.is_some() || a["source"] == "EXTERNAL";
        out.external = self.calendar_proof.is_some()
            && db
                .prepare(
                    "SELECT 1 FROM chat_dav_live l JOIN visible_dav v USING(calendar_id)
            WHERE l.run=?1 AND l.workspace_id IN (SELECT value FROM json_each(?2))
            AND (?3 IS NULL OR l.calendar_id=?3)
            AND (?4 IS NULL OR l.calendar_id=(SELECT calendar_id FROM active_events WHERE id=?4))
            AND (?5 IS NULL OR v.provider=?5)",
                )?
                .exists(params![
                    self.run.map(|r| r.to_string()),
                    spaces,
                    a["calendarId"].as_str(),
                    a["meetingId"].as_str(),
                    provider
                ])?;
        if remote_only && !out.external {
            return out.deny_meeting(self);
        }
        out.local_only = self.run.is_some()
            && !out.external
            && a["meetingId"].is_null()
            && a["calendarId"].is_null();
        let range = self.window.as_ref().filter(|_| a["slot"].is_null());
        let mut stmt=db.prepare(&self.authorized(", visible AS (SELECT calendar_id,min(workspace_id) ws FROM chat_calendar_spaces WHERE workspace_id IN (SELECT value FROM json_each(?1)) GROUP BY calendar_id),
 projected AS (
 SELECT a.id,a.calendar_id,a.title,a.description,a.location,a.all_day,
 CASE WHEN NOT x.moved AND json_extract(source_time,'$.basis')='FLOATING' THEN ?8 ELSE a.time_zone END time_zone,
 CASE WHEN NOT x.moved AND json_extract(source_time,'$.basis')='FLOATING' THEN floating_instant(?8,json_extract(source_time,'$.start')) ELSE a.start END start,
 CASE WHEN NOT x.moved AND json_extract(source_time,'$.endBasis')='FLOATING' THEN floating_instant(?8,json_extract(source_time,'$.end')) ELSE a.end END end,
 i.id ics_id, NULL virtual_slot,
 CASE WHEN i.recurring THEN x.source_time->>'originalDate' END original_slot FROM chat_events a LEFT JOIN ics_instances x ON x.event_id=a.id LEFT JOIN ics_items i ON i.id=x.item_id AND i.recurring
 UNION ALL SELECT value->>'id',value->>'calendar',value->>'title',value->>'$.details.description',value->>'$.details.location',
 value->>'allDay',value->>'timeZone',value->>'start',value->>'end',value->>'series',value->>'slot',NULL FROM json_each(?9))
 SELECT json_object('kind','meeting','spaceId',v.ws,'id',e.id,'title',e.title,'start',e.start,'end',e.end,'timeZone',e.time_zone,'calendarId',e.calendar_id,'allDay',e.all_day,
 'provider',dav.provider,'origin',iif(dav.provider IS NULL,'NATIVE','EXTERNAL'),
 'calendarName',cal.name,'durationMinutes',round((julianday(e.end)-julianday(e.start))*1440,6),
 'freshness',iif(dav.provider IS NULL,'LOCAL_CURRENT','EXTERNAL_COVERAGE_UNKNOWN'),
 'rule',json(CASE WHEN r.until_date IS NULL THEN r.definition->'rule' END),
 'recurring',json(CASE WHEN dav.provider IS NULL THEN iif(coalesce(r.id,ics.id) IS NOT NULL AND coalesce(r.until_date,ics.until_date) IS NULL,'true','false') END),
 'seriesId',coalesce(s.series_id,e.ics_id),'slot',coalesce(s.slot,e.virtual_slot,e.original_slot),'computed',e.virtual_slot IS NOT NULL,'utcStart',strftime('%Y-%m-%dT%H:%M:%fZ',e.start),'description',substr(e.description,1,2000),'location',substr(e.location,1,300),
 'notes',json((SELECT json_group_array(n.id ORDER BY n.id) FROM meeting_notes m JOIN notes n ON n.id=m.note_id
 JOIN chat_calendar_spaces cs ON cs.workspace_id=n.workspace_id AND cs.calendar_id=e.calendar_id
 WHERE m.event_id=e.id AND n.workspace_id IN (SELECT value FROM json_each(?1)) AND n.deleted_at IS NULL AND n.area='notes')))
 FROM projected e JOIN visible v ON e.calendar_id=v.calendar_id LEFT JOIN meeting_slots s ON s.event_id=e.id
 JOIN calendars cal ON cal.id=e.calendar_id LEFT JOIN visible_dav dav ON dav.calendar_id=e.calendar_id
 LEFT JOIN meeting_series r ON r.id=coalesce(s.series_id,e.ics_id) AND r.calendar_id=e.calendar_id
 LEFT JOIN ics_items ics ON ics.id=e.ics_id AND ics.calendar_id=e.calendar_id AND ics.recurring AND NOT ics.deleted
 WHERE (NOT ?10 OR dav.provider IS NOT NULL) AND (?11 IS NULL OR dav.provider=?11)
 AND (?12 IS NULL OR (coalesce(s.series_id,e.ics_id)=?12 AND coalesce(s.slot,e.virtual_slot,e.original_slot)=?13))
 AND (?2 IS NULL OR e.id=?2) AND (?3 IS NULL OR e.calendar_id=?3)
 AND (?4 IS NULL OR CASE WHEN e.all_day THEN e.end>?4 ELSE julianday(e.end)>julianday(?6) OR julianday(e.start)>=julianday(?6) END)
 AND (?5 IS NULL OR CASE WHEN e.all_day THEN e.start<=?5 ELSE julianday(e.start)<julianday(?7) END)
 ORDER BY e.start,e.id LIMIT 10001"))?;
        let mut rows = stmt.query(params![
            spaces,
            a["meetingId"].as_str(),
            a["calendarId"].as_str(),
            range.map(|w| &w.0),
            range.map(|w| &w.1),
            a["start"].as_str().or(interval["timeMin"].as_str()),
            a["end"].as_str().or(interval["timeMax"].as_str()),
            self.zone,
            if remote_only {
                "[]".to_string()
            } else {
                self.computed(db)?
            },
            remote_only,
            provider,
            a["seriesId"].as_str(),
            a["slot"].as_str()
        ])?;
        if !remote_only
            && self.kind == "meeting"
            && a["meetingId"].is_null()
            && self.interval.is_none()
        {
            out.partial=db.prepare("SELECT 1 FROM (SELECT id,calendar_id,revision,until_date FROM meeting_series UNION ALL SELECT id,calendar_id,1,until_date FROM ics_items WHERE recurring AND NOT deleted) WHERE calendar_id IN (SELECT calendar_id FROM chat_calendar_spaces WHERE workspace_id IN (SELECT value FROM json_each(?)))")?.exists([spaces])?;
        }
        let mut count = 0;
        let mut found = false;
        while let Some(row) = rows.next()? {
            count += 1;
            if count > 10000 {
                out.partial = true;
                break;
            }
            let mut m: Value =
                serde_json::from_str(&row.get::<_, String>(0)?).map_err(|_| Error::Invalid)?;
            if m["computed"] == 0 {
                m.as_object_mut().unwrap().remove("computed");
            } else {
                m["computed"] = json!(true);
            }
            found = true;
            let ids = m["notes"].as_array().ok_or(Error::Invalid)?;
            if (a["hasNote"] == "yes" && ids.is_empty())
                || (a["hasNote"] == "no" && !ids.is_empty())
            {
                continue;
            }
            if !a["noteId"].is_null() && !ids.contains(&a["noteId"]) {
                continue;
            }
            if m["allDay"] == 0 {
                let stamp = string(&m, "utcStart");
                if let Some(offset) = interval["midnights"]
                    .as_array()
                    .and_then(|dates| dates.iter().rev().find(|d| string(d, "utc") <= stamp))
                {
                    m["localDate"] = offset["date"].clone();
                } else if a["groupBy"] == "period" {
                    out.partial = true
                }
            }
            if m["origin"] == "EXTERNAL"
                && matches!(string(a, "recurrence"), "RECURRING" | "NON_RECURRING")
            {
                continue;
            }
            if self.matches(string(&m, "title")) && recurrence(a, m["recurring"] == true) {
                out.add(m)
            }
        }
        if a["seriesId"].is_string() && out.items.len() != 1 {
            return Err(Error::Missing);
        }
        if !a["meetingId"].is_null() && !found {
            return out.deny_meeting(self);
        }
        Ok(())
    }

    fn notes(
        &self,
        db: &Connection,
        spaces: &str,
        folders: &[Value],
        out: &mut Rows,
    ) -> Result<()> {
        let a = &self.args;
        let search = self.name == "search_notes";
        let read = self.name == "read_note_content" || a["operation"] == "MEETING_CONTENT";
        let linked = self.kind == "connections" || a["operation"] == "LINKED_TASKS";
        let task = self.kind == "task";
        let terms = string(a, "query")
            .split(|c: char| !c.is_alphanumeric())
            .filter(|s| !s.is_empty())
            .take(16)
            .map(|s| s.to_lowercase())
            .collect::<Vec<_>>();
        if search && terms.is_empty() {
            return Err(Error::Invalid);
        }
        let fts = terms
            .iter()
            .map(|s| format!("\"{s}\"*"))
            .collect::<Vec<_>>()
            .join(" OR ");
        let note = if self.kind == "context" {
            a["entityId"].as_str()
        } else {
            a["noteId"].as_str()
        };
        if let Some(id) = note {
            if self.kind!="context" && !db.prepare("SELECT 1 FROM notes WHERE id=? AND workspace_id IN (SELECT value FROM json_each(?)) AND deleted_at IS NULL AND area='notes'")?.exists(params![id,spaces])?{return Err(Error::Missing)}
        }
        // Meeting identity is checked independently of task scheduling dates.
        let meeting_ids = a["meetingIds"]
            .as_array()
            .into_iter()
            .flatten()
            .chain(a["meetingId"].as_str().map(|_| &a["meetingId"]))
            .collect::<Vec<_>>();
        for meeting in &meeting_ids {
            let external = db
                .prepare_cached(&self.authorized(
                    "SELECT EXISTS(SELECT 1 FROM visible_dav v WHERE v.calendar_id=e.calendar_id)
                 FROM chat_events e JOIN chat_calendar_spaces c ON c.calendar_id=e.calendar_id
                 WHERE e.id=? AND c.workspace_id IN (SELECT value FROM json_each(?))",
                ))?
                .query_row(params![meeting.as_str(), spaces], |r| r.get::<_, bool>(0))
                .optional()?;
            match external {
                Some(true) if self.name == "query_work_context" => out.external = true,
                Some(_) => (),
                None if self.name == "query_work_context" => return out.deny_meeting(self),
                None => return Err(Error::Missing),
            }
        }
        let note_ids = a["noteIds"].as_array();
        for id in note_ids.into_iter().flatten() {
            if !db.prepare_cached("SELECT 1 FROM notes WHERE id=? AND workspace_id IN (SELECT value FROM json_each(?)) AND deleted_at IS NULL AND area='notes'")?.exists(params![id.as_str(),spaces])?{return Err(Error::Missing)}
        }
        let join = if search {
            "JOIN note_search ON note_search.id=n.id AND note_search MATCH ?2"
        } else {
            ""
        };
        let rank = if search {
            "bm25(note_search,0,5,1),"
        } else {
            ""
        };
        let selected = self.selection.is_some();
        let board_only = selected && self.board_only();
        let date_fields = if selected && !task {
            "n.created_at,n.modified_at"
        } else {
            "NULL,NULL"
        };
        let sort = match (self.name.as_str(), self.kind.as_str(), string(a, "sort")) {
            ("find_entities", "note", "") => "updated_desc",
            ("find_entities", "journal", "") => "date_desc",
            (_, _, sort) => sort,
        };
        let order = match sort {
            "created_desc" => "n.created_at DESC,",
            "updated_desc" => "n.modified_at DESC,",
            "date_desc" => "n.day DESC,",
            _ => "",
        };
        let metadata_filters = if selected {
            // Retain NULL timestamps here so coverage can be checked after all
            // remaining filters. Known out-of-range values are removed in SQL.
            "AND (NOT ?13 OR n.day IS NULL AND EXISTS(
                SELECT 1 FROM folders f JOIN folder_preferences pref ON pref.folder_id=f.id
                WHERE f.id=n.folder_id AND f.workspace_id=n.workspace_id
                AND f.area='notes' AND pref.view_mode='BOARD'
            ))
            AND (NOT ?14 OR p.column_id IS NULL)
            AND (?15!='note' OR n.day IS NULL)
            AND (?15!='journal' OR n.day IS NOT NULL)
            AND (?16 IS NULL OR n.day>=?16) AND (?17 IS NULL OR n.day<?17)"
        } else {
            ""
        };
        let timestamp_filters = if selected && !task {
            "AND (?18 IS NULL OR n.created_at IS NULL OR n.created_at>=?18)
            AND (?19 IS NULL OR n.created_at IS NULL OR n.created_at<?19)
            AND (?20 IS NULL OR n.modified_at IS NULL OR n.modified_at>=?20)
            AND (?21 IS NULL OR n.modified_at IS NULL OR n.modified_at<?21)"
        } else {
            ""
        };
        let column = if selected && !board_only {
            "CASE WHEN EXISTS(
                SELECT 1 FROM folder_preferences pref WHERE pref.folder_id=n.folder_id
                AND pref.view_mode='BOARD'
            ) THEN p.column_id END"
        } else {
            "p.column_id"
        };
        let sql=format!("SELECT n.id,n.workspace_id,n.title,n.day,n.folder_id,n.revision,n.task_epoch,{column},
 (SELECT json_group_array(m.event_id ORDER BY m.event_id) FROM meeting_notes m JOIN chat_events e ON e.id=m.event_id JOIN chat_calendar_spaces cs ON cs.calendar_id=e.calendar_id AND cs.workspace_id=n.workspace_id WHERE m.note_id=n.id),
 CASE WHEN ?9 THEN n.markdown END, CASE WHEN ?10 THEN n.checklist END, {date_fields}
 FROM notes n {join} LEFT JOIN card_positions p ON p.note_id=n.id AND p.folder_id=n.folder_id
 WHERE n.workspace_id IN (SELECT value FROM json_each(?1)) AND n.deleted_at IS NULL AND n.area='notes'
 AND (?3 IS NULL OR n.folder_id=?3) AND (?4 IS NULL OR n.day=?4)
 AND (?5 IS NULL OR n.id=?5 AND NOT ?6 OR ?6 AND n.id<>?5 AND EXISTS(
 SELECT 1 FROM notes src,json_each(src.wiki_bindings) b WHERE src.workspace_id=n.workspace_id AND src.deleted_at IS NULL AND src.area='notes'
 AND src.id IN(n.id,?5) AND json_extract(b.value,'$.targetId')=iif(src.id=n.id,?5,n.id)))
 AND (?7 IS NULL OR p.column_id=?7)
 AND (?8 IS NULL OR EXISTS(SELECT 1 FROM references_index WHERE note_id=n.id AND kind='tag' AND value=?8))
 AND (?12 IS NULL OR n.id IN (SELECT value FROM json_each(?12)))
 AND (NOT ?10 OR n.checklist!='[]' OR instr(n.markdown,'[')>0)
 {metadata_filters} {timestamp_filters}
 ORDER BY {rank}{order} n.id,n.workspace_id LIMIT ?11");
        let mut stmt = db.prepare(&self.authorized(&sql))?;
        let cap = if search { 128_i64 } else { 20_000 };
        let limit = if selected { -1 } else { cap + 1 };
        let note_ids = note_ids.map(|v| json!(v).to_string());
        let folder = a["folderId"].as_str();
        let day_filter = a["day"].as_str();
        let column_filter = a["columnId"].as_str();
        let tag = a["tag"].as_str();
        let with_md = search || read || task;
        let mut parameters: Vec<&dyn rusqlite::ToSql> = vec![
            &spaces,
            &fts,
            &folder,
            &day_filter,
            &note,
            &linked,
            &column_filter,
            &tag,
            &with_md,
            &task,
            &limit,
            &note_ids,
        ];
        let unassigned = a["unassigned"] == true;
        let journal_from = a["journalFrom"].as_str();
        let journal_before = a["journalBefore"].as_str();
        if selected {
            parameters.extend(params![
                board_only,
                unassigned,
                self.kind,
                journal_from,
                journal_before
            ]);
        }
        if selected && !task {
            parameters.extend(params![
                self.dates.created.0,
                self.dates.created.1,
                self.dates.modified.0,
                self.dates.modified.1
            ]);
        }
        let mut rows = stmt.query(parameters.as_slice())?;
        let zone = if selected && !task && self.kind != "journal" {
            Some(jiff::tz::TimeZone::get(&self.zone).map_err(|_| Error::Invalid)?)
        } else {
            None
        };
        let mut scanned = 0;
        let mut bytes = 0;
        let boards = folders
            .iter()
            .filter(|f| f["kind"] == "board")
            .map(|f| string(f, "id"))
            .collect::<HashSet<_>>();
        let mut ranked = Vec::new();
        let mut seen = HashSet::new();
        let mut duplicates = HashSet::new();
        let text_filter = string(a, "query").trim().to_lowercase();
        while let Some(row) = rows.next()? {
            scanned += 1;
            if !selected && scanned > cap {
                out.partial = true;
                break;
            }
            let day: Option<String> = row.get(3)?;
            let folder: Option<String> = row.get(4)?;
            let board = folder.as_deref().is_some_and(|id| boards.contains(id));
            if (self.kind == "note" && day.is_some())
                || (self.kind == "journal" && day.is_none())
                || (!selected && (self.kind == "card" || a["operation"] == "BOARD_TASKS") && !board)
            {
                continue;
            }
            let title: String = row.get(2)?;
            if !task
                && !search
                && !day
                    .as_deref()
                    .unwrap_or(&title)
                    .to_lowercase()
                    .contains(&text_filter)
            {
                continue;
            }
            let meetings: Value =
                serde_json::from_str(&row.get::<_, String>(8)?).map_err(|_| Error::Invalid)?;
            if !meeting_ids.is_empty()
                && !meetings
                    .as_array()
                    .is_some_and(|ids| meeting_ids.iter().any(|id| ids.contains(id)))
            {
                continue;
            }
            let id: String = row.get(0)?;
            let mut item = json!({"id":id,"kind":if day.is_some(){"journal"}else{"note"},"title":day.as_ref().unwrap_or(&title),"spaceId":row.get::<_,String>(1)?,"day":day,"folderId":folder,"columnId":row.get::<_,Option<String>>(7)?,"meetingIds":meetings,"revision":row.get::<_,i64>(5)?,"epoch":row.get::<_,i64>(6)?});
            if !search && !read && !task {
                if selected && day.is_none() {
                    let created: Option<String> = row.get(11)?;
                    let modified: Option<String> = row.get(12)?;
                    if self
                        .dates
                        .missing_filter_date(created.as_deref(), modified.as_deref())
                    {
                        out.unknown_dates = true;
                        continue;
                    }
                    let local = selection::local_date(modified.as_deref(), zone.as_ref())?;
                    out.unknown_dates |= sort == "created_desc" && created.is_none()
                        || sort == "updated_desc" && modified.is_none()
                        || a["groupBy"] == "period" && local.is_none();
                    item["createdAt"] = json!(created);
                    item["updatedAt"] = json!(modified);
                    item["localDate"] = json!(local);
                }
                out.add(item);
                continue;
            }
            let md: String = row.get(9)?;
            bytes += md.len();
            if bytes > 16_000_000 {
                out.partial = true;
                break;
            }
            if task {
                let meta: Vec<Value> =
                    serde_json::from_str(&row.get::<_, String>(10)?).map_err(|_| Error::Invalid)?;
                let tasks = markers(&md);
                if tasks.len() != meta.len() {
                    out.partial = true;
                    continue;
                }
                for (t, b) in tasks.iter().zip(meta) {
                    if !b["id"].as_str().is_some_and(|id| valid_id(id).is_ok()) {
                        out.partial = true;
                        continue;
                    }
                    if !seen.insert(b["id"].clone()) {
                        duplicates.insert(b["id"].clone());
                        out.partial = true;
                        continue;
                    }
                    if !t.text.to_lowercase().contains(&text_filter)
                        || !matches_filter(a, "taskId", &b["id"])
                    {
                        continue;
                    }
                    let date = day.as_deref().or(b["plannedDate"].as_str());
                    let status = t.status();
                    let overdue = status == "OPEN" && date.is_some_and(|d| d < self.today.as_str());
                    if !task_filter(
                        a,
                        status,
                        overdue,
                        date,
                        day.is_some(),
                        !b["recurrence"].is_null(),
                        &self.today,
                    ) {
                        continue;
                    }
                    let mut record = item.clone();
                    record["kind"] = json!("task");
                    record["id"] = b["id"].clone();
                    record["noteId"] = json!(id);
                    record["text"] = json!(t.text.chars().take(1000).collect::<String>());
                    record["status"] = json!(status);
                    record["effectiveDate"] = json!(date);
                    record["overdue"] = json!(overdue);
                    record["occurrenceDate"] = b["occurrenceDate"].clone();
                    record["recurrence"] = b["recurrence"].clone();
                    out.add(record);
                }
            } else {
                let mut chunks = chunks(&md);
                if chunks.is_empty() {
                    chunks.push((0, "", ""))
                }
                for (start, heading, text) in chunks {
                    if let Some(h) = a["heading"].as_str() {
                        if !heading.to_lowercase().contains(&h.to_lowercase()) {
                            continue;
                        }
                    }
                    let hay = format!("{heading}\n{text}").to_lowercase();
                    let score = terms.iter().filter(|t| hay.contains(*t)).count();
                    if search
                        && score == 0
                        && (start != 0 || !terms.iter().any(|t| title.to_lowercase().contains(t)))
                    {
                        continue;
                    }
                    item["heading"] = json!(heading);
                    item["start"] = json!(start);
                    item["text"] = json!(text);
                    ranked.push((score, item.clone()));
                    if ranked.len() >= 4096 {
                        out.partial = true;
                        break;
                    }
                }
                if ranked.len() >= 4096 {
                    break;
                }
            }
        }
        if selected && !duplicates.is_empty() {
            // A duplicate task identity cannot be cited or paginated safely.
            return Err(Error::Conflict);
        }
        if !duplicates.is_empty() {
            out.items.retain(|v| !duplicates.contains(&v["id"]))
        }
        ranked.sort_by_key(|r| std::cmp::Reverse(r.0));
        for (_, v) in ranked {
            out.add(v)
        }
        Ok(())
    }
}

fn matches_filter(a: &Value, key: &str, v: &Value) -> bool {
    a[key].is_null() || a[key] == *v
}
fn recurrence(a: &Value, rec: bool) -> bool {
    match string(a, "recurrence") {
        "RECURRING" => rec,
        "NON_RECURRING" => !rec,
        _ => true,
    }
}
fn task_filter(
    a: &Value,
    status: &str,
    overdue: bool,
    date: Option<&str>,
    journal: bool,
    rec: bool,
    today: &str,
) -> bool {
    if !recurrence(a, rec)
        || matches!(
            (string(a, "source"), journal),
            ("NOTE", true) | ("JOURNAL", false)
        )
    {
        return false;
    }
    if a["from"]
        .as_str()
        .is_some_and(|from| date.is_none_or(|d| d < from))
        || a["to"]
            .as_str()
            .is_some_and(|to| date.is_none_or(|d| d > to))
    {
        return false;
    }
    let state =
        match a["status"]
            .as_str()
            .unwrap_or(if a["taskId"].is_null() { "OPEN" } else { "ALL" })
        {
            "ALL" => true,
            "OVERDUE" => overdue,
            "SCHEDULED" => status == "OPEN" && date.is_some(),
            v => v == status,
        };
    state
        && match string(a, "planning") {
            "OVERDUE" => overdue,
            "UNDATED" => date.is_none(),
            "TODAY" => date == Some(today),
            "ON" => date == a["from"].as_str(),
            "UPCOMING" => status == "OPEN" && date.is_some_and(|d| d >= today),
            _ => true,
        }
}

pub struct Marker<'a> {
    pub text: &'a str,
    pub at: usize,
    pub end: usize,
    pub start: usize,
    pub marker: u8,
}
impl Marker<'_> {
    pub fn status(&self) -> &'static str {
        match self.marker {
            b'x' | b'X' => "DONE",
            b'-' => "CANCELED",
            _ => "OPEN",
        }
    }
}
pub fn markers(md: &str) -> Vec<Marker<'_>> {
    use pulldown_cmark::{Event, Parser, Tag};
    Parser::new(md)
        .into_offset_iter()
        .filter_map(|(event, span)| {
            if !matches!(event, Event::Start(Tag::Item)) {
                return None;
            }
            let block = &md[span.clone()];
            let first = block.lines().next()?;
            let prefix = first.find('[')?;
            let head = first[..prefix].trim_end();
            if head.len() >= prefix
                || !(matches!(head, "-" | "+" | "*")
                    || (head.ends_with(['.', ')'])
                        && head[..head.len() - 1].parse::<u32>().is_ok()))
            {
                return None;
            }
            let tail = &first[prefix..];
            let marker = *tail.as_bytes().get(1)?;
            if !matches!(marker, b' ' | b'\t' | b'-' | b'x' | b'X')
                || tail.as_bytes().get(2) != Some(&b']')
                || tail
                    .as_bytes()
                    .get(3)
                    .is_some_and(|c| !c.is_ascii_whitespace())
            {
                return None;
            }
            Some(Marker {
                text: tail[3..].trim(),
                at: span.start + prefix + 1,
                start: span.start,
                end: span.end,
                marker,
            })
        })
        .collect()
}

// Heading and paragraph boundaries, UTF-16 offsets for the editor.
fn chunks(md: &str) -> Vec<(usize, &str, &str)> {
    let mut out = vec![];
    let mut heading = "";
    let mut start = 0;
    let mut utf = 0;
    let mut length = 0;
    let mut fence = None;
    for (i, c) in md.char_indices() {
        let mut split = false;
        let mut next = None;
        if i == 0 || md.as_bytes()[i - 1] == b'\n' {
            let line = md[i..].lines().next().unwrap_or("");
            let marker = line.get(..3).filter(|v| matches!(*v, "~~~" | "```"));
            if fence.is_none() {
                if line.starts_with('#') && line.trim_start_matches('#').starts_with(' ') {
                    split = true;
                    next = Some(line.trim_start_matches('#').trim());
                }
                split |= length > 1200 && line.trim().is_empty();
            }
            if marker.is_some() {
                if marker == fence {
                    fence = None
                } else if fence.is_none() {
                    fence = marker
                }
            }
        }
        if i > start && (split || length + c.len_utf16() > 2400) {
            out.push((utf, heading, &md[start..i]));
            utf += length;
            length = 0;
            start = i;
        }
        if let Some(h) = next {
            heading = &h[..h.floor_char_boundary(320)]
        }
        length += c.len_utf16();
    }
    if start < md.len() {
        out.push((utf, heading, &md[start..]))
    }
    out
}

#[derive(Default)]
struct Rows {
    items: Vec<Value>,
    partial: bool,
    external: bool,
    local_only: bool,
    unavailable: bool,
    unknown_dates: bool,
    selection: Option<Selection>,
}
impl Rows {
    // Never distinguish an inaccessible identity from a guessed or deleted one.
    fn deny_meeting(&mut self, q: &Query) -> Result<()> {
        if q.run.is_none() {
            return Err(Error::Missing);
        }
        *self = Self {
            unavailable: true,
            ..Self::default()
        };
        Ok(())
    }
    fn add(&mut self, v: Value) {
        if let Some(selection) = &mut self.selection {
            selection.add(v);
        } else if self.items.len() < 30000 {
            self.items.push(v)
        } else {
            self.partial = true
        }
    }
    fn page(self, q: &Query, cols: BTreeMap<String, Value>) -> Result<Value> {
        if let Some(selection) = self.selection {
            return selection.finish(q, cols, self.partial, self.unknown_dates);
        }
        let agg = q.name == "aggregate_entities";
        let search = q.name == "search_notes";
        let mut items = self.items;
        let count = items.len();
        let accuracy = if self.partial || self.external || self.local_only || self.unavailable {
            "PARTIAL"
        } else if search {
            "MATCHES_ONLY"
        } else {
            "EXACT"
        };
        if agg && !self.unavailable {
            let mut groups = BTreeMap::new();
            let by = string(&q.args, "groupBy");
            if by == "column" {
                for id in cols.keys() {
                    if matches_filter(&q.args, "columnId", &json!(id)) {
                        groups.insert(id.clone(), 0);
                    }
                }
            }
            for r in &items {
                let key = match by {
                    "space" => string(r, "spaceId"),
                    "folder" => string(r, "folderId"),
                    "status" => string(r, "status"),
                    "plannedDate" => string(r, "effectiveDate"),
                    "column" => string(r, "columnId"),
                    "hasNote" => {
                        if r["notes"].as_array().is_some_and(Vec::is_empty) {
                            "no"
                        } else {
                            "yes"
                        }
                    }
                    "recurring" if r["origin"] == "EXTERNAL" => "UNKNOWN",
                    "recurring" if r["kind"] == "meeting" => {
                        if r["recurring"] == true {
                            "yes"
                        } else {
                            "no"
                        }
                    }
                    "recurring" => {
                        if r["seriesId"].is_null() && r["recurrence"].is_null() {
                            "no"
                        } else {
                            "yes"
                        }
                    }
                    "sourceType" => {
                        if r["day"].is_null() {
                            "NOTE"
                        } else {
                            "JOURNAL"
                        }
                    }
                    "period" => r["day"]
                        .as_str()
                        .or_else(|| r["localDate"].as_str())
                        .or_else(|| r["start"].as_str()?.get(..10))
                        .unwrap_or(""),
                    _ => "total",
                };
                *groups.entry(key.to_owned()).or_default() += 1;
            }
            items = vec![
                json!({"kind":"aggregate","count":if self.partial{None}else{Some(count)},"accuracy":accuracy,"selection":q.args}),
            ];
            if !by.is_empty() {
                items.extend(groups.into_iter().map(|(key,value)|json!({"kind":"aggregate","group":key,"label":cols.get(&key),"count":if self.partial{None}else{Some(value)},"accuracy":accuracy,"selection":q.args})));
            }
        }
        let mut names = BTreeMap::new();
        let ambiguous = items.iter().any(|r| {
            let title =
                string(r, if r["kind"] == "task" { "text" } else { "title" }).to_lowercase();
            !title.is_empty()
                && names
                    .insert(title, &r["id"])
                    .is_some_and(|id| id != &r["id"])
        });
        let total = items.len();
        let mut page = vec![];
        let mut size = 0;
        for v in items.into_iter().skip(q.skip).take(q.limit) {
            size += v.to_string().len();
            if size > 22000 {
                if page.is_empty() {
                    return Err(Error::TooLarge);
                }
                break;
            }
            page.push(v)
        }
        let next = q.skip + page.len();

        let mut result = json!({"accuracy":accuracy,"items":page,"nextCursor":(next<total).then_some(next),"complete":accuracy=="EXACT"&&q.skip==0&&next==total,"ambiguousTitles":ambiguous});
        if q.kind == "meeting"
            && !self.partial
            && !self.unavailable
            && q.skip == 0
            && (self.external || self.local_only)
        {
            result["emptySelection"] = json!(count == 0);
        }
        if self.local_only || self.unavailable {
            result["scope"] = json!(if self.unavailable {
                "NO_AUTHORIZED_MEETINGS"
            } else {
                "LOCAL_MEETINGS_ONLY"
            });
            result["accessLimit"] = json!("EXTERNAL_SOURCE_OPT_IN_REQUIRED");
        }
        if self.external {
            result["scope"] = json!("AUTHORIZED_LOCAL_MEETINGS");
            if matches!(string(&q.args, "recurrence"), "RECURRING" | "NON_RECURRING") {
                result["recurrenceLimit"] = json!("EXTERNAL_RECURRENCE_UNKNOWN");
            }
            result["coverageLimit"] = json!("EXTERNAL_COVERAGE_UNKNOWN");
        }
        Ok(result)
    }
}

pub fn resolve(db: &Connection, s: &Value) -> Result<Value> {
    let id = string(s, "id");
    let space = string(s, "spaceId");
    valid_id(id)?;
    valid_id(space)?;
    // A task can move between journal days. Follow the binding only if it
    // still names exactly one real checkbox inside the original workspace.
    let kind = string(s, "kind");
    if kind == "task" {
        let mut stmt=db.prepare("SELECT n.id,n.day,n.markdown,json_array_length(n.checklist)
           FROM notes n, json_each(n.checklist) b
           WHERE b.value->>'id'=?1 AND n.workspace_id=?2 AND n.deleted_at IS NULL AND n.area='notes' LIMIT 2")?;
        let mut rows = stmt.query(params![id, space])?;
        let row = rows.next()?.ok_or(Error::Missing)?;
        let md: String = row.get(2)?;
        if markers(&md).len() as i64 != row.get::<_, i64>(3)? {
            return Err(Error::Missing);
        }
        let target = json!({"note":row.get::<_,String>(0)?,"day":row.get::<_,Option<String>>(1)?,"task":id,"spaceId":space});
        if rows.next()?.is_some() {
            return Err(Error::Missing);
        }
        return Ok(target);
    }
    let sql = match kind {
        "folder" => "SELECT json_object('folder',id) FROM folders WHERE id=?1 AND workspace_id=?2 AND area='notes'",
        "board" => "SELECT json_object('folder',id) FROM folders f JOIN folder_preferences p ON p.folder_id=f.id
                    WHERE id=?1 AND workspace_id=?2 AND area='notes' AND p.view_mode='BOARD'",
        "meeting" => "SELECT json_object('meeting',e.id,'start',CASE WHEN NOT x.moved AND json_extract(source_time,'$.basis')='FLOATING' THEN substr(json_extract(source_time,'$.start'),1,10) ELSE e.start END,
                      'allDay',e.all_day OR coalesce(NOT x.moved AND json_extract(source_time,'$.basis')='FLOATING',0))
                      FROM chat_events e LEFT JOIN ics_instances x ON x.event_id=e.id JOIN chat_calendar_spaces cs ON e.calendar_id=cs.calendar_id WHERE e.id=?1 AND cs.workspace_id=?2",
        "note" | "journal" => "SELECT json_object('note',id,'day',day) FROM notes
                               WHERE id=?1 AND workspace_id=?2 AND deleted_at IS NULL AND area='notes'",
        _ => return Err(Error::Missing)
    };
    let raw: String = db
        .query_row(sql, params![id, space], |r| r.get(0))
        .optional()?
        .ok_or(Error::Missing)?;
    let mut dest: Value = serde_json::from_str(&raw).map_err(|_| Error::Invalid)?;
    if (kind == "journal") != dest["day"].is_string() {
        return Err(Error::Missing);
    }
    dest["spaceId"] = json!(space);
    Ok(dest)
}
