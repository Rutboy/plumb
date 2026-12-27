//! Account revisions fence selection, restore and secret rotation. A window
//! confirms absence only for overlapping occurrences in its exact UTC interval.
use super::{array, exists, ics, subscriptions};
use crate::model::{Error, Result};
use rusqlite::{params, Connection, OptionalExtension, Transaction};
use serde_json::{json, Value};
use uuid::Uuid;
fn uuid() -> String {
    Uuid::new_v4().to_string()
}

pub struct Calendar {
    pub key: String,
    pub name: String,
    pub primary: bool,
    pub capabilities: Value,
}
pub struct Account<'a> {
    pub provider: &'a str,
    pub login: &'a str,
    pub origin: &'a str,
    pub identity: &'a str,
    pub handle: &'a str,
    pub revision: Option<&'a str>,
}
pub fn settings(db: &Connection) -> Result<Value> {
    Ok(
        json!({"integrations":array(db,"SELECT json_object('provider',provider,'account',account,'revision',revision,
 'serverUrl',iif(provider='CALDAV',origin,NULL),'needsReconnect',json(iif(handle IS NULL,'true','false')),
 'error',problem,
 'selectedCalendarIds',json((SELECT json_group_array(calendar_id) FROM dav_calendars WHERE account_id=a.id AND selected AND available)),
 'calendars',json((SELECT json_group_array(json_object('id',calendar_id,'name',name,'problem',d.problem,
 'lastSuccess',(SELECT max(confirmed) FROM dav_windows w WHERE w.calendar_id=d.calendar_id)) ORDER BY name)
 FROM dav_calendars d JOIN calendars c ON c.id=d.calendar_id WHERE account_id=a.id AND available)))
 FROM dav_accounts a WHERE active",[])?}),
    )
}
pub fn revision(db: &Connection, provider: &str) -> Result<Option<String>> {
    Ok(db
        .query_row(
            "SELECT revision FROM dav_accounts WHERE provider=? AND active",
            [provider],
            |r| r.get(0),
        )
        .optional()?)
}
pub fn connect(db: &mut Connection, ws: &str, a: Account, calendars: &[Calendar]) -> Result<()> {
    if calendars.is_empty() {
        return Err(Error::Invalid);
    }
    let tx = db.transaction()?;
    if revision(&tx, a.provider)?.as_deref() != a.revision
        || !exists(
            &tx,
            "SELECT EXISTS(SELECT 1 FROM dav_credentials WHERE handle=?)",
            [a.handle],
        )?
    {
        return Err(Error::Conflict);
    }
    tx.execute(
        "UPDATE dav_accounts SET active=0,handle=NULL WHERE provider=?",
        [a.provider],
    )?;
    let id:String=tx.query_row("INSERT INTO dav_accounts(id,provider,account,origin,identity,handle,active,revision) VALUES(?,?,?,?,?,?,1,?)
 ON CONFLICT(provider,identity) DO UPDATE SET account=excluded.account,origin=excluded.origin,handle=excluded.handle,active=1,revision=excluded.revision,problem=NULL,retry=0 RETURNING id",
 params![uuid(),a.provider,a.login,a.origin,a.identity,a.handle,uuid()],|r|r.get(0))?;
    catalog(&tx, ws, &id, calendars, true)?;
    tx.commit()?;
    Ok(())
}
fn catalog(
    tx: &Transaction,
    ws: &str,
    id: &str,
    calendars: &[Calendar],
    reset: bool,
) -> Result<()> {
    let new = !exists(
        tx,
        "SELECT EXISTS(SELECT 1 FROM dav_calendars WHERE account_id=?)",
        [id],
    )?;
    // The current Yandex and generic profiles both report no primary marker.
    let primary = calendars.iter().any(|c| c.primary);
    let mut remaining = 100;
    if reset {
        tx.execute("UPDATE dav_calendars SET available=0,retry=0,problem=NULL,failures=0 WHERE account_id=?",[id])?;
        tx.execute("DELETE FROM dav_windows WHERE calendar_id IN (SELECT calendar_id FROM dav_calendars WHERE account_id=?)",[id])?;
    }
    for c in calendars {
        let existing: Option<String> = tx
            .query_row(
                "SELECT calendar_id FROM dav_calendars WHERE account_id=? AND collection=?",
                params![id, c.key],
                |r| r.get(0),
            )
            .optional()?;
        if let Some(cal) = existing {
            tx.execute(
                "UPDATE calendars SET name=? WHERE id=? AND name<>?",
                params![c.name, cal, c.name],
            )?;
            tx.execute(
                "UPDATE dav_calendars SET available=1,capabilities=? WHERE calendar_id=?",
                params![c.capabilities.to_string(), cal],
            )?;
        } else {
            let selected = new && (!primary || c.primary) && remaining > 0;
            if selected {
                remaining -= 1
            }
            let cal = uuid();
            tx.execute(
                "INSERT INTO calendars(id,workspace_id,name,color) VALUES(?,?,?,'blue')",
                params![cal, ws, c.name],
            )?;
            tx.execute("INSERT INTO dav_calendars(calendar_id,account_id,collection,capabilities,selected) VALUES(?,?,?,?,?)",params![cal,id,c.key,c.capabilities.to_string(),selected])?;
        }
    }
    if exists(
        tx,
        "SELECT count(*)>100 FROM dav_calendars WHERE account_id=? AND selected AND available",
        [id],
    )? {
        return Err(Error::Invalid);
    }
    Ok(())
}
pub fn change(
    db: &mut Connection,
    provider: &str,
    rev: &str,
    selection: Option<(&str, bool)>,
) -> Result<()> {
    let tx = db.transaction()?;
    let id: String = tx
        .query_row(
            "SELECT id FROM dav_accounts WHERE provider=? AND active AND revision=?",
            params![provider, rev],
            |r| r.get(0),
        )
        .optional()?
        .ok_or(Error::Conflict)?;
    if let Some((cal, selected)) = selection {
        super::changed(tx.execute("UPDATE dav_calendars SET selected=?,retry=0,failures=0,problem=NULL WHERE account_id=? AND calendar_id=? AND available",params![selected,id,cal])?)?;
        if exists(
            &tx,
            "SELECT count(*)>100 FROM dav_calendars WHERE account_id=? AND selected AND available",
            [&id],
        )? {
            return Err(Error::Invalid);
        }
        tx.execute("DELETE FROM dav_windows WHERE calendar_id=?", [cal])?;
        tx.execute(
            "UPDATE dav_accounts SET revision=? WHERE id=?",
            params![uuid(), id],
        )?;
    } else {
        tx.execute(
            "UPDATE dav_accounts SET handle=NULL,active=0,revision=? WHERE id=?",
            params![uuid(), id],
        )?;
    }
    tx.commit()?;
    Ok(())
}

pub fn range(db: &Connection, ws: &str, from: &str, to: &str) -> Result<bool> {
    ics::validate_window(db, from, to, "UTC")?;
    // Canonical month requests coalesce Journal, week and month reads. One
    // additional UTC day on each side covers the device's civil boundaries.
    db.execute("WITH RECURSIVE months(m) AS (SELECT date(?2,'start of month') UNION ALL
 SELECT date(m,'+1 month') FROM months WHERE date(m,'+1 month')<?3)
 INSERT INTO dav_windows(calendar_id,first,until_day,requested)
 SELECT v.calendar_id,date(m,'-1 day'),date(m,'+1 month','+1 day'),unixepoch()
 FROM visible_dav v JOIN calendar_spaces s USING(calendar_id) CROSS JOIN months
 WHERE s.workspace_id=?1 AND v.handle IS NOT NULL AND (?2<=date('now','-30 days') OR ?3>=date('now','+90 days'))
 AND (date(m,'-1 day')<date('now','-30 days') OR date(m,'+1 month','+1 day')>date('now','+90 days'))
 AND (SELECT count(*) FROM dav_windows w WHERE w.calendar_id=v.calendar_id AND requested IS NOT NULL)<12
 ON CONFLICT(calendar_id,first,until_day) DO UPDATE SET requested=coalesce(requested,unixepoch())
 WHERE requested IS NULL AND (confirmed IS NULL OR confirmed<=unixepoch()-300)",params![ws,from,to])?;
    exists(db,"WITH RECURSIVE days(d) AS (SELECT date(?2,'-1 day') UNION ALL SELECT date(d,'+1 day') FROM days WHERE d<?3)
 SELECT NOT EXISTS(SELECT 1 FROM visible_dav v JOIN calendar_spaces s USING(calendar_id) CROSS JOIN days WHERE workspace_id=?1 AND
 (v.handle IS NULL OR NOT EXISTS(SELECT 1 FROM dav_windows w WHERE w.calendar_id=v.calendar_id AND w.confirmed>unixepoch()-300 AND w.first<=d AND w.until_day>d)))",params![ws,from,to])
}
pub struct Poll {
    pub cal: String,
    pub handle: String,
    pub revision: String,
    pub generation: i64,
    pub identity: String,
    pub collection: String,
    pub from: String,
    pub to: String,
    pub failures: u32,
    pub account: String,
}
pub fn due(db: &Connection, provider: &str) -> Result<Option<Poll>> {
    db.execute("INSERT OR IGNORE INTO dav_windows(calendar_id,first,until_day)
 SELECT calendar_id,date('now',lo),date('now',hi) FROM visible_dav CROSS JOIN
 (SELECT '-30 days' lo,'+30 days' hi UNION ALL SELECT '+30 days','+90 days') WHERE provider=? AND handle IS NOT NULL",[provider])?;
    Ok(db.query_row("SELECT calendar_id,handle,revision,generation,identity,collection,first,until_day,failures,account_id
 FROM visible_dav JOIN dav_windows USING(calendar_id)
 WHERE provider=? AND handle IS NOT NULL AND window_retry<=unixepoch() AND blocked<=unixepoch() AND retry<=unixepoch()
 AND (requested IS NOT NULL OR (first IN (date('now','-30 days'),date('now','+30 days')) AND julianday(until_day)-julianday(first)=60))
 AND coalesce(confirmed,0)<=unixepoch()-300
 ORDER BY last_attempt,coalesce(confirmed,requested,0),first LIMIT 1",[provider],|r|Ok(Poll{cal:r.get(0)?,handle:r.get(1)?,revision:r.get(2)?,generation:r.get(3)?,identity:r.get(4)?,collection:r.get(5)?,from:r.get(6)?,to:r.get(7)?,failures:r.get(8)?,account:r.get(9)?})).optional()?)
}
pub fn current(db: &Connection, p: &Poll) -> Result<bool> {
    exists(db,"SELECT EXISTS(SELECT 1 FROM visible_dav WHERE calendar_id=? AND handle=? AND revision=? AND generation=? AND collection=? AND identity=?)",params![p.cal,p.handle,p.revision,p.generation,p.collection,p.identity])
}
pub fn failure(db: &mut Connection, p: &Poll, problem: &str, retry: i64) -> Result<()> {
    let tx = db.transaction()?;
    if !current(&tx, p)? {
        return Ok(());
    }
    let delay = subscriptions::delay(p.failures, retry);
    tx.execute("UPDATE dav_windows SET window_retry=unixepoch()+? WHERE calendar_id=? AND first=? AND until_day=?",params![delay,p.cal,p.from,p.to])?;
    tx.execute("UPDATE dav_calendars SET problem=?,failures=min(failures+1,6),last_attempt=unixepoch() WHERE calendar_id=?",params![problem,p.cal])?;
    if matches!(problem, "revoked" | "credentials") {
        tx.execute(
            "UPDATE dav_accounts SET problem=?,handle=NULL,revision=? WHERE id=?",
            params![problem, uuid(), p.account],
        )?;
    } else if matches!(
        problem,
        "retry" | "network" | "timeout" | "vault" | "identity"
    ) {
        tx.execute(
            "UPDATE dav_accounts SET problem=?,retry=unixepoch()+? WHERE id=?",
            params![problem, delay, p.account],
        )?;
    }
    tx.commit()?;
    Ok(())
}
pub struct Item {
    pub uid: String,
    pub hash: String,
    pub href: String,
    pub etag: Option<String>,
    pub rows: Vec<Value>,
}
pub fn publish(
    db: &mut Connection,
    p: &Poll,
    items: Vec<Item>,
    calendars: &[Calendar],
) -> Result<()> {
    let tx = db.transaction()?;
    if !current(&tx, p)? {
        return Err(Error::Conflict);
    }
    let ws: String = tx.query_row(
        "SELECT workspace_id FROM calendars WHERE id=?",
        [&p.cal],
        |r| r.get(0),
    )?;
    catalog(&tx, &ws, &p.account, calendars, false)?;
    // The padded REPORT is never the deletion scope. Keep every FK and retire
    // only old occurrences intersecting the requested half-open interval.
    tx.execute(
        "UPDATE ics_instances SET source_time=json_set(source_time,'$.retired',1)
 WHERE event_id IN (SELECT id FROM events WHERE calendar_id=?1 AND julianday(start)<julianday(?3)
 AND (julianday(end)>julianday(?2) OR (start=end AND julianday(start)>=julianday(?2))))",
        params![p.cal, p.from, p.to],
    )?;
    tx.execute(
        "INSERT OR IGNORE INTO ics_files VALUES(?,?,'[]')",
        params![p.cal, p.cal],
    )?;
    for item in items {
        let def = json!({"version":1,"uid":item.uid,"timeZone":"UTC"});
        let key:String=tx.query_row("INSERT INTO ics_items(id,calendar_id,file_id,uid,fingerprint,recurring,definition)
 VALUES(?1,?2,?2,?3,?4,0,?5) ON CONFLICT(calendar_id,uid) DO UPDATE SET fingerprint=excluded.fingerprint RETURNING id",params![uuid(),p.cal,item.uid,item.hash,def.to_string()],|r|r.get(0))?;
        tx.execute("INSERT INTO dav_resources VALUES(?,?,?) ON CONFLICT(item_id) DO UPDATE SET href_hash=excluded.href_hash,etag=excluded.etag",params![key,item.href,item.etag])?;
        for event in item.rows {
            ics::put_instance(&tx, &key, &p.cal, &def, &event, true)?;
        }
    }
    super::changed(tx.execute("UPDATE dav_windows SET confirmed=unixepoch(),window_retry=0,requested=NULL WHERE calendar_id=? AND first=? AND until_day=?",params![p.cal,p.from,p.to])?)?;
    tx.execute("UPDATE dav_calendars SET generation=generation+1,problem=NULL,retry=0,failures=0,last_attempt=unixepoch() WHERE calendar_id=?",[&p.cal])?;
    tx.execute(
        "UPDATE dav_accounts SET problem=NULL,retry=0 WHERE id=?",
        [&p.account],
    )?;
    tx.execute("DELETE FROM dav_windows WHERE calendar_id=? AND requested IS NULL AND confirmed IS NULL AND first NOT IN (date('now','-30 days'),date('now','+30 days'))",[&p.cal])?;
    tx.commit()?;
    Ok(())
}
pub fn epoch(db: &Connection) -> Result<String> {
    Ok(db.query_row("SELECT value FROM calendar_epoch", [], |r| r.get(0))?)
}
