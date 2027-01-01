//! Calendar write admission and publication. Never hold the transaction across HTTP.
use super::*;
use crate::{ai::jobs::digest, store::valid_id};
use serde::{Deserialize, Serialize};

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Intent {
    pub request_id: String,
    pub calendar: String,
    pub revision: String,
    pub event: Option<String>,
    pub expected_etag: Option<String>,
    pub scope: String,
    pub day: String,
    pub input: Value,
    #[serde(default)]
    pub refresh: bool,
    #[serde(default, skip_serializing)]
    pub retry: bool,
}
pub struct Job {
    pub id: String,
    pub cal: String,
    pub workspace: String,
    pub provider: String,
    pub source: String,
    pub collection: String,
    pub revision: String,
    pub handle: String,
    pub generation: i64,
    pub uid: String,
    pub identity: Option<String>,
    pub href: Option<String>,
    pub tag: Option<String>,
    pub day: String,
    pub proof: String,
    pub rights: Value,
    pub slots: Vec<String>,
    pub retired: Vec<String>,
    pub remap: Vec<(String, String)>,
    pub removing: bool,
    pub restored: bool,
    pub binding: Option<String>,
    pub attempts: i64,
    pub dispatch: Option<String>,
    pub sent_at: Option<i64>,
}
pub enum Admission {
    Run(Box<Job>),
    Prior(Value),
}

pub fn status(db: &Connection, ws: &str, id: &str) -> Result<Value> {
    db.query_row(
        "SELECT phase,problem,problem IS 'retryable' AND due<=unixepoch() AND expires>unixepoch() AND restored=0 AND attempts<3 FROM dav_writes WHERE workspace=? AND request=?",
        [ws, id],
        |r| Ok(json!({"phase":r.get::<_,String>(0)?,"problem":r.get::<_,Option<String>>(1)?,"retryable":r.get::<_,bool>(2)?})),
    )
    .optional()?
    .ok_or(Error::Invalid)
}

// Portable pairing contains civil/instant slot keys only. Reconstruct the
// canonical identity with the verified UID from the local occurrence.
fn slot_pairs(j: &Job) -> Result<String> {
    let key = |s: &str| -> Result<String> {
        let (uid, slot): (String, String) = serde_json::from_str(s).map_err(|_| Error::Invalid)?;
        if uid != j.uid {
            return Err(Error::Conflict);
        }
        Ok(slot)
    };
    let pairs = j
        .remap
        .iter()
        .map(|(old, new)| Ok((key(old)?, key(new)?)))
        .collect::<Result<Vec<_>>>()?;
    Ok(json!(pairs).to_string())
}
fn identities(uid: &str, raw: &str) -> Result<Vec<(String, String)>> {
    let pairs: Vec<(String, String)> = serde_json::from_str(raw).map_err(|_| Error::Invalid)?;
    if pairs.len() > 10000 {
        return Err(Error::TooLarge);
    }
    let key = |slot: String| json!([uid, slot]).to_string();
    Ok(pairs.into_iter().map(|(a, b)| (key(a), key(b))).collect())
}

