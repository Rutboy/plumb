use super::{exists, ics_engine::Engine, meetings, name, valid_day, valid_id};
use crate::model::{Error, Result};
use rusqlite::{params, Connection, OptionalExtension, Transaction};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use uuid::Uuid;

#[derive(Deserialize, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum Destination {
    New {
        name: String,
        color: String,
        space_ids: Vec<String>,
    },
    Existing {
        id: String,
    },
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum Request {
    Subscribe {
        id: String,
        url: String,
        zone: String,
        target: Option<String>,
    },
    Stage {
        id: String,
        filename: String,
        body: String,
        zone: String,
    },
    Status {
        id: Option<String>,
    },
    Prepare {
        id: String,
    },
    Check {
        id: String,
        target: String,
    },
    Confirm {
        id: String,
        destination: Destination,
    },
    Publish {
        id: String,
    },
    Cancel {
        id: String,
    },
    Dismiss {
        id: String,
    },
    Range {
        from: String,
        to: String,
        zone: String,
        after: Option<String>,
    },
}

pub(super) fn text<'a>(v: &'a Value, k: &str) -> Result<&'a str> {
    v[k].as_str().ok_or(Error::Invalid)
}
pub(super) fn parse(s: &str) -> Result<Value> {
    serde_json::from_str(s).map_err(|_| Error::Invalid)
}

