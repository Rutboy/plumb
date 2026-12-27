//! Transactional publication shared by initial subscription, replacement and poll.
use super::{
    changed, exists,
    ics::{self, parse, text, Destination},
    ics_engine::Engine,
    meetings, valid_id,
};
use crate::model::{Error, Result};
use rusqlite::{params, Connection, OptionalExtension, Transaction};
use serde_json::{json, Value};
use uuid::Uuid;

pub(super) fn editable(db: &Connection, id: &str) -> Result<()> {
    if exists(
        db,
        "SELECT EXISTS(SELECT 1 FROM events JOIN external_calendars USING(calendar_id) WHERE id=?)",
        [id],
    )? {
        return Err(Error::Invalid);
    }
    Ok(())
}
pub(super) fn writable(db: &Connection, cal: &str) -> Result<()> {
    if exists(
        db,
        "SELECT EXISTS(SELECT 1 FROM external_calendars WHERE calendar_id=?)",
        [cal],
    )? {
        return Err(Error::Invalid);
    }
    Ok(())
}

pub fn stage(
    db: &mut Connection,
    ws: &str,
    id: &str,
    zone: &str,
    target: Option<&str>,
    hash: &str,
) -> Result<Value> {
    valid_id(ws)?;
    valid_id(id)?;
    meetings::validate_zone(zone)?;
    let tx = db.transaction()?;
    ics::sweep(&tx)?;
    let previous_job = tx
        .query_row(
            "SELECT fingerprint,json_extract(source,'$.target'),zone FROM calendar_imports
        WHERE workspace=? AND id=? AND source IS NOT NULL",
            [ws, id],
            |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, Option<String>>(1)?,
                    r.get::<_, String>(2)?,
                ))
            },
        )
        .optional()?;
    if let Some((saved, previous, stored_zone)) = previous_job {
        if saved != hash || previous.as_deref() != target || zone != stored_zone {
            return Err(Error::Conflict);
        }
        return ics::status(&tx, ws, Some(id));
    }
    let revision = if let Some(cal) = target {
        valid_id(cal)?;
        meetings::calendar_anchor(&tx, ws, cal)?;
        tx.query_row(
            "SELECT revision FROM ics_subscriptions WHERE calendar_id=?",
            [cal],
            |r| r.get::<_, i64>(0),
        )?
    } else {
        0
    };
    if exists(
        &tx,
        "SELECT EXISTS(SELECT 1 FROM ics_subscriptions
        WHERE fingerprint=?1 AND calendar_id IS NOT ?2)",
        params![hash, target],
    )? {
        return Err(Error::Conflict);
    }
    let handle = Uuid::new_v4().to_string();
    tx.execute("INSERT INTO ics_credentials VALUES(?)", [&handle])?;
    let source = json!({"handle":handle,"target":target,"revision":revision});
    tx.execute(
        "INSERT INTO calendar_imports(id,workspace,fingerprint,filename,zone,state,source)
        VALUES(?,?,?,'',?,'parsing',?)",
        params![id, ws, hash, zone, source.to_string()],
    )?;
    tx.commit()?;
    ics::status(db, ws, Some(id))
}