fn load(db: &Connection, id: &str) -> Result<Job> {
    let (mut job,uid_hash,remap)=db.query_row("SELECT w.calendar_id,w.workspace,w.provider,w.source,w.collection,v.revision,v.handle,v.generation,
        coalesce(i.uid,w.new_uid),x.identity,coalesce(w.href_hash,r.href_hash),r.etag,w.day,w.proof,v.capabilities,w.remap,w.removing,w.restored,w.binding,w.attempts,w.dispatch,w.sent_at,w.uid_hash
        FROM dav_writes w JOIN visible_dav v ON v.calendar_id=w.calendar_id AND w.provider=v.provider
         AND w.source=v.identity AND w.collection=v.collection
        JOIN calendar_spaces s ON s.calendar_id=v.calendar_id AND s.workspace_id=w.workspace
        LEFT JOIN ics_instances x ON x.event_id=w.event
        LEFT JOIN ics_items i ON i.id=x.item_id AND i.calendar_id=w.calendar_id
        LEFT JOIN dav_resources r ON r.item_id=i.id
        WHERE request=? AND v.handle IS NOT NULL AND v.blocked<=unixepoch() AND v.connection_problem IS NOT 'identity'
          AND (w.event IS NULL OR (i.id IS NOT NULL AND (w.href_hash IS NULL OR w.href_hash=r.href_hash)))",
        [id],|r|{
            let rights:String=r.get(14)?;
            let remap:String=r.get(15)?;
            let job=Job{
                id:id.to_owned(),cal:r.get(0)?,workspace:r.get(1)?,provider:r.get(2)?,
                source:r.get(3)?,collection:r.get(4)?,revision:r.get(5)?,handle:r.get(6)?,
                generation:r.get(7)?,uid:r.get(8)?,identity:r.get(9)?,href:r.get(10)?,
                tag:r.get(11)?,day:r.get(12)?,proof:r.get(13)?,
                rights:serde_json::from_str(&rights).map_err(|_|rusqlite::Error::InvalidQuery)?,
                remap:vec![],
                removing:r.get(16)?,restored:r.get(17)?,binding:r.get(18)?,attempts:r.get(19)?,
                dispatch:r.get(20)?,sent_at:r.get(21)?,slots:vec![],retired:vec![]
            };
            Ok((job,r.get::<_,Option<String>>(22)?,remap))
        }).optional()?.ok_or(Error::Conflict)?;
    if !job.restored && job.binding.as_deref() == Some(&binding(&job)) {
        job.remap = identities(&job.uid, &remap)?;
    }
    valid_id(&job.proof)?;
    valid_id(&job.id)?;
    if job.attempts > 0
        && (uid_hash != Some(digest(&job.uid))
            || job.href.is_none()
            || job.binding.is_none()
            || job.dispatch.is_none()
            || job.sent_at.is_none())
    {
        return Err(Error::Conflict);
    }
    let mut stmt=db.prepare("SELECT identity,coalesce(json_extract(source_time,'$.retired'),0) FROM ics_instances x JOIN ics_items i ON x.item_id=i.id WHERE i.calendar_id=? AND i.uid=? LIMIT 10001")?;
    let mut rows = stmt.query(params![job.cal, job.uid])?;
    while let Some(r) = rows.next()? {
        if r.get::<_, bool>(1)? {
            job.retired.push(r.get(0)?)
        } else {
            job.slots.push(r.get(0)?)
        }
    }
    if job.slots.len() + job.retired.len() > 10000 {
        return Err(Error::TooLarge);
    }
    Ok(job)
}