pub fn sweep(db: &Connection) -> Result<()> {
    db.execute("UPDATE calendar_imports SET state='cancelled',filename='',body=NULL,document=NULL,summary=NULL,dismissed=1 WHERE created < unixepoch()-86400 AND state IN ('parsing','ready')",[])?;
    Ok(())
}
pub fn status(db: &Connection, ws: &str, id: Option<&str>) -> Result<Value> {
    let raw:Option<String>=db.query_row("SELECT json_object('id',id,'state',state,'filename',filename,'subscription',json(iif(source IS NULL,'false','true')),'target',json_extract(source,'$.target'),'problem',json_extract(source,'$.problem'),'summary',json(summary),'destination',json(destination),'result',json(result))
 FROM calendar_imports WHERE workspace=?1
 AND (state<>'completed' OR json_extract(destination,'$.kind')='new' OR EXISTS(
  SELECT 1 FROM calendar_spaces WHERE workspace_id=?1 AND calendar_id=json_extract(destination,'$.id')))
 AND (id=?2 OR (?2 IS NULL AND dismissed=0 AND state NOT IN ('cancelled','failed'))) ORDER BY rowid DESC LIMIT 1",params![ws,id],|r|r.get(0)).optional()?;
    raw.map_or(Ok(Value::Null), |s| parse(&s))
}
pub fn input(db: &Connection, ws: &str, id: &str) -> Result<Option<(String, String, String)>> {
    Ok(db
        .query_row(
            "SELECT body,zone,fingerprint FROM calendar_imports WHERE workspace=? AND id=? AND state='parsing' AND source IS NULL",
            [ws, id],
            |r| Ok((r.get(0)?, r.get(1)?,r.get(2)?)),
        )
        .optional()?)
}
pub fn prepare(body: &str, zone: &str) -> Result<Value> {
    Engine::new()?.prepare(body, zone)
}
pub fn finish(
    db: &Connection,
    ws: &str,
    id: &str,
    fingerprint: &str,
    doc: Result<Value>,
) -> Result<Value> {
    if let Ok(doc) = doc {
        let summary = json!({"name":doc["name"],"range":doc["range"],"eventCount":doc["eventCount"],"seriesCount":doc["seriesCount"],"warnings":doc["warnings"],"invalidCount":doc["invalidCount"]});
        db.execute("UPDATE calendar_imports SET body=NULL,state='ready',document=?3,summary=?4 WHERE workspace=?1 AND id=?2 AND state='parsing' AND fingerprint=?5",params![ws,id,doc.to_string(),summary.to_string(),fingerprint])?;
    } else {
        db.execute("UPDATE calendar_imports SET state='failed',filename='',body=NULL WHERE workspace=?1 AND id=?2 AND state='parsing' AND fingerprint=?3",[ws,id,fingerprint])?;
    }
    status(db, ws, Some(id))
}

pub fn request(db: &mut Connection, ws: &str, request: Request) -> Result<Value> {
    valid_id(ws)?;
    if let Request::Prepare { id } = &request {
        if let Some((body, zone, fingerprint)) = input(db, ws, id)? {
            return finish(db, ws, id, &fingerprint, prepare(&body, &zone));
        }
        return status(db, ws, Some(id));
    }
    if let Request::Range {
        from,
        to,
        zone,
        after,
    } = &request
    {
        let page =
            read_page(db, ws, from, to, zone, after.as_deref(), false)?.project(from, to, zone)?;
        return commit_page(db, ws, page);
    }
    let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    sweep(&tx)?;
    let id = match request {
        Request::Status { id } => id,
        Request::Stage {
            id,
            filename,
            body,
            zone,
        } => {
            valid_id(&id)?;
            if body.len() > 32 * 1024 * 1024 {
                return Err(Error::TooLarge);
            }
            if body.is_empty()
                || filename.len() > 1024
                || !filename.to_ascii_lowercase().ends_with(".ics")
                || filename.contains(['/', '\\', '\0'])
            {
                return Err(Error::Invalid);
            }
            meetings::validate_zone(&zone)?;
            let hash = crate::ai::jobs::digest(format!(
                "{}:{}:{}",
                crate::ai::jobs::digest(&body),
                zone,
                filename
            ));
            if !exists(&tx,
              "SELECT EXISTS(SELECT 1 FROM calendar_imports WHERE id=? AND workspace=? AND fingerprint=?)",
              params![id,ws,hash])? {
              tx.execute("INSERT INTO calendar_imports(id,workspace,fingerprint,filename,zone,state,body)
                VALUES(?,?,?,?,?,'parsing',?)",params![id,ws,hash,filename,zone,body])?;
            }
            Some(id)
        }
        Request::Check { id, target } => {
            if status(&tx, ws, Some(&id))?["subscription"] == true {
                return Err(Error::Invalid);
            }
            let doc = document(&tx, ws, &id, "ready")?;
            return Ok(plan(&tx, ws, &target, &doc)?.counts());
        }
        Request::Confirm { id, destination } => {
            let prior = status(&tx, ws, Some(&id))?;
            let payload = serde_json::to_value(&destination).map_err(|_| Error::Invalid)?;
            if prior["state"] == "ready" {
                if prior["subscription"] == true {
                    match &destination {
                        Destination::Existing { id } if prior["target"] == *id => {
                            meetings::calendar_anchor(&tx, ws, id)?;
                        }
                        Destination::New { .. } if prior["target"].is_null() => {
                            validate_destination(&tx, ws, &destination)?
                        }
                        _ => return Err(Error::Invalid),
                    }
                } else {
                    validate_destination(&tx, ws, &destination)?;
                }
                tx.execute("UPDATE calendar_imports SET state='queued',destination=?1 WHERE id=?2 AND workspace=?3 AND state='ready'",params![payload.to_string(),id,ws])?;
            } else if prior["destination"] != payload {
                return Err(Error::Conflict);
            }
            Some(id)
        }
        Request::Publish { id } => {
            let job = status(&tx, ws, Some(&id))?;
            if job["state"] == "queued" {
                let destination: Destination = serde_json::from_value(job["destination"].clone())
                    .map_err(|_| Error::Invalid)?;
                if job["subscription"] == true {
                    return Err(Error::Invalid);
                }
                publish(&tx, ws, &id, destination)?;
            }
            Some(id)
        }
        Request::Cancel { id } => {
            tx.execute("UPDATE calendar_imports SET state='cancelled',filename='',body=NULL,document=NULL,summary=NULL,dismissed=1 WHERE workspace=? AND id=? AND state IN ('ready','parsing','queued')",[ws,&id])?;
            Some(id)
        }
        Request::Dismiss { id } => {
            tx.execute("UPDATE calendar_imports SET dismissed=1,summary=NULL WHERE workspace=? AND id=? AND state='completed'",[ws,&id])?;
            Some(id)
        }
        _ => return Err(Error::Invalid),
    };
    let result = status(&tx, ws, id.as_deref())?;
    tx.commit()?;
    Ok(result)
}

pub(super) fn validate_destination(tx: &Transaction, ws: &str, d: &Destination) -> Result<()> {
    match d {
        Destination::Existing { id } => {
            valid_id(id)?;
            super::subscriptions::writable(tx, id)?;
            meetings::calendar_anchor(tx, ws, id)?;
        }
        Destination::New {
            name: label,
            color,
            space_ids,
        } => {
            if name(label)?.encode_utf16().count() > 200
                || !matches!(
                    color.as_str(),
                    "blue"
                        | "green"
                        | "red"
                        | "orange"
                        | "amber"
                        | "teal"
                        | "cyan"
                        | "indigo"
                        | "violet"
                        | "pink"
                        | "brown"
                        | "neutral"
                )
                || space_ids.is_empty()
                || space_ids.len() > 1000
            {
                return Err(Error::Invalid);
            }
            let mut seen = std::collections::HashSet::new();
            for space in space_ids {
                valid_id(space)?;
                if !seen.insert(space)
                    || !exists(
                        tx,
                        "SELECT EXISTS(SELECT 1 FROM workspaces WHERE id=?)",
                        [space],
                    )?
                {
                    return Err(Error::Invalid);
                }
            }
        }
    }
    Ok(())
}

fn document(tx: &Transaction, ws: &str, id: &str, state: &str) -> Result<Value> {
    let raw: String = tx.query_row(
        "SELECT document FROM calendar_imports WHERE workspace=? AND id=? AND state=?",
        [ws, id, state],
        |r| r.get(0),
    )?;
    parse(&raw)
}
#[derive(Default)]
struct Plan<'a> {
    fresh: Vec<&'a Value>,
    duplicates: usize,
    conflicts: usize,
}
impl Plan<'_> {
    fn counts(&self) -> Value {
        json!({"added":self.fresh.len(),"duplicates":self.duplicates,"conflicts":self.conflicts})
    }
}

