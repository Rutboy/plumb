use super::*;
use crate::store::work::{Query, Scope};

pub fn current(db: &Connection, id: &str) -> Result<Option<(String, i64)>> {
    Ok(db
        .query_row(
            "SELECT scope,revision FROM chat_scope WHERE conversation=?",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?)
}
pub fn select(db: &Connection, id: &str, scope: &str, revision: i64, change: bool) -> Result<i64> {
    if scope != "ALL_SPACES"
        && !db
            .prepare("SELECT 1 FROM workspaces WHERE id=?")?
            .exists([scope])?
    {
        return Err(Error::Changed);
    }
    let old = current(db, id)?;
    if revision != old.as_ref().map_or(0, |t| t.1) {
        return Err(Error::Changed);
    }
    if let Some((prior, _)) = old {
        if prior == scope {
            return Ok(revision);
        }
        if !change {
            return Err(Error::Changed);
        }
    }
    db.execute("INSERT INTO chat_scope VALUES(?,?,?) ON CONFLICT(conversation) DO UPDATE SET scope=excluded.scope,revision=excluded.revision",params![id,scope,revision.checked_add(1).ok_or(Error::Changed)?])?;
    Ok(revision + 1)
}
pub fn freeze(
    db: &Connection,
    run: &str,
    scope: &str,
    rev: i64,
    zone: &str,
    today: &str,
) -> Result<()> {
    crate::store::valid_day(db, today).map_err(|_| Error::InvalidRequest)?;
    if zone.is_empty()
        || zone.len() > 100
        || !zone
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"/_+-.".contains(&b))
    {
        return Err(Error::InvalidRequest);
    }
    db.execute("INSERT INTO chat_context(run,revision,spaces,zone,today) SELECT ?1,?2,json_group_array(id ORDER BY id),?3,?4 FROM workspaces WHERE ?5='ALL_SPACES' OR id=?5",params![run,rev,zone,today,scope])?;
    Ok(())
}
pub fn load(db: &Connection, run: &str) -> Result<Scope> {
    let (raw, today, zone): (String, String, String) = db.query_row(
        "SELECT spaces,today,zone FROM chat_context WHERE run=?",
        [run],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
    )?;
    Ok(Scope {
        spaces: serde_json::from_str(&raw).map_err(|_| Error::Changed)?,
        today,
        zone,
    })
}