// Serialize the absence check with admission. If the check wins, even a
// delayed original command must see a terminal receipt before doing any work.
// Empty authority fields cannot grant access or participate in recovery.
pub fn receipt(db: &mut Connection, ws: &str, a: &Intent) -> Result<Value> {
    valid_id(ws)?;
    valid_id(&a.request_id)?;
    if a.input.to_string().len() > 100_000 {
        // Admission always rejects this payload before it can create a job.
        return Ok(json!({"phase":"failed","problem":"limit"}));
    }
    let hash = digest(json!([ws, a]).to_string());
    let tx = db.transaction()?;
    tx.execute("INSERT INTO dav_writes(request,payload,workspace,provider,source,collection,calendar_id,new_uid,day,proof,phase,problem)
        VALUES(?,?,?,'','','','','','','','failed','notAccepted') ON CONFLICT(request) DO NOTHING",params![a.request_id,hash,ws])?;
    if !exists(
        &tx,
        "SELECT EXISTS(SELECT 1 FROM dav_writes WHERE request=? AND workspace=? AND payload=?)",
        params![a.request_id, ws, hash],
    )? {
        return Err(Error::Invalid);
    }
    let result = status(&tx, ws, &a.request_id)?;
    tx.commit()?;
    Ok(result)
}

pub fn prepare(db: &mut Connection, ws: &str, a: &Intent) -> Result<Admission> {
    valid_id(ws)?;
    valid_id(&a.calendar)?;
    valid_id(&a.request_id)?;
    if let Some(event) = &a.event {
        valid_id(event)?
    }
    super::super::valid_day(db, &a.day)?;
    if a.input.to_string().len() > 100_000 {
        return Ok(Admission::Prior(
            json!({"phase":"failed","problem":"limit"}),
        ));
    }
    if !matches!(a.scope.as_str(), "instance" | "series")
        || a.event.is_none()
            && (a.refresh
                || a.expected_etag.is_some()
                || a.scope != "instance"
                || a.input["requestId"] != a.request_id)
        || a.event.is_some()
            && !a
                .expected_etag
                .as_deref()
                .is_some_and(crate::subscriptions::strong)
    {
        return Err(Error::Invalid);
    }
    let hash = digest(json!([ws, a]).to_string());
    let tx = db.transaction()?;
    if let Some(previous) = tx
        .query_row(
            "SELECT payload FROM dav_writes WHERE request=?",
            [&a.request_id],
            |r| r.get::<_, String>(0),
        )
        .optional()?
    {
        if previous != hash {
            return Err(Error::Invalid);
        }
        if a.retry
            && tx.execute(
                "UPDATE dav_writes SET phase='sent',lease=unixepoch()+90,problem=NULL
            WHERE request=? AND phase='unknown' AND attempts BETWEEN 1 AND 2 AND restored=0
            AND problem='retryable' AND expires>unixepoch() AND due<=unixepoch()",
                [&a.request_id],
            )? == 1
        {
            let job = load(&tx, &a.request_id)?;
            if job.binding.as_deref() != Some(&binding(&job)) || job.revision != a.revision {
                return Err(Error::Conflict);
            }
            tx.commit()?;
            return Ok(Admission::Run(Box::new(job)));
        }
        return Ok(Admission::Prior(status(&tx, ws, &a.request_id)?));
    }
    if a.retry {
        return Err(Error::Invalid);
    }
    if exists(&tx,"SELECT EXISTS(SELECT 1 FROM dav_writes WHERE calendar_id=? AND phase IN ('prepared','sent','unknown'))",[&a.calendar])?{
        return Ok(Admission::Prior(json!({"problem":"busy"})))
    }
    super::super::changed(tx.execute("INSERT INTO dav_writes(request,payload,provider,source,collection,calendar_id,workspace,event,new_uid,day,phase,proof)
      SELECT ?,?,provider,identity,collection,calendar_id,?,?,?,?, 'prepared',? FROM visible_dav
      WHERE calendar_id=? AND revision=? AND handle IS NOT NULL AND retry<=unixepoch()",
        params![a.request_id,hash,ws,a.event,uuid(),a.day,uuid(),a.calendar,a.revision])?)?;
    tx.execute(
        "UPDATE dav_calendars SET generation=generation+1 WHERE calendar_id=?",
        [&a.calendar],
    )?;
    let job = load(&tx, &a.request_id)?;
    if let Some(key) = &job.identity {
        if !job.slots.contains(key) || !a.refresh && (a.expected_etag!=job.tag ||
            !exists(&tx,"SELECT EXISTS(SELECT 1 FROM ics_instances WHERE event_id=? AND json_extract(source_time,'$.dav.etag')=?)",params![a.event,job.tag])?){
            return Err(Error::Conflict)
        }
    }
    tx.commit()?;
    Ok(Admission::Run(Box::new(job)))
}

pub fn current(db: &Connection, j: &Job) -> Result<bool> {
    exists(db,"SELECT EXISTS(SELECT 1 FROM visible_dav v JOIN calendar_spaces s USING(calendar_id) JOIN dav_writes w USING(calendar_id)
      WHERE v.calendar_id=? AND s.workspace_id=? AND v.handle=? AND v.revision=? AND v.generation=? AND v.identity=? AND v.collection=?
        AND w.request=? AND ((w.phase IN ('prepared','sent') AND lease>unixepoch()) OR w.phase='unknown') AND expires>unixepoch() AND v.blocked<=unixepoch() AND v.connection_problem IS NOT 'identity')",
       params![j.cal,j.workspace,j.handle,j.revision,j.generation,j.source,j.collection,j.id])
}