fn plan<'a>(tx: &Transaction, ws: &str, cal: &str, doc: &'a Value) -> Result<Plan<'a>> {
    super::subscriptions::writable(tx, cal)?;
    meetings::calendar_anchor(tx, ws, cal)?;
    let mut known = HashMap::new();
    let mut rows = tx.prepare("SELECT uid,fingerprint FROM ics_items WHERE calendar_id=?")?;
    for pair in rows.query_map([cal], |r| {
        Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
    })? {
        let (uid, hash) = pair?;
        known.insert(uid, hash);
    }
    let mut legacy=tx.prepare("SELECT import_key FROM events e WHERE calendar_id=? AND import_key IS NOT NULL AND NOT EXISTS(SELECT 1 FROM ics_instances WHERE event_id=e.id)")?;
    let mut ambiguous = false;
    for key in legacy.query_map([cal], |r| r.get::<_, String>(0))? {
        let value = parse(&key?).unwrap_or_default();
        if let Some(uid) = value[0].as_str() {
            known.entry(uid.to_owned()).or_default();
        } else {
            ambiguous = true;
        }
    }
    let mut plan = Plan::default();
    for item in doc["items"].as_array().ok_or(Error::Invalid)? {
        match known.get(text(item, "uid")?) {
            Some(hash) if hash == text(item, "hash")? => plan.duplicates += 1,
            None if !ambiguous => plan.fresh.push(item),
            _ => plan.conflicts += 1,
        }
    }
    Ok(plan)
}

fn publish(tx: &Transaction, ws: &str, id: &str, d: Destination) -> Result<()> {
    validate_destination(tx, ws, &d)?;
    let doc = document(tx, ws, id, "queued")?;
    let mut spaces = None;
    let cal = match d {
        Destination::Existing { id } => id,
        Destination::New {
            name: label,
            color,
            space_ids,
        } => {
            let cal = Uuid::new_v4().to_string();
            tx.execute(
                "INSERT INTO calendars(id,workspace_id,name,color) VALUES(?,?,?,?)",
                params![cal, ws, name(&label)?, color],
            )?;
            spaces = Some(space_ids);
            cal
        }
    };
    let plan = plan(tx, ws, &cal, &doc)?;
    let mut result = plan.counts();
    result["calendarId"] = json!(cal);
    result["invalidCount"] = doc["invalidCount"].clone();
    if !plan.fresh.is_empty() {
        tx.execute(
            "INSERT INTO ics_files VALUES(?,?,?)",
            params![id, cal, doc["timezones"].to_string()],
        )?;
    }
    for item in plan.fresh {
        let key = Uuid::new_v4().to_string();
        let recurring = item["recurring"].as_bool().ok_or(Error::Invalid)?;
        let mut definition = item.clone();
        definition
            .as_object_mut()
            .ok_or(Error::Invalid)?
            .remove("event");
        definition["version"] = json!(1);
        tx.execute("INSERT INTO ics_items(id,calendar_id,file_id,uid,fingerprint,recurring,definition) VALUES(?,?,?,?,?,?,?)",params![key,cal,id,text(item,"uid")?,text(item,"hash")?,recurring,definition.to_string()])?;
        if !recurring && item["cancelled"] != true {
            insert(tx, &key, &cal, item, &item["event"])?;
        }
    }
    if let Some(spaces) = spaces {
        meetings::set_spaces(tx, &cal, ws, spaces)?;
    }
    super::changed(tx.execute("UPDATE calendar_imports SET state='completed',filename='',document=NULL,summary=NULL,result=? WHERE id=? AND state='queued'",params![result.to_string(),id])?)
}

fn insert(tx: &Transaction, key: &str, cal: &str, item: &Value, event: &Value) -> Result<bool> {
    put_instance(tx, key, cal, item, event, false)
}