struct Reply<'a>(&'a Service, Uuid);
impl Drop for Reply<'_> {
    fn drop(&mut self) {
        if let Ok(mut state) = self.0 .0.lock() {
            state.projections.remove(&self.1);
        }
    }
}
impl Run<'_> {
    pub async fn project(&self, mut payload: Value) -> Result<Value> {
        let channel = self.events.as_ref().ok_or(Error::Changed)?;
        self.guarded(|_| Ok(()))?;
        let ticket = Uuid::new_v4();
        let (tx, rx) = tokio::sync::oneshot::channel();
        self.service
            .0
            .lock()
            .map_err(|_| Error::Credentials)?
            .projections
            .insert(ticket, tx);
        let _guard = Reply(self.service, ticket);
        payload["ticket"] = json!(ticket);
        channel.send(payload).map_err(|_| Error::Changed)?;
        let v = tokio::time::timeout(Duration::from_secs(15), rx)
            .await
            .map_err(|_| Error::Timeout)?
            .map_err(|_| Error::Changed)?;
        if v.is_null() || v.to_string().len() > 1_000_000 {
            return Err(Error::Changed);
        }
        Ok(v)
    }
}
#[derive(Default)]
pub struct Evidence {
    pub prepared: super::actions::Prepared,
    pub reads: Vec<(Query, String)>,
    pub records: Vec<Value>,
    pub sources: Vec<Value>,
}
impl Evidence {
    pub fn check(&self, db: &Connection) -> Result<()> {
        for (q, hash) in &self.reads {
            let live = q.run(db).map_err(|_| Error::Changed)?;
            if crate::ai::jobs::digest(live.to_string()) != *hash {
                return Err(Error::Changed);
            }
        }
        Ok(())
    }
    pub async fn read(
        &mut self,
        run: &Run<'_>,
        scope: &Scope,
        name: &str,
        args: Value,
    ) -> Result<Value> {
        let mut q = run
            .guarded(|db| Query::parse(db, scope, name, args).map_err(|_| Error::InvalidRequest))?;
        if q.kind == "meeting" && (!q.args["from"].is_null() || !q.args["to"].is_null()) {
            let data = run.guarded(|db| schedule(db, &q.spaces))?;
            let mut interval=run.project(json!({"kind":"calendar","data":data,"zone":scope.zone,"from":q.args["from"],"to":q.args["to"]})).await?;
            for key in ["timeMin", "timeMax"] {
                if interval[key]
                    .as_str()
                    .is_none_or(|v| v.len() != 24 || !v.ends_with('Z'))
                {
                    return Err(Error::InvalidRequest);
                }
            }
            let batches: Vec<Vec<crate::model::Occurrence>> =
                serde_json::from_value(interval["batches"].take())
                    .map_err(|_| Error::InvalidRequest)?;
            if batches.len() != q.spaces.len() || batches.iter().map(Vec::len).sum::<usize>() > 5000
            {
                return Err(Error::ContextLimit);
            }
            run.guarded(|db| {
                let tx = db.unchecked_transaction()?;
                if schedule(&tx, &q.spaces)? != data {
                    return Err(Error::Changed);
                }
                for (space, rows) in q.spaces.iter().zip(batches) {
                    crate::store::meetings::materialize(&tx, space, rows)
                        .map_err(|_| Error::Changed)?;
                }
                interval["seriesStamp"] = json!(q.series_stamp(&tx).map_err(|_| Error::Changed)?);
                tx.commit()?;
                Ok(())
            })?;
            q.interval = Some(interval);
        }
        let mut result = run.guarded(|db| {
            db.execute(
                "UPDATE chat_context SET private=1,activity=? WHERE run=?",
                params![name, run.id],
            )?;
            q.run(db).map_err(|_| Error::InvalidRequest)
        })?;
        self.reads
            .push((q, crate::ai::jobs::digest(result.to_string())));
        let remaining = 48usize.saturating_sub(self.sources.len());
        let items = result["items"]
            .as_array_mut()
            .ok_or(Error::InvalidResponse)?;
        if items.len() > remaining {
            items.truncate(remaining);
            result["complete"] = json!(false);
            result["nextCursor"] = Value::Null;
            result["coverageLimit"] = json!("source_limit");
        }
        for record in result["items"]
            .as_array_mut()
            .ok_or(Error::InvalidResponse)?
        {
            if record["kind"] == "aggregate" {
                record["id"] = json!(crate::ai::jobs::digest(record.to_string()));
            }
            let title = record["text"]
                .as_str()
                .filter(|_| record["kind"] == "task")
                .or_else(|| record["title"].as_str())
                .unwrap_or("Σ")
                .chars()
                .take(200)
                .collect::<String>();
            let index = self.sources.len() + 33;
            record["citationId"] = json!(format!("c{index}"));
            self.sources.push(json!({"kind":record["kind"],"id":record["id"],"spaceId":record["spaceId"],"title":title,"revision":record["revision"],"start":record["start"]}));
            self.records.push(record.clone());
        }
        Ok(result)
    }
}

fn schedule(db: &Connection, spaces: &[String]) -> Result<Vec<Value>> {
    let mut data = Vec::new();
    let mut size = 0;
    for space in spaces {
        let (series, slots) =
            crate::store::meetings::schedule(db, space).map_err(|_| Error::Storage)?;
        let snapshot = json!({"series":series,"slots":slots});
        size += snapshot.to_string().len();
        if size > 4_000_000 {
            return Err(Error::ContextLimit);
        }
        data.push(snapshot);
    }
    Ok(data)
}