pub fn binding(j: &Job) -> String {
    digest(
        json!([
            j.uid,
            j.identity,
            j.href,
            j.tag,
            j.revision,
            j.source,
            j.collection,
            j.workspace,
            j.proof,
            j.removing
        ])
        .to_string(),
    )
}
pub fn reserve_locator(db: &Connection, j: &Job) -> Result<()> {
    super::super::changed(db.execute("UPDATE dav_writes SET locator_saved=1 WHERE request=? AND restored=0 AND phase IN ('prepared','sent')",[&j.id])?)
}
pub fn expired_locators(db: &Connection) -> Result<Vec<String>> {
    let mut statement=db.prepare("SELECT proof FROM dav_writes WHERE locator_saved AND (restored OR phase IN ('failed','confirmed','unconfirmed')) LIMIT 32")?;
    let rows = statement.query_map([], |r| r.get(0))?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}
pub fn sent(db: &mut Connection, j: &Job) -> Result<()> {
    let tx = db.transaction()?;
    if !current(&tx, j)? {
        return Err(Error::Conflict);
    }
    super::super::changed(tx.execute("UPDATE dav_writes SET phase='sent',href_hash=?,removing=?,remap=?,attempts=attempts+1,due=unixepoch()+30,binding=?,dispatch=?,sent_at=?,uid_hash=?,lease=unixepoch()+90
        WHERE request=? AND attempts=? AND restored=0 AND ((phase='prepared' AND attempts=0) OR (phase='sent' AND attempts BETWEEN 1 AND 2 AND restored=0 AND binding=? AND dispatch=?))",params![j.href,j.removing,slot_pairs(j)?,binding(j),j.dispatch,j.sent_at,digest(&j.uid),j.id,j.attempts,binding(j),j.dispatch])?)?;
    tx.commit().map_err(Into::into)
}

pub fn failure(
    db: &mut Connection,
    j: &Job,
    problem: &str,
    retry: i64,
    rejected: bool,
) -> Result<()> {
    let tx = db.transaction()?;
    let db = &tx;
    db.execute("UPDATE dav_writes SET phase=iif(attempts=0 OR (?1 AND phase='sent'),'failed','unknown'),
      problem=?2,due=unixepoch()+max(30,?3,min(3600,30 << min(checks,7))) WHERE request=?4 AND phase IN ('prepared','sent','unknown')
      AND EXISTS(SELECT 1 FROM visible_dav WHERE calendar_id=?5 AND revision=?6 AND generation=?7)",
      params![rejected,problem,retry,j.id,j.cal,j.revision,j.generation])?;
    // A changed grant fences publication, including definitive failure claims.
    db.execute("UPDATE dav_writes SET phase=iif(attempts=0,'failed','unknown'),problem=iif(?1='access','access','stale'),due=unixepoch()+30 WHERE request=?2 AND phase IN ('prepared','sent')",params![problem,j.id])?;
    if matches!(problem, "revoked" | "denied" | "credentials" | "identity") {
        let account:Option<String>=db.query_row("SELECT account_id FROM visible_dav
          WHERE calendar_id=? AND revision=? AND handle=? AND identity=? AND generation=? AND collection=?",
          params![j.cal,j.revision,j.handle,j.source,j.generation,j.collection],|r|r.get(0)).optional()?;
        if let Some(id) = account {
            if problem == "denied" {
                db.execute("UPDATE dav_calendars SET available=0,access_epoch=lower(hex(randomblob(16))),generation=generation+1,problem='denied' WHERE calendar_id=?",[&j.cal])?;
            } else {
                account_failure(db, &id, problem, subscriptions::delay(0, retry))?;
            }
        }
    }
    if retry > 0 {
        db.execute("UPDATE dav_calendars SET retry=max(retry,unixepoch()+?) WHERE calendar_id=? AND account_id IN(SELECT id FROM dav_accounts WHERE revision=?)",params![retry,j.cal,j.revision])?;
    }
    tx.commit()?;
    Ok(())
}

pub fn recovery(db: &mut Connection, provider: &str) -> Result<Option<Job>> {
    // A no-op UPDATE still competes for SQLite's writer lock. Both lanes
    // must stay read-only while idle, including a library with no accounts.
    let tx = db.transaction()?;
    let interrupted = exists(
        &tx,
        "SELECT EXISTS(SELECT 1 FROM dav_writes
        WHERE provider=? AND phase IN ('prepared','sent') AND lease<=unixepoch())",
        [provider],
    )?;
    if interrupted {
        tx.execute(
            "UPDATE dav_writes SET phase=iif(attempts=0,'failed','unknown'),
            problem='interrupted',due=unixepoch()+30
            WHERE provider=? AND phase IN ('prepared','sent') AND lease<=unixepoch()",
            [provider],
        )?;
    }
    let expired = exists(
        &tx,
        "SELECT EXISTS(SELECT 1 FROM dav_writes
         WHERE provider=? AND phase='unknown' AND (expires<=unixepoch() OR checks>=32))",
        [provider],
    )?;
    if expired {
        tx.execute(
            "UPDATE dav_writes SET phase='unconfirmed',problem='unconfirmed'
            WHERE provider=? AND phase='unknown' AND (expires<=unixepoch() OR checks>=32)",
            [provider],
        )?;
    }
    let id:Option<String>=tx.query_row("SELECT w.request FROM dav_writes w JOIN visible_dav v USING(calendar_id)
        WHERE w.phase='unknown' AND w.attempts>0 AND w.href_hash IS NOT NULL AND w.provider=?
        AND w.provider=v.provider AND w.source=v.identity AND w.collection=v.collection AND v.handle IS NOT NULL
        AND due<=unixepoch() AND (w.problem IS NOT 'retryable' OR due<unixepoch()-300) ORDER BY due LIMIT 1",
        [provider],|r|r.get(0)).optional()?;
    if let Some(id) = &id {
        tx.execute(
            "UPDATE dav_writes SET due=unixepoch()+90,checks=checks+1 WHERE request=?",
            [id],
        )?;
    }
    tx.commit()?;
    Ok(id.and_then(|id| load(db, &id).ok()))
}