pub(super) fn put_instance(
    tx: &Transaction,
    key: &str,
    cal: &str,
    item: &Value,
    event: &Value,
    reconcile: bool,
) -> Result<bool> {
    let identity = text(event, "sourceInstanceId")?;
    if parse(identity)?[0] != item["uid"] {
        return Err(Error::Invalid);
    }
    let existing:Option<(Option<String>,bool)>=tx.query_row("SELECT event_id,coalesce(json_extract(source_time,'$.retired'),0) FROM ics_instances WHERE item_id=? AND identity=?",[key,identity],|r|Ok((r.get(0)?,r.get(1)?))).optional()?;
    let id = match existing {
        Some((Some(id), retired)) if reconcile || retired => id,
        Some(_) => return Ok(false),
        None => Uuid::new_v4().to_string(),
    };
    let all_day = event["allDay"].as_bool().ok_or(Error::Invalid)?;
    let (start, end) = (text(event, "start")?, text(event, "end")?);
    super::valid_interval(tx, start, end, all_day)?;
    let details = event["details"].as_object().cloned().unwrap_or_default();
    if !all_day {
        meetings::instant(start)?;
        meetings::instant(end)?;
    }
    let zone = match event["sourceTime"]["basis"].as_str() {
        Some("INSTANT") => "UTC",
        Some("ZONED") => event["sourceTime"]["tzid"]
            .as_str()
            .filter(|z| meetings::validate_zone(z).is_ok())
            .unwrap_or(text(item, "timeZone")?),
        _ => text(item, "timeZone")?,
    };
    meetings::validate_zone(zone)?;
    super::changed(tx.execute("INSERT INTO events(id,workspace_id,calendar_id,title,start,end,all_day,location,description,import_key,details,time_zone,updated_at)
 SELECT ?1,workspace_id,id,?2,?3,?4,?5,?6,?7,?8,?9,?10,strftime('%Y-%m-%dT%H:%M:%fZ','now') FROM calendars WHERE id=?11
 ON CONFLICT(id) DO UPDATE SET title=excluded.title,start=excluded.start,end=excluded.end,all_day=excluded.all_day,
 location=excluded.location,description=excluded.description,details=excluded.details,time_zone=excluded.time_zone,updated_at=excluded.updated_at
 WHERE events.calendar_id=excluded.calendar_id AND events.import_key=excluded.import_key",
 params![id,text(event,"title")?,start,end,all_day,details.get("location").and_then(Value::as_str).unwrap_or(""),details.get("description").and_then(Value::as_str).unwrap_or(""),identity,json!(details).to_string(),zone,cal])?)?;
    tx.execute(
        "INSERT INTO ics_instances(item_id,identity,event_id,source_time) VALUES(?,?,?,?)
        ON CONFLICT(item_id,identity) DO UPDATE SET source_time=excluded.source_time,exception=0,moved=0",
        params![key, identity, id, event["sourceTime"].to_string()],
    )?;
    Ok(true)
}

pub fn stamp(db: &Connection, ws: &str) -> Result<String> {
    let signature:String=db.query_row("SELECT json_group_array(json_array(id,calendar_id,fingerprint,until_date,(SELECT generation FROM ics_subscriptions WHERE calendar_id=i.calendar_id)) ORDER BY id) FROM ics_items i JOIN calendar_spaces s USING(calendar_id) WHERE s.workspace_id=? AND i.recurring AND NOT deleted",[ws],|r|r.get(0))?;
    Ok(if signature == "[]" {
        String::new()
    } else {
        crate::ai::jobs::digest(signature)
    })
}

pub fn validate_window(db: &Connection, from: &str, to: &str, zone: &str) -> Result<()> {
    valid_day(db, from)?;
    valid_day(db, to)?;
    meetings::validate_zone(zone)?;
    if !exists(
        db,
        "SELECT julianday(?2)-julianday(?1) BETWEEN 1 AND 62",
        [from, to],
    )? {
        return Err(Error::Invalid);
    }
    Ok(())
}

// A page is internal only. IPC accepts a date range and optional cursor,
// never the rules, membership proof or output of a projection.
struct Rule {
    id: String,
    calendar: String,
    definition: String,
    zones: String,
    until: Option<String>,
}
pub struct Page {
    stamp: String,
    rules: Vec<Rule>,
    more: bool,
}
pub struct Projection {
    stamp: String,
    groups: Vec<(Rule, Vec<Value>)>,
    more: bool,
}