pub struct Job {
    pub source: Value,
    pub zone: String,
    pub fingerprint: String,
    pub document: Option<String>,
}
pub fn job(db: &Connection, ws: &str, id: &str, state: &str) -> Result<Option<Job>> {
    let row = db
        .query_row(
            "SELECT source,zone,fingerprint,document FROM calendar_imports
        WHERE workspace=? AND id=? AND state=? AND source IS NOT NULL",
            [ws, id, state],
            |r| Ok((r.get::<_, String>(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .optional()?;
    row.map(|(raw, zone, fingerprint, document)| {
        Ok(Job {
            source: parse(&raw)?,
            zone,
            fingerprint,
            document,
        })
    })
    .transpose()
}
pub fn fail(db: &Connection, ws: &str, id: &str, problem: &str) -> Result<Value> {
    db.execute(
        "UPDATE calendar_imports SET state='failed',document=NULL,summary=NULL,
        source=json_set(source,'$.problem',?3)
        WHERE workspace=?1 AND id=?2 AND source IS NOT NULL AND state IN ('parsing','queued')",
        [ws, id, problem],
    )?;
    ics::status(db, ws, Some(id))
}
pub fn ready(db: &mut Connection, ws: &str, id: &str, job: &Job, doc: Value) -> Result<Value> {
    let tx = db.transaction()?;
    let matched = tx.execute(
        "UPDATE calendar_imports SET source=?
        WHERE workspace=? AND id=? AND state='parsing' AND json_extract(source,'$.handle')=?",
        params![job.source.to_string(), ws, id, text(&job.source, "handle")?],
    )?;
    if matched == 0 {
        return ics::status(&tx, ws, Some(id));
    }
    let status = ics::finish(&tx, ws, id, &job.fingerprint, Ok(doc))?;
    tx.commit()?;
    Ok(status)
}

pub struct Snapshot {
    document: Value,
    rows: std::collections::HashMap<String, Vec<Value>>,
    captured: String,
    uids: String,
}
pub fn capture(db: &Connection, cal: Option<&str>) -> Result<String> {
    Ok(db.query_row("SELECT json_group_array(json_array(uid,json(slots),fingerprint,zone) ORDER BY uid) FROM (
    SELECT i.uid,iif(i.deleted,NULL,i.fingerprint) fingerprint,
        json_extract(i.definition,'$.timeZone') zone,
        json_group_array(json_array(x.identity,coalesce(json_extract(x.source_time,'$.originalDate'),
          substr(json_extract(x.source_time,'$.start'),1,10))) ORDER BY x.identity) slots
    FROM ics_items i JOIN ics_instances x ON x.item_id=i.id WHERE i.calendar_id=? GROUP BY i.uid)",[cal],|r|r.get(0))?)
}
pub fn prepare(document: Value, captured: String) -> Result<Snapshot> {
    if document["invalidCount"] != 0 {
        return Err(Error::Invalid);
    }
    let rows = Engine::new()?
        .reconcile(&document.to_string(), &captured)?
        .into_iter()
        .collect();
    let uids = document["items"]
        .as_array()
        .ok_or(Error::Invalid)?
        .iter()
        .map(|item| text(item, "uid"))
        .collect::<Result<Vec<_>>>()?;
    let uids = json!(uids).to_string();
    Ok(Snapshot {
        uids,
        document,
        rows,
        captured,
    })
}
fn apply(tx: &Transaction, cal: &str, snapshot: Snapshot) -> Result<()> {
    if capture(tx, Some(cal))? != snapshot.captured {
        return Err(Error::Conflict);
    }
    let doc = snapshot.document;
    let file = Uuid::new_v4().to_string();
    tx.execute(
        "INSERT INTO ics_files VALUES(?,?,?)",
        params![file, cal, doc["timezones"].to_string()],
    )?;
    // Keep retired rows (including their note FKs) as reusable identities.
    tx.execute("UPDATE ics_items SET deleted=1 WHERE calendar_id=?1 AND uid NOT IN (SELECT value FROM json_each(?2))",
        params![cal,snapshot.uids])?;

    for item in doc["items"].as_array().ok_or(Error::Invalid)? {
        let uid = text(item, "uid")?;
        if exists(
            tx,
            "SELECT EXISTS(SELECT 1 FROM ics_items
        WHERE calendar_id=? AND uid=? AND fingerprint=? AND NOT deleted
            AND json_extract(definition,'$.timeZone')=?)",
            params![cal, uid, text(item, "hash")?, text(item, "timeZone")?],
        )? {
            continue;
        }
        let mut def = item.clone();
        def.as_object_mut().ok_or(Error::Invalid)?.remove("event");
        def["version"] = json!(1);
        let recurring = item["recurring"].as_bool().ok_or(Error::Invalid)?;
        let key:String=tx.query_row("INSERT INTO ics_items(id,calendar_id,file_id,uid,fingerprint,recurring,definition,deleted)
        VALUES(?,?,?,?,?,?,?,?)
          ON CONFLICT(calendar_id,uid) DO UPDATE SET file_id=excluded.file_id,fingerprint=excluded.fingerprint,
          recurring=excluded.recurring,definition=excluded.definition,deleted=excluded.deleted RETURNING id",
            params![Uuid::new_v4().to_string(),cal,file,uid,text(item,"hash")?,recurring,def.to_string(),item["cancelled"]==true],|r|r.get(0))?;
        tx.execute("UPDATE ics_instances SET source_time=json_set(source_time,'$.retired',1) WHERE item_id=?",[&key])?;
        if item["cancelled"] == true {
            continue;
        }
        if recurring {
            for event in snapshot.rows.get(uid).ok_or(Error::Invalid)? {
                ics::put_instance(tx, &key, cal, item, event, true)?;
            }
        } else {
            ics::put_instance(tx, &key, cal, item, &item["event"], true)?;
        }
    }
    tx.execute(
        "DELETE FROM ics_files
        WHERE calendar_id=? AND NOT EXISTS(SELECT 1 FROM ics_items WHERE file_id=ics_files.id)",
        [cal],
    )?;
    Ok(())
}

pub fn publish(
    db: &mut Connection,
    ws: &str,
    id: &str,
    job: &Job,
    snapshot: Snapshot,
) -> Result<Value> {
    let tx = db.transaction()?;
    let status = ics::status(&tx, ws, Some(id))?;
    if status["state"] != "queued" {
        return Ok(status);
    }
    let dest: Destination =
        serde_json::from_value(status["destination"].clone()).map_err(|_| Error::Invalid)?;
    let source = &job.source;
    let handle = text(source, "handle")?;
    let etag = source["etag"].as_str();
    let modified = source["modified"].as_str();
    let cal = match dest {
        Destination::Existing { id } if source["target"] == id => {
            meetings::calendar_anchor(&tx, ws, &id)?;
            let revision = source["revision"].as_i64().ok_or(Error::Invalid)?;
            changed(tx.execute(
                "UPDATE ics_subscriptions SET handle=?,fingerprint=?,zone=?,
                 revision=revision+1,generation=generation+1,etag=?,modified=?,
                 last_success=unixepoch(),next_poll=unixepoch()+900,problem=NULL,failures=0
                 WHERE calendar_id=? AND revision=?",
                params![
                    handle,
                    job.fingerprint,
                    job.zone,
                    etag,
                    modified,
                    id,
                    revision
                ],
            )?)?;
            id
        }
        Destination::New {
            ref name,
            ref color,
            ref space_ids,
        } if source["target"].is_null() => {
            ics::validate_destination(&tx, ws, &dest)?;
            let cal = Uuid::new_v4().to_string();
            tx.execute(
                "INSERT INTO calendars(id,workspace_id,name,color) VALUES(?,?,?,?)",
                params![cal, ws, name.trim(), color],
            )?;
            meetings::set_spaces(&tx, &cal, ws, space_ids.clone())?;
            tx.execute(
                "INSERT INTO ics_subscriptions(calendar_id,handle,fingerprint,zone,
                 revision,generation,etag,modified,last_success,next_poll)
                 VALUES(?,?,?,?,1,1,?,?,unixepoch(),unixepoch()+900)",
                params![cal, handle, job.fingerprint, job.zone, etag, modified],
            )?;
            cal
        }
        _ => return Err(Error::Conflict),
    };
    let result = json!({"calendarId":cal,"added":snapshot.document["eventCount"],"duplicates":0,"conflicts":0,"invalidCount":0});
    apply(&tx, &cal, snapshot)?;
    changed(tx.execute(
        "UPDATE calendar_imports SET state='completed',document=NULL,summary=NULL,result=?,
        source=json_remove(source,'$.modified','$.etag','$.handle')
        WHERE workspace=? AND id=? AND state='queued' AND json_extract(source,'$.handle')=?",
        params![result.to_string(), ws, id, handle],
    )?)?;
    tx.commit()?;
    ics::status(db, ws, Some(id))
}

pub struct Poll {
    pub cal: String,
    pub handle: String,
    pub fingerprint: String,
    pub generation: i64,
    pub revision: i64,
    pub etag: Option<String>,
    pub modified: Option<String>,
    pub failures: u32,
    pub zone: String,
}
pub fn due(db: &Connection) -> Result<Option<Poll>> {
    let row = db
        .query_row(
            "SELECT calendar_id,handle,fingerprint,generation,revision,etag,modified,failures,zone
        FROM ics_subscriptions WHERE handle IS NOT NULL AND next_poll<=unixepoch()
        ORDER BY next_poll,calendar_id LIMIT 1",
            [],
            |r| {
                Ok(Poll {
                    cal: r.get(0)?,
                    handle: r.get(1)?,
                    fingerprint: r.get(2)?,
                    generation: r.get(3)?,
                    revision: r.get(4)?,
                    etag: r.get(5)?,
                    modified: r.get(6)?,
                    failures: r.get(7)?,
                    zone: r.get(8)?,
                })
            },
        )
        .optional()?;
    Ok(row)
}
pub fn current(db: &Connection, p: &Poll) -> Result<bool> {
    exists(
        db,
        "SELECT EXISTS(SELECT 1 FROM ics_subscriptions
        WHERE calendar_id=? AND handle=? AND generation=? AND revision=?)",
        params![p.cal, p.handle, p.generation, p.revision],
    )
}
pub fn success(
    db: &mut Connection,
    p: &Poll,
    snapshot: Option<Snapshot>,
    etag: Option<&str>,
    modified: Option<&str>,
) -> Result<()> {
    let tx = db.transaction()?;
    if !current(&tx, p)? {
        return Err(Error::Conflict);
    }
    let fresh = snapshot.is_some();
    if let Some(s) = snapshot {
        apply(&tx, &p.cal, s)?
    }
    tx.execute("UPDATE ics_subscriptions SET generation=generation+?1,last_success=unixepoch(),next_poll=unixepoch()+900,
         failures=0,problem=NULL,etag=iif(?1,?2,etag),modified=iif(?1,?3,modified)
         WHERE calendar_id=?4",
        params![fresh,etag,modified,p.cal])?;
    tx.commit()?;
    Ok(())
}
pub fn delay(failures: u32, retry: i64) -> i64 {
    (60 * (1i64 << failures.min(6)))
        .min(3600)
        .max(retry.min(86400))
}
pub fn failure(db: &Connection, p: &Poll, problem: &str, retry: i64) -> Result<()> {
    db.execute(
        "UPDATE ics_subscriptions SET problem=?,failures=min(failures+1,6),next_poll=unixepoch()+?
        WHERE calendar_id=? AND handle=? AND generation=? AND revision=?",
        params![
            problem,
            delay(p.failures, retry),
            p.cal,
            p.handle,
            p.generation,
            p.revision
        ],
    )?;
    Ok(())
}