// A restored or reauthorized receipt settles by GET only. The next
// authoritative REPORT can reunite the observed slots with their materials.
pub(super) fn reunite(tx: &Transaction, cal: &str, item: &Item, item_id: &str) -> Result<()> {
    let Some(proof) = item.rows.first().and_then(|row| row["davProof"].as_str()) else {
        return Ok(());
    };
    let raw:Option<String>=tx.query_row("SELECT w.remap FROM dav_writes w JOIN visible_dav v USING(calendar_id)
      WHERE calendar_id=? AND w.provider=v.provider AND w.source=v.identity AND w.collection=v.collection
        AND w.href_hash=? AND w.uid_hash=? AND w.proof=? AND w.attempts>0 AND w.remap<>'[]'
        AND w.phase IN ('confirmed','unconfirmed')",
        params![cal,item.href,digest(&item.uid),proof],|r|r.get(0)).optional()?;
    let Some(raw) = raw else { return Ok(()) };
    let seen: std::collections::HashSet<_> = item
        .rows
        .iter()
        .filter_map(|row| row["sourceInstanceId"].as_str())
        .collect();
    for (old, new) in identities(&item.uid, &raw)? {
        if old == new || !seen.contains(new.as_str()) {
            continue;
        }
        if seen.contains(old.as_str()) {
            return Err(Error::Conflict);
        }
        if tx.execute(
            "UPDATE ics_instances SET identity=? WHERE item_id=? AND identity=?",
            params![new, item_id, old],
        )? == 1
        {
            super::super::changed(tx.execute(
                "UPDATE events SET import_key=? WHERE calendar_id=? AND import_key=?",
                params![new, cal, old],
            )?)?;
        }
    }
    Ok(())
}