pub fn read_page(
    db: &Connection,
    ws: &str,
    from: &str,
    to: &str,
    zone: &str,
    after: Option<&str>,
    chat: bool,
) -> Result<Page> {
    validate_window(db, from, to, zone)?;
    if let Some(cursor) = after {
        valid_id(cursor)?;
    }
    let mut stmt=db.prepare("SELECT i.id,i.calendar_id,i.definition,f.zones,i.until_date FROM ics_items i JOIN ics_files f ON i.file_id=f.id
      JOIN calendar_spaces s ON s.calendar_id=i.calendar_id WHERE s.workspace_id=? AND i.recurring AND NOT i.deleted AND i.id>? AND (NOT ? OR i.calendar_id NOT IN (SELECT calendar_id FROM external_calendars)) ORDER BY i.id LIMIT 129")?;
    let mut rows = stmt.query(params![ws, after.unwrap_or_default(), chat])?;
    let mut page = Page {
        stamp: stamp(db, ws)?,
        rules: vec![],
        more: false,
    };
    let mut bytes = 0;
    while let Some(row) = rows.next()? {
        if page.rules.len() == 128 || bytes >= 8 * 1024 * 1024 {
            page.more = true;
            break;
        }
        let rule = Rule {
            id: row.get(0)?,
            calendar: row.get(1)?,
            definition: row.get(2)?,
            zones: row.get(3)?,
            until: row.get(4)?,
        };
        bytes += rule.definition.len() + rule.zones.len();
        page.rules.push(rule);
    }
    Ok(page)
}
impl Page {
    pub fn project(self, from: &str, to: &str, zone: &str) -> Result<Projection> {
        let mut out = Projection {
            stamp: self.stamp,
            groups: vec![],
            more: self.more,
        };
        if self.rules.is_empty() {
            return Ok(out);
        }
        let engine = Engine::new()?;
        let mut total = 0;
        let mut size = 0;
        for rule in self.rules {
            if total >= 5000 || size >= 16 * 1024 * 1024 {
                out.more = true;
                break;
            }
            let events = engine.expand(&rule.definition, &rule.zones, from, to, zone)?;
            total += events.len();
            for event in &events {
                size += event.to_string().len();
            }
            out.groups.push((rule, events));
        }
        Ok(out)
    }
}
impl Projection {
    fn apply(
        self,
        tx: &Transaction,
        ws: &str,
        budget: &mut usize,
    ) -> Result<(bool, Option<String>)> {
        if self.stamp != stamp(tx, ws)? {
            return Err(Error::Conflict);
        }
        let mut cursor = None;
        for (rule, events) in self.groups {
            let item = parse(&rule.definition)?;
            for event in events {
                if let Some(until) = &rule.until {
                    let original = event["sourceTime"]["originalDate"]
                        .as_str()
                        .or_else(|| event["sourceTime"]["start"].as_str()?.get(..10))
                        .ok_or(Error::Invalid)?;
                    if original > until.as_str() {
                        continue;
                    }
                }
                if *budget == 0 {
                    return Ok((false, cursor));
                }
                if insert(tx, &rule.id, &rule.calendar, &item, &event)? {
                    *budget -= 1;
                }
            }
            cursor = Some(rule.id);
        }
        Ok((!self.more, cursor))
    }
}
pub fn commit_page(db: &mut Connection, ws: &str, page: Projection) -> Result<Value> {
    let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    let mut budget = 5000;
    let (complete, after) = page.apply(&tx, ws, &mut budget)?;
    let signature = stamp(&tx, ws)?;
    tx.commit()?;
    Ok(json!({"complete":complete,"changed":budget<5000,"stamp":signature,"after":after}))
}

// Chat single-pass reads reject incomplete windows rather than returning an
// authoritative count. The UI can request subsequent pages independently.
#[cfg(test)]
pub fn expand(
    tx: &Transaction,
    ws: &str,
    from: &str,
    to: &str,
    zone: &str,
    budget: &mut usize,
) -> Result<bool> {
    let mut cursor = None;
    for _ in 0..40 {
        let page =
            read_page(tx, ws, from, to, zone, cursor.as_deref(), true)?.project(from, to, zone)?;
        let (complete, after) = page.apply(tx, ws, budget)?;
        if complete || *budget == 0 {
            return Ok(complete);
        }
        cursor = after;
    }
    Ok(false)
}

// Chat expands the same definitions without inserting slots. Existing
// identities, including tombstones and moves, always win.
pub(super) fn preview(
    db: &Connection,
    ws: &str,
    from: &str,
    to: &str,
    zone: &str,
    rows: &mut std::collections::BTreeMap<(String, String), Value>,
) -> Result<()> {
    let mut cursor = None;
    for _ in 0..40 {
        let page =
            read_page(db, ws, from, to, zone, cursor.as_deref(), true)?.project(from, to, zone)?;
        for (rule, events) in page.groups {
            for event in events {
                let identity = text(&event, "sourceInstanceId")?;
                let original = event["sourceTime"]["originalDate"]
                    .as_str()
                    .or_else(|| event["sourceTime"]["start"].as_str()?.get(..10))
                    .ok_or(Error::Invalid)?;
                if rule.until.as_deref().is_some_and(|until| original > until)
                    || db
                        .prepare_cached(
                            "SELECT 1 FROM ics_instances WHERE item_id=? AND identity=?",
                        )?
                        .exists(params![rule.id, identity])?
                {
                    continue;
                }
                let tz = match event["sourceTime"]["basis"].as_str() {
                    Some("INSTANT") => "UTC",
                    Some("ZONED") => event["sourceTime"]["tzid"].as_str().unwrap_or(zone),
                    _ => zone,
                };
                rows.insert((rule.id.clone(),identity.to_owned()),json!({"series":rule.id,"slot":original,"calendar":rule.calendar,"title":event["title"],"details":event["details"],"allDay":event["allDay"],"timeZone":tz,"start":event["start"],"end":event["end"]}));
                if rows.len() > 5000 {
                    return Err(Error::TooLarge);
                }
            }
            cursor = Some(rule.id);
        }
        if !page.more {
            return Ok(());
        }
    }
    Err(Error::TooLarge)
}

pub fn set_rule(tx: &Transaction, ws: &str, event: &str, rule: Option<&Value>) -> Result<bool> {
    let current:Option<(String,String)>=tx.query_row("SELECT i.id,coalesce(json_extract(x.source_time,'$.originalDate'),substr(json_extract(x.source_time,'$.start'),1,10))
      FROM ics_items i JOIN ics_instances x ON x.item_id=i.id JOIN calendar_spaces c USING(calendar_id) JOIN active_events e ON e.id=x.event_id
      WHERE x.event_id=? AND c.workspace_id=? AND i.recurring AND NOT deleted",[event,ws],|r|Ok((r.get(0)?,r.get(1)?))).optional()?;
    let Some((id, date)) = current else {
        return Ok(false);
    };
    if let Some(d) = rule {
        replace_rule(tx, &id, event, d)?;
        return Ok(true);
    }
    valid_day(tx, &date)?;
    tx.execute(
        "UPDATE ics_items SET until_date=min(coalesce(until_date,?1),?1) WHERE id=?2",
        params![date, id],
    )?;
    tx.execute(
        "UPDATE ics_instances SET exception=1 WHERE event_id=?",
        [event],
    )?;
    Ok(true)
}

// Keep the UID/fingerprint for duplicate detection. Only the native
// series will expand after conversion, with the original series UUID.
fn replace_rule(tx: &Transaction, id: &str, event: &str, d: &Value) -> Result<()> {
    let (cal,raw,zones,start,end,day,title,details,zone):(String,String,String,String,String,bool,String,String,String)=tx.query_row(
        "SELECT i.calendar_id,i.definition,f.zones,
        CASE WHEN NOT x.moved AND x.source_time->>'basis'='FLOATING' THEN floating_instant(?3,x.source_time->>'start') ELSE e.start END,
        CASE WHEN NOT x.moved AND x.source_time->>'endBasis'='FLOATING' THEN floating_instant(?3,x.source_time->>'end') ELSE e.end END,
        e.all_day,e.title,e.details,CASE WHEN NOT x.moved AND x.source_time->>'basis'='FLOATING' THEN ?3 ELSE e.time_zone END
        FROM ics_items i JOIN ics_files f ON i.file_id=f.id JOIN events e ON e.calendar_id=i.calendar_id
        JOIN ics_instances x ON x.event_id=e.id AND x.item_id=i.id WHERE i.id=?1 AND e.id=?2 AND i.calendar_id NOT IN (SELECT calendar_id FROM external_calendars)",
        params![id,event,text(d,"timeZone")?],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?,r.get(5)?,r.get(6)?,r.get(7)?,r.get(8)?)))?;
    let mut definition = d.clone();
    if !definition.is_object() {
        return Err(Error::Invalid);
    }
    definition["title"] = json!(title);
    definition["details"] = parse(&details)?;
    meetings::validate_write(tx, &definition)?;
    if definition["timeZone"] != zone || definition["allDay"] != day {
        return Err(Error::Invalid);
    }
    let anchor = text(&definition["rule"], "startDate")?;
    // The chosen exception keeps its exact instants, including seconds and
    // either side of a fold. Compare the rule against its civil minutes,
    // never resolve a wall time back to a possibly different instant.
    if day {
        if meetings::slot_times(tx, &definition, anchor)? != (start, end) {
            return Err(Error::Invalid);
        }
    } else {
        let tz = jiff::tz::TimeZone::get(&zone).map_err(|_| Error::Invalid)?;
        let start = meetings::instant(&start)?;
        let end = meetings::instant(&end)?;
        let last: String = tx.query_row(
            "SELECT date(?1,?2 || ' days')",
            params![anchor, definition["endDayOffset"].as_i64()],
            |r| r.get(0),
        )?;
        let matches = |instant, date: &str, key: &str| {
            let wall = tz.to_datetime(instant);
            wall.date().to_string() == date && definition[key] == wall.strftime("%H:%M").to_string()
        };
        if end <= start || !matches(start, anchor, "startTime") || !matches(end, &last, "endTime") {
            return Err(Error::Invalid);
        }
    }
    let item = parse(&raw)?;
    let (overrides, cancelled) = Engine::new()?.replacement(&raw, &zones)?;
    for row in overrides {
        insert(tx, id, &cal, &item, &row)?;
        tx.execute(
            "UPDATE ics_instances SET exception=1 WHERE item_id=? AND identity=?",
            params![id, text(&row, "sourceInstanceId")?],
        )?;
    }
    tx.execute(
        "INSERT INTO meeting_series(id,calendar_id,definition) VALUES(?,?,?)",
        params![id, cal, definition.to_string()],
    )?;
    // The target rule has one occurrence per civil day. A collision must
    // roll the entire replacement back, never drop an exception or note.
    if exists(tx,"SELECT EXISTS(SELECT 1 FROM ics_instances WHERE item_id=?
        GROUP BY coalesce(source_time->>'originalDate',substr(source_time->>'start',1,10)) HAVING count(*)>1)",[id])?{
        return Err(Error::Conflict);
    }
    tx.execute("INSERT INTO meeting_slots(series_id,slot,event_id,exception)
        SELECT item_id,coalesce(source_time->>'originalDate',substr(source_time->>'start',1,10)),event_id,
        iif(event_id=? OR exception OR moved,1,0) FROM ics_instances WHERE item_id=?",params![event,id])?;
    for date in cancelled {
        valid_day(tx, &date)?;
        if tx.execute(
            "INSERT OR IGNORE INTO meeting_slots(series_id,slot,exception) VALUES(?,?,1)",
            params![id, date],
        )? != 1
        {
            return Err(Error::Conflict);
        }
    }
    tx.execute("UPDATE events SET import_key=NULL WHERE id IN (SELECT event_id FROM meeting_slots WHERE series_id=?)",[id])?;
    tx.execute("UPDATE events SET time_zone=?1,start=floating_instant(?1,x.source_time->>'start'),
        end=CASE WHEN x.source_time->>'endBasis'='FLOATING' THEN floating_instant(?1,x.source_time->>'end') ELSE events.end END
        FROM ics_instances x WHERE x.item_id=?2 AND x.event_id=events.id AND NOT x.moved AND x.source_time->>'basis'='FLOATING'",params![zone,id])?;
    if exists(tx,"SELECT EXISTS(SELECT 1 FROM meeting_slots WHERE series_id=? AND slot=? AND event_id<>? AND NOT exception)",params![id,anchor,event])?{
        return Err(Error::Conflict);
    }
    // A moved seed starts the new pattern on its actual day. Reserve the
    // old identity as well, so neither day generates a second occurrence.
    if !exists(
        tx,
        "SELECT EXISTS(SELECT 1 FROM meeting_slots WHERE series_id=? AND slot=? AND event_id=?)",
        params![id, anchor, event],
    )? {
        tx.execute(
            "INSERT OR IGNORE INTO meeting_slots(series_id,slot,exception) VALUES(?,?,1)",
            params![id, anchor],
        )?;
    }
    let mut stmt=tx.prepare("SELECT event_id,slot FROM meeting_slots WHERE series_id=? AND exception=0 AND event_id IS NOT NULL")?;
    let ordinary = stmt
        .query_map([id], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    for (uuid, slot) in ordinary {
        let (start, end) = meetings::slot_times(tx, &definition, &slot)?;
        tx.execute("UPDATE events SET start=?,end=?,time_zone=?,all_day=?,title=?,details=?,location=coalesce(?,''),
           description=coalesce(?,'') WHERE id=?",params![start,end,zone,day,title,details,definition["details"]["location"].as_str(),definition["details"]["description"].as_str(),uuid])?;
        // These are regenerated rule slots, not user edits.
        tx.execute(
            "UPDATE meeting_slots SET exception=0 WHERE event_id=?",
            [uuid],
        )?;
    }
    tx.execute("DELETE FROM ics_instances WHERE item_id=?", [id])?;
    tx.execute("UPDATE ics_items SET deleted=1 WHERE id=?", [id])?;
    Ok(())
}

pub fn delete_series(tx: &Transaction, ws: &str, id: &str) -> Result<bool> {
    let key:Option<String>=tx.query_row("SELECT i.id FROM ics_items i JOIN ics_instances x ON x.item_id=i.id JOIN calendar_spaces c USING(calendar_id)
 WHERE x.event_id=? AND c.workspace_id=? AND i.recurring AND NOT deleted",[id,ws],|r|r.get(0)).optional()?;
    if let Some(key) = key {
        tx.execute(
            "DELETE FROM events WHERE id IN (SELECT event_id FROM ics_instances WHERE item_id=?)",
            [&key],
        )?;
        tx.execute("UPDATE ics_items SET deleted=1 WHERE id=?", [key])?;
        return Ok(true);
    }
    Ok(false)
}

pub fn validate_backup(db: &Connection) -> Result<()> {
    let bad="SELECT EXISTS(
        SELECT 1 FROM ics_items WHERE json_extract(definition,'$.version') IS NOT 1
        OR json_extract(definition,'$.uid') IS NOT uid OR uid='' OR length(uid)>1024
        OR (calendar_id IN (SELECT calendar_id FROM dav_calendars) AND
          (recurring<>0 OR deleted<>0 OR length(fingerprint)<>64 OR NOT EXISTS(
           SELECT 1 FROM dav_resources r WHERE r.item_id=ics_items.id AND length(r.href_hash)=64 AND coalesce(length(r.etag),0)<=1024)))
        OR (calendar_id NOT IN (SELECT calendar_id FROM dav_calendars) AND (
        json_extract(definition,'$.recurring') IS NOT recurring OR recurring NOT IN(0,1) OR deleted NOT IN(0,1)
        OR json_extract(definition,'$.hash') IS NOT fingerprint OR length(fingerprint)<>64
        OR json_type(definition,'$.cancelled') NOT IN ('true','false')
        OR coalesce(json_extract(definition,'$.ical'),'') NOT LIKE 'BEGIN:VCALENDAR%BEGIN:VEVENT%END:VEVENT%END:VCALENDAR%'))
        UNION ALL SELECT 1 FROM dav_resources r JOIN ics_items i ON i.id=r.item_id WHERE i.calendar_id NOT IN (SELECT calendar_id FROM dav_calendars)
        UNION ALL SELECT 1 FROM dav_calendars JOIN ics_subscriptions USING(calendar_id)
        UNION ALL SELECT 1 FROM dav_calendars WHERE selected NOT IN (0,1) OR available NOT IN (0,1)
        UNION ALL SELECT 1 FROM dav_calendars WHERE selected AND available GROUP BY account_id HAVING count(*)>100
        UNION ALL SELECT 1 FROM ics_files WHERE json_type(zones)<>'array'
        UNION ALL SELECT 1 FROM ics_instances x JOIN ics_items i ON i.id=x.item_id
        WHERE json_extract(identity,'$[0]') IS NOT uid OR json_array_length(identity)<>2
        OR moved NOT IN(0,1) OR exception NOT IN(0,1)
        UNION ALL SELECT 1 FROM calendar_imports WHERE state<>'completed' OR document IS NOT NULL OR body IS NOT NULL
        OR json_type(result,'$.calendarId') IS NOT 'text' OR json_type(result,'$.added') IS NOT 'integer'
        OR json_type(result,'$.conflicts') IS NOT 'integer' OR json_type(result,'$.invalidCount') IS NOT 'integer'
        OR json_type(destination) IS NOT 'object'
    )";
    if exists(db, bad, [])? {
        return Err(Error::Backup);
    }
    let mut zones =
        db.prepare("SELECT DISTINCT json_extract(definition,'$.timeZone') FROM ics_items")?;
    for zone in zones.query_map([], |r| r.get::<_, String>(0))? {
        meetings::validate_zone(&zone?)?;
    }
    let mut times = db.prepare("SELECT source_time FROM ics_instances")?;
    for raw in times.query_map([], |r| r.get::<_, String>(0))? {
        let time = parse(&raw?)?;
        for (key, basis) in [("start", "basis"), ("end", "endBasis")] {
            let value = text(&time, key)?;
            match text(&time, basis)? {
                "DATE" => valid_day(db, value)?,
                "FLOATING" | "INSTANT" | "ZONED" => {
                    if value.len() != 19
                        || value.starts_with("0000")
                        || value.as_bytes()[10] != b'T'
                        || value.parse::<jiff::civil::DateTime>().is_err()
                    {
                        return Err(Error::Backup);
                    }
                }
                _ => return Err(Error::Backup),
            }
        }
    }
    Ok(())
}
