//! Account revisions fence selection, restore and secret rotation. A window
//! confirms absence only for overlapping occurrences in its exact UTC interval.
use super::{array, exists, ics, subscriptions};
use crate::model::{Error, Result};
use rusqlite::{params, Connection, OptionalExtension, Transaction};
use serde_json::{json, Value};
use uuid::Uuid;
pub const INTERRUPT: &str =
    "UPDATE dav_writes SET phase='failed',problem='interrupted' WHERE phase='prepared';
 UPDATE dav_writes SET phase='unknown',due=max(due,unixepoch()+30) WHERE phase='sent';";
pub mod writes;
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
    pub complete: bool,
    pub provider: &'a str,
    pub login: &'a str,
    pub origin: &'a str,
    pub identity: &'a str,
    pub handle: &'a str,
    pub revision: Option<&'a str>,
}
fn chat_token(db: &Connection, revision: &str) -> Result<String> {
    let state:String=db.query_row("SELECT json_array(a.revision,p.revision,
        (SELECT json_group_array(json_array(calendar_id,available,access_epoch) ORDER BY calendar_id)
        FROM dav_calendars WHERE account_id=a.id AND selected))
        FROM dav_accounts a LEFT JOIN dav_chat_policy p ON p.account_id=a.id WHERE a.active AND a.revision=?",
        [revision],|r|r.get(0))?;
    Ok(crate::ai::jobs::digest(state))
}
pub fn settings(db: &Connection) -> Result<Value> {
    let mut rows = array(
        db,
        "SELECT json_object(
       'provider',provider,'account',account,'revision',revision,
       'serverUrl',iif(provider='CALDAV',origin,NULL),
       'needsReconnect',json(iif(handle IS NULL,'true','false')),
       'error',problem,
       'chatCalendarIds',json(coalesce((SELECT calendars FROM dav_chat_policy WHERE account_id=a.id),'[]')),
       'selectedCalendarIds',json((SELECT json_group_array(calendar_id)
          FROM dav_calendars WHERE account_id=a.id AND selected)),
       'calendars',json((SELECT json_group_array(json_object(
          'id',calendar_id,'name',name,'problem',issue,
          'writePhase',(SELECT w.phase FROM dav_writes w WHERE w.calendar_id=d.calendar_id ORDER BY w.rowid DESC LIMIT 1),'lastSuccess',last_success,
          'rights',json(iif(available AND a.handle IS NOT NULL,json_remove(capabilities,'$.timezone'),NULL)),
          'available',json(iif(available,'true','false')),
          'fresh',json(iif(fresh,'true','false'))) ORDER BY available DESC,name,calendar_id)
        FROM (
          SELECT d.calendar_id,c.name,d.available,d.last_success,d.problem issue,d.fresh,d.capabilities
          FROM dav_status d JOIN calendars c ON c.id=d.calendar_id WHERE d.account_id=a.id
          UNION ALL SELECT id,name,1,NULL,NULL,0,capabilities FROM dav_candidates WHERE account_id=a.id
        ) d))
     ) FROM dav_accounts a WHERE active",
        [],
    )?;
    for row in &mut rows {
        row["chatRevision"] = json!(chat_token(
            db,
            row["revision"].as_str().ok_or(Error::Invalid)?
        )?);
    }
    Ok(json!({"integrations":rows}))
}
pub fn chat_access(
    db: &mut Connection,
    provider: &str,
    revision: &str,
    expected: &str,
    mut calendars: Vec<String>,
) -> Result<()> {
    if calendars.len() > 100 {
        return Err(Error::Invalid);
    }
    calendars.sort();
    let tx = db.transaction()?;
    if chat_token(&tx, revision)? != expected {
        return Err(Error::Conflict);
    }
    // Compare the entire set seen in the UI. A newly recovered collection
    // must not enter an outstanding opt-in request.
    let (id,prior,selected):(String,String,String)=tx.query_row(
        "SELECT a.id,coalesce(p.calendars,'[]'),(SELECT json_group_array(calendar_id ORDER BY calendar_id)
          FROM visible_dav WHERE account_id=a.id AND handle IS NOT NULL AND connection_problem IS NOT 'identity')
         FROM dav_accounts a LEFT JOIN dav_chat_policy p ON p.account_id=a.id
         WHERE a.provider=? AND a.active AND a.revision=?",
         params![provider,revision],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?))
    ).optional()?.ok_or(Error::Conflict)?;
    let next = json!(calendars).to_string();
    if !calendars.is_empty() && selected != next {
        return Err(Error::Conflict);
    }
    if prior != next {
        tx.execute("INSERT OR REPLACE INTO dav_chat_policy SELECT id,identity,handle,?,? FROM dav_accounts WHERE id=?",params![uuid(),next,id])?;
    }
    tx.commit()?;
    Ok(())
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
    if calendars.is_empty()
        && !exists(
            db,
            "SELECT EXISTS(SELECT 1 FROM dav_accounts
      WHERE active AND provider=? AND identity=? AND revision=?)",
            params![a.provider, a.identity, a.revision],
        )?
    {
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
    tx.execute(
        "UPDATE dav_accounts SET access_epoch=(SELECT epoch FROM dav_denials
          WHERE provider=? AND identity=? AND collection='') WHERE id=?",
        params![a.provider, a.identity, id],
    )?;
    tx.execute("DELETE FROM dav_windows WHERE calendar_id IN (SELECT calendar_id FROM dav_calendars WHERE account_id=?)",[&id])?;
    tx.execute(
        "UPDATE dav_calendars SET retry=0,problem=NULL,failures=0 WHERE account_id=?",
        [&id],
    )?;
    catalog(&tx, &id, calendars, Some(ws), a.complete, None)?;
    tx.commit()?;
    Ok(())
}
// A discovery has its own generation. It may close access to calendars
// outside the next REPORT and is schedulable even with an empty selection.
pub struct CatalogJob {
    pub id: String,
    pub handle: String,
    pub revision: String,
    pub identity: String,
    pub generation: i64,
    pub failures: u32,
    pub due: bool,
    pub retrying: bool,
}
pub fn account(db: &Connection, provider: &str) -> Result<Option<CatalogJob>> {
    Ok(db.query_row("SELECT id,handle,revision,identity,catalog_generation,catalog_failures,catalog_due<=unixepoch(),retry>0 AND problem NOT IN ('identity','unauthorized','vault','credentials')
        FROM dav_accounts WHERE provider=? AND active AND handle IS NOT NULL AND retry<=unixepoch()",
        [provider],|r|Ok(CatalogJob{id:r.get(0)?,handle:r.get(1)?,revision:r.get(2)?,identity:r.get(3)?,
            generation:r.get(4)?,failures:r.get(5)?,due:r.get(6)?,retrying:r.get(7)?})).optional()?)
}
pub fn catalog_current(db: &Connection, job: &CatalogJob) -> Result<bool> {
    exists(
        db,
        "SELECT EXISTS(SELECT 1 FROM dav_accounts WHERE id=? AND active AND handle=? AND revision=?
        AND identity=? AND catalog_generation=?)",
        params![
            job.id,
            job.handle,
            job.revision,
            job.identity,
            job.generation
        ],
    )
}
pub fn withdraw(tx: &Transaction, job: &CatalogJob, key: &str) -> Result<()> {
    if !catalog_current(tx, job)? {
        return Err(Error::Conflict);
    }

    tx.execute("UPDATE dav_calendars SET available=0,access_epoch=lower(hex(randomblob(16))),generation=generation+1,problem='denied'
            WHERE account_id=? AND collection=? AND available",params![job.id,key])?;
    tx.execute(
        "DELETE FROM dav_candidates WHERE account_id=? AND collection=?",
        params![job.id, key],
    )?;

    Ok(())
}
pub fn refresh(
    db: &mut Connection,
    job: &CatalogJob,
    calendars: &[Calendar],
    complete: bool,
    denied: Option<&str>,
    scoped: bool,
) -> Result<()> {
    let tx = db.transaction()?;
    if !catalog_current(&tx, job)? {
        return Err(Error::Conflict);
    }
    if let Some(key) = denied {
        withdraw(&tx, job, key)?;
    }
    catalog(
        &tx,
        &job.id,
        calendars,
        None,
        complete,
        scoped.then_some(job.failures),
    )?;
    tx.commit()?;
    Ok(())
}
pub fn catalog_failure(
    db: &mut Connection,
    job: &CatalogJob,
    problem: &str,
    retry: i64,
) -> Result<()> {
    let tx = db.transaction()?;
    if !catalog_current(&tx, job)? {
        return Ok(());
    }
    account_failure(
        &tx,
        &job.id,
        problem,
        subscriptions::delay(job.failures, retry),
    )?;
    tx.commit()?;
    Ok(())
}
fn account_failure(tx: &Transaction, id: &str, problem: &str, delay: i64) -> Result<()> {
    if matches!(problem, "revoked" | "credentials") {
        tx.execute(
            "UPDATE dav_accounts SET problem=?1,handle=NULL,revision=?2,
             access_epoch=iif(?1='revoked',lower(hex(randomblob(16))),access_epoch) WHERE id=?3",
            params![problem, uuid(), id],
        )?;
    } else {
        tx.execute("UPDATE dav_accounts SET problem=iif(problem='identity','identity',?),retry=unixepoch()+?,catalog_failures=min(catalog_failures+1,6)
            WHERE id=?",params![problem,delay,id])?;
    }
    Ok(())
}
fn catalog(
    tx: &Transaction,
    id: &str,
    calendars: &[Calendar],
    initial_ws: Option<&str>,
    complete: bool,
    scoped_failure: Option<u32>,
) -> Result<()> {
    let initial = initial_ws.is_some()
        && !exists(
            tx,
            "SELECT EXISTS(SELECT 1 FROM dav_calendars WHERE account_id=?1
        UNION ALL SELECT 1 FROM dav_candidates WHERE account_id=?1)",
            [id],
        )?;
    let primary = calendars.iter().any(|c| c.primary);
    let mut remaining = 100;
    let keys = json!(calendars.iter().map(|c| &c.key).collect::<Vec<_>>()).to_string();
    let incomplete = !complete && exists(tx,"SELECT EXISTS(
        SELECT 1 FROM dav_calendars WHERE account_id=?1 AND available AND collection NOT IN (SELECT value FROM json_each(?2))
        UNION ALL SELECT 1 FROM dav_candidates WHERE account_id=?1 AND collection NOT IN (SELECT value FROM json_each(?2)))",params![id,keys])?;
    if incomplete && scoped_failure.is_none() {
        return Err(Error::Invalid);
    }
    if !incomplete {
        tx.execute(
        "UPDATE dav_calendars SET available=0,access_epoch=lower(hex(randomblob(16))),generation=generation+1,problem='missing'
        WHERE account_id=? AND available AND collection NOT IN (SELECT value FROM json_each(?))",
        params![id, keys],
    )?;
        tx.execute("DELETE FROM dav_candidates WHERE account_id=? AND collection NOT IN (SELECT value FROM json_each(?))",params![id,keys])?;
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
            let mut capabilities = c.capabilities.clone();
            if initial_ws.is_none() {
                let (available, old): (bool, String) = tx.query_row(
                    "SELECT available,capabilities FROM dav_calendars WHERE calendar_id=?",
                    [&cal],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )?;
                let previous: Value = serde_json::from_str(&old).map_err(|_| Error::Invalid)?;
                for right in ["create", "update", "delete"] {
                    if !available || previous[right] == false {
                        capabilities[right] = json!(false);
                    }
                }
            }
            tx.execute(
                "UPDATE calendars SET name=? WHERE id=? AND name<>?",
                params![c.name, cal, c.name],
            )?;
            tx.execute("UPDATE dav_calendars SET available=1,capabilities=?,problem=iif(available,problem,NULL),
                failures=iif(available,failures,0),retry=iif(available,retry,0) WHERE calendar_id=?",
                params![capabilities.to_string(),cal])?;
        } else if initial && (!primary || c.primary) && remaining > 0 {
            remaining -= 1;
            let cal = uuid();
            tx.execute(
                "INSERT INTO calendars(id,workspace_id,name,color) VALUES(?,?,?,'blue')",
                params![cal, initial_ws, c.name],
            )?;
            tx.execute(
                "INSERT INTO dav_calendars(calendar_id,account_id,collection,capabilities,selected)
                VALUES(?,?,?,?,1)",
                params![cal, id, c.key, c.capabilities.to_string()],
            )?;
        } else {
            tx.execute("INSERT INTO dav_candidates VALUES(?,?,?,?,?)
                ON CONFLICT(account_id,collection) DO UPDATE SET name=excluded.name,capabilities=excluded.capabilities",
                params![uuid(),id,c.key,c.name,c.capabilities.to_string()])?;
        }
    }
    if incomplete {
        tx.execute("UPDATE dav_accounts SET catalog_generation=catalog_generation+1,problem='format',
            catalog_due=unixepoch()+?,catalog_failures=min(catalog_failures+1,6),retry=0 WHERE id=?",
            params![subscriptions::delay(scoped_failure.unwrap_or_default(),0),id])?;
        return Ok(());
    }
    tx.execute("UPDATE dav_accounts SET catalog_due=unixepoch()+300,catalog_generation=catalog_generation+1,
        catalog_failures=0,problem=NULL,retry=0 WHERE id=?",[id])?;
    Ok(())
}
pub fn change(
    db: &mut Connection,
    provider: &str,
    rev: &str,
    selection: Option<(&str, bool, &str)>,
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
    if let Some((cal, selected, ws)) = selection {
        if selected
            && tx.execute(
                "INSERT INTO calendars(id,workspace_id,name,color)
            SELECT id,?,name,'blue' FROM dav_candidates WHERE account_id=? AND id=?",
                params![ws, id, cal],
            )? == 1
        {
            tx.execute("INSERT INTO dav_calendars(calendar_id,account_id,collection,capabilities,selected)
              SELECT id,account_id,collection,capabilities,1 FROM dav_candidates WHERE account_id=? AND id=?",params![id,cal])?;
            tx.execute("DELETE FROM dav_candidates WHERE id=?", [cal])?;
        }
        super::changed(tx.execute("UPDATE dav_calendars SET selected=?,retry=0,failures=0,problem=NULL WHERE account_id=? AND calendar_id=? AND (available OR NOT ?1)",params![selected,id,cal])?)?;
        if exists(
            &tx,
            "SELECT count(*)>100 FROM dav_calendars WHERE account_id=? AND selected",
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
 (v.handle IS NULL OR v.connection_problem IS NOT NULL OR NOT EXISTS(SELECT 1 FROM dav_windows w WHERE w.calendar_id=v.calendar_id AND w.confirmed>unixepoch()-300 AND w.first<=d AND w.until_day>d)))",params![ws,from,to])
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
    pub catalog_generation: i64,
}
#[cfg(test)]
pub fn due(db: &Connection, provider: &str) -> Result<Option<Poll>> {
    routed(db, provider, None)
}
pub fn routed(db: &Connection, provider: &str, routes: Option<&str>) -> Result<Option<Poll>> {
    db.execute("INSERT OR IGNORE INTO dav_windows(calendar_id,first,until_day)
 SELECT calendar_id,date('now',lo),date('now',hi) FROM visible_dav CROSS JOIN
 (SELECT '-30 days' lo,'+30 days' hi UNION ALL SELECT '+30 days','+90 days') WHERE provider=? AND handle IS NOT NULL",[provider])?;
    Ok(db.query_row("SELECT calendar_id,handle,revision,generation,identity,collection,first,until_day,failures,account_id,catalog_generation
 FROM visible_dav JOIN dav_windows USING(calendar_id)
 WHERE NOT EXISTS(SELECT 1 FROM dav_writes op WHERE op.calendar_id=visible_dav.calendar_id AND phase IN ('prepared','sent','unknown'))
 AND provider=? AND handle IS NOT NULL AND window_retry<=unixepoch() AND blocked<=unixepoch() AND retry<=unixepoch()
 AND (requested IS NOT NULL OR (first IN (date('now','-30 days'),date('now','+30 days')) AND julianday(until_day)-julianday(first)=60))
 AND coalesce(confirmed,0)<=unixepoch()-300
 AND (?2 IS NULL OR collection IN (SELECT value FROM json_each(?2))) ORDER BY last_attempt,coalesce(confirmed,requested,0),first LIMIT 1",params![provider,routes],|r|Ok(Poll{cal:r.get(0)?,handle:r.get(1)?,revision:r.get(2)?,generation:r.get(3)?,identity:r.get(4)?,collection:r.get(5)?,from:r.get(6)?,to:r.get(7)?,failures:r.get(8)?,account:r.get(9)?,catalog_generation:r.get(10)?})).optional()?)
}
pub fn current(db: &Connection, p: &Poll) -> Result<bool> {
    exists(db,"SELECT EXISTS(SELECT 1 FROM visible_dav WHERE calendar_id=? AND handle=? AND revision=? AND generation=? AND collection=? AND identity=? AND catalog_generation=?)",params![p.cal,p.handle,p.revision,p.generation,p.collection,p.identity,p.catalog_generation])
}
pub fn failure(db: &mut Connection, p: &Poll, problem: &str, retry: i64) -> Result<()> {
    let tx = db.transaction()?;
    if !current(&tx, p)? {
        return Ok(());
    }
    let delay = subscriptions::delay(p.failures, retry);
    if problem == "denied" {
        tx.execute("UPDATE dav_calendars SET available=0,access_epoch=lower(hex(randomblob(16))),generation=generation+1,problem='denied' WHERE calendar_id=?",[&p.cal])?;
    } else {
        tx.execute("UPDATE dav_windows SET problem=?,window_retry=unixepoch()+? WHERE calendar_id=? AND first=? AND until_day=?",
           params![problem,delay,p.cal,p.from,p.to])?;
        tx.execute("UPDATE dav_calendars SET problem=?,failures=min(failures+1,6),last_attempt=unixepoch() WHERE calendar_id=?",params![problem,p.cal])?;
        if matches!(
            problem,
            "revoked" | "credentials" | "vault" | "retry" | "identity"
        ) {
            account_failure(&tx, &p.account, problem, delay)?;
        }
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
pub fn publish(db: &mut Connection, p: &Poll, items: Vec<Item>) -> Result<()> {
    let tx = db.transaction()?;
    if !current(&tx, p)? {
        return Err(Error::Conflict);
    }
    // The padded REPORT is never the deletion scope. Keep every FK and retire
    // only old occurrences intersecting the requested half-open interval.
    tx.execute(
        "UPDATE ics_instances SET source_time=json_set(source_time,'$.retired',1)
 WHERE event_id IN (SELECT id FROM events WHERE calendar_id=?1 AND julianday(start)<julianday(?3)
 AND (julianday(end)>julianday(?2) OR (start=end AND julianday(start)>=julianday(?2))))",
        params![p.cal, p.from, p.to],
    )?;
    put_items(&tx, &p.cal, items)?;
    super::changed(tx.execute("UPDATE dav_windows SET confirmed=unixepoch(),problem=NULL,window_retry=0,requested=NULL WHERE calendar_id=? AND first=? AND until_day=?",params![p.cal,p.from,p.to])?)?;
    tx.execute("UPDATE dav_calendars SET generation=generation+1,last_success=unixepoch(),retry=0,
        problem=(SELECT problem FROM dav_windows WHERE calendar_id=?1 AND problem IS NOT NULL
           AND (requested IS NOT NULL OR first IN (date('now','-30 days'),date('now','+30 days')))
           ORDER BY window_retry DESC LIMIT 1),failures=0,last_attempt=unixepoch() WHERE calendar_id=?1",[&p.cal])?;
    tx.execute(
        "UPDATE dav_accounts SET problem=NULL,retry=0 WHERE id=? AND catalog_due>unixepoch() AND problem IS NOT 'identity' AND catalog_failures=0",
        [&p.account],
    )?;
    tx.execute("DELETE FROM dav_windows WHERE calendar_id=? AND requested IS NULL AND confirmed IS NULL AND first NOT IN (date('now','-30 days'),date('now','+30 days'))",[&p.cal])?;
    tx.commit()?;
    Ok(())
}
pub fn epoch(db: &Connection) -> Result<String> {
    Ok(db.query_row("SELECT value FROM calendar_epoch", [], |r| r.get(0))?)
}

fn put_items(tx: &Transaction, cal: &str, items: Vec<Item>) -> Result<()> {
    tx.execute(
        "INSERT OR IGNORE INTO ics_files VALUES(?,?,'[]')",
        params![cal, cal],
    )?;
    for item in items {
        let def = json!({"version":1,"uid":item.uid,"timeZone":"UTC"});
        let key:String=tx.query_row("INSERT INTO ics_items(id,calendar_id,file_id,uid,fingerprint,recurring,definition)
 VALUES(?1,?2,?2,?3,?4,0,?5) ON CONFLICT(calendar_id,uid) DO UPDATE SET fingerprint=excluded.fingerprint RETURNING id",params![uuid(),cal,item.uid,item.hash,def.to_string()],|r|r.get(0))?;
        tx.execute("INSERT INTO dav_resources VALUES(?,?,?) ON CONFLICT(item_id) DO UPDATE SET href_hash=excluded.href_hash,etag=excluded.etag",params![key,item.href,item.etag])?;
        writes::reunite(tx, cal, &item, &key)?;
        for mut event in item.rows {
            if event["sourceTime"]["dav"].is_object() {
                event["sourceTime"]["dav"]["etag"] = json!(item
                    .etag
                    .as_ref()
                    .filter(|tag| crate::subscriptions::strong(tag)));
            }
            ics::put_instance(tx, &key, cal, &def, &event, true)?;
        }
    }
    Ok(())
}