// Preserve collection-level negative evidence even when discovery was
// initiated by a write. Resource ACLs do not change collection privileges.
pub fn narrow(db: &Connection, j: &Job, live: &Value) -> Result<bool> {
    let mut rights = j.rights.clone();
    for key in ["create", "update", "delete"] {
        if rights[key] == true && live[key] == false {
            rights[key] = json!(false);
        }
    }
    if rights == j.rights {
        return Ok(false);
    }
    if !current(db, j)? {
        return Err(Error::Conflict);
    }
    super::super::changed(db.execute(
        "UPDATE dav_calendars SET capabilities=? WHERE calendar_id=?",
        params![rights.to_string(), j.cal],
    )?)?;
    Ok(true)
}

pub fn finish(db: &mut Connection, j: &Job, item: Option<Item>) -> Result<()> {
    finish_write(db, j, item, false)
}

pub fn finish_yandex_creation(db: &mut Connection, j: &Job, item: Item) -> Result<()> {
    if j.provider != "YANDEX"
        || j.identity.is_some()
        || j.attempts != 0
        || j.restored
        || item.etag.is_some()
        || item.uid != j.uid
        || j.href.as_deref() != Some(&item.href)
    {
        return Err(Error::Conflict);
    }
    finish_write(db, j, Some(item), true)
}

fn finish_write(
    db: &mut Connection,
    j: &Job,
    item: Option<Item>,
    initial_create: bool,
) -> Result<()> {
    let tx = db.transaction()?;
    if !current(&tx, j)?
        || (initial_create
            && !exists(
                &tx,
                "SELECT EXISTS(SELECT 1 FROM dav_writes
                  WHERE request=? AND phase='sent' AND attempts=1 AND restored=0
                  AND lease>unixepoch() AND event IS NULL AND binding=? AND dispatch=?)",
                params![j.id, binding(j), j.dispatch],
            )?)
    {
        return Err(Error::Conflict);
    }
    if j.restored || (j.attempts > 0 && j.binding.as_deref() != Some(&binding(j))) {
        // Verification after restore or reauthorization may settle the receipt
        // only. Rebuild the projection by a normal authorized period read.
        if item.is_none() {
            return Err(Error::Conflict);
        }
        tx.execute(
            "UPDATE dav_writes SET phase='confirmed',problem=NULL WHERE request=?",
            [&j.id],
        )?;
        tx.execute("DELETE FROM dav_windows WHERE calendar_id=?", [&j.cal])?;
        tx.commit()?;
        return Ok(());
    }
    tx.execute(
        "UPDATE ics_instances SET source_time=json_set(source_time,'$.retired',1)
        WHERE item_id IN (SELECT id FROM ics_items WHERE calendar_id=? AND uid=?)",
        params![j.cal, j.uid],
    )?;
    for (old, new) in &j.remap {
        if old == new {
            continue;
        }
        if !j.slots.contains(old) || j.retired.contains(new) || j.slots.contains(new) {
            return Err(Error::Conflict);
        }
        super::super::changed(tx.execute("UPDATE ics_instances SET identity=? WHERE identity=? AND item_id IN(SELECT id FROM ics_items WHERE calendar_id=? AND uid=?)",params![new,old,j.cal,j.uid])?)?;
        super::super::changed(tx.execute(
            "UPDATE events SET import_key=? WHERE calendar_id=? AND import_key=?",
            params![new, j.cal, old],
        )?)?;
    }
    if let Some(item) = item {
        put_items(&tx, &j.cal, vec![item])?
    }
    tx.execute("DELETE FROM dav_windows WHERE calendar_id=?", [&j.cal])?;
    tx.execute(
        "UPDATE dav_calendars SET generation=generation+1 WHERE calendar_id=?",
        [&j.cal],
    )?;
    super::super::changed(tx.execute(
        "UPDATE dav_writes SET phase='confirmed',problem=NULL WHERE request=?",
        [&j.id],
    )?)?;
    tx.commit()?;
    Ok(())
}
