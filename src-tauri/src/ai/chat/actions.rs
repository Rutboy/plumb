use super::*;
use crate::{ai::jobs::digest, store::actions as domain};
use rusqlite::Transaction;

#[derive(Clone, Copy, Debug, Deserialize, serde::Serialize, PartialEq)]
#[serde(rename_all = "UPPERCASE")]
pub enum Policy {
    Ask,
    Auto,
}
impl Policy {
    fn text(self) -> &'static str {
        match self {
            Self::Ask => "ASK",
            Self::Auto => "AUTO",
        }
    }
}

pub fn policy(db: &Connection, id: &str) -> Result<(String, i64)> {
    Ok(db
        .query_row(
            "SELECT mode,epoch FROM chat_policy WHERE conversation=?",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?
        .unwrap_or(("ASK".into(), 0)))
}
pub fn set(db: &Connection, id: &str, mode: Policy, epoch: i64, admit: Option<&str>) -> Result<()> {
    let (current, rev) = policy(db, id)?;
    if rev != epoch || (rev > 0 && admit.is_some() && current != mode.text()) {
        return Err(Error::Changed);
    }
    let next = if rev == 0 || current != mode.text() {
        rev.checked_add(1).ok_or(Error::Changed)?
    } else {
        rev
    };
    db.execute("INSERT INTO chat_policy VALUES(?,?,?) ON CONFLICT(conversation) DO UPDATE SET mode=excluded.mode,epoch=excluded.epoch",params![id,mode.text(),next])?;
    if let Some(run) = admit {
        db.execute(
            "INSERT INTO chat_authority VALUES(?,?,?)",
            params![run, mode.text(), next],
        )?;
    }
    Ok(())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Batch {
    actions: Vec<Value>,
    #[serde(default)]
    replace_proposal_ids: Vec<Uuid>,
}
#[derive(Default)]
pub struct Prepared {
    pub plans: Vec<Value>,
    pub replace: Vec<Uuid>,
    pub auto: bool,
    pub catalogue: Vec<Value>,
}

pub fn schema() -> Value {
    json!({"type":"function","name":"prepare_actions","strict":true,"description":include_str!("actions.txt"),"parameters":{"type":"object","properties":{"actionsJson":{"type":"string"}},"required":["actionsJson"],"additionalProperties":false}})
}
pub fn catalogue(db: &Connection, id: &str) -> Result<Vec<Value>> {
    let mut stmt=db.prepare("SELECT a.id,a.plan,a.revision,a.run FROM chat_actions a JOIN chat_runs r ON r.id=a.run JOIN chat_turns t ON t.id=r.turn JOIN chat_scope s ON s.conversation=t.conversation JOIN chat_context c ON c.run=a.run WHERE t.conversation=? AND c.revision=s.revision AND a.status='READY' AND a.expires>unixepoch() ORDER BY a.rowid DESC LIMIT 6")?;
    let mut result = vec![];
    let mut rows = stmt.query([id])?;
    while let Some(row) = rows.next()? {
        let raw: String = row.get(1)?;
        let p: Value = serde_json::from_str(&raw).map_err(|_| Error::Changed)?;
        if digest(&raw) == row.get::<_, String>(2)?
            && dependencies(db, &row.get::<_, String>(3)?, &p).is_ok()
        {
            result.push(json!({"proposalId":row.get::<_,String>(0)?,"type":p["input"]["type"],"revision":row.get::<_,String>(2)?}))
        }
    }
    Ok(result)
}
impl Prepared {
    pub async fn prepare(
        &mut self,
        run: &Run<'_>,
        scope: &work::Scope,
        args: &Value,
        reads: &[(work::Query, String)],
        records: &[Value],
    ) -> Result<Value> {
        let raw = args["actionsJson"]
            .as_str()
            .filter(|s| s.len() <= 650000 && args.as_object().is_some_and(|o| o.len() == 1))
            .ok_or(Error::InvalidRequest)?;
        let batch: Batch = serde_json::from_str(raw).map_err(|_| Error::InvalidRequest)?;
        if !(1..=6).contains(&batch.actions.len())
            || batch.replace_proposal_ids.len() > 6
            || !self.plans.is_empty()
        {
            return Err(Error::InvalidRequest);
        }
        let mut result = vec![];
        for input in batch.actions {
            match self.single(run, scope, input, reads, records).await {
                Ok(plan) => {
                    result.push(json!({"status":"prepared","type":plan["input"]["type"]}));
                    self.plans.push(plan);
                }
                Err(Error::InvalidRequest | Error::Changed) => {
                    result.push(json!({"status":"unavailable_or_conflict","applied":false}))
                }
                Err(e) => return Err(e),
            }
        }
        if self.plans.len() == result.len() {
            self.replace = batch.replace_proposal_ids;
        }
        Ok(json!({"proposals":result,"executed":false}))
    }
    async fn single(
        &self,
        run: &Run<'_>,
        scope: &work::Scope,
        input: Value,
        reads: &[(work::Query, String)],
        records: &[Value],
    ) -> Result<Value> {
        let mut plan =
            run.guarded(|db| domain::prepare(db, scope, input).map_err(|_| Error::InvalidRequest))?;
        let kind = &plan["preview"]["kind"];
        let ws = &plan["location"]["spaceId"];
        let id = &plan["target"];
        // A target must be discovered through scoped tools. Revisions never come from the model.
        let supported = match kind.as_str() {
            Some("create") => records.iter().any(|r| {
                r["spaceId"] == *ws
                    && (plan["location"]["folderId"].is_null()
                        || r["id"] == plan["location"]["folderId"])
            }),
            Some("task") => records
                .iter()
                .any(|r| r["kind"] == "task" && r["id"] == plan["input"]["taskId"]),
            Some("edit") if plan["preview"]["createsEntry"] == true => {
                reads.iter().any(|(q, _)| {
                    q.name == "read_note_content"
                        && q.args["spaceId"] == *ws
                        && q.args["day"] == plan["before"][0]["day"]
                })
            }
            Some("edit") => records
                .iter()
                .any(|r| r["id"] == *id && r["spaceId"] == *ws && r["text"].is_string()),
            Some("move") => records
                .iter()
                .any(|r| r["id"] == *id && r["spaceId"] == *ws),
            _ => false,
        };
        if !supported {
            return Err(Error::InvalidRequest);
        }
        let projection = if kind == "move" {
            Value::Null
        } else if kind == "task" {
            run.project(json!({"kind":"task","spaceId":ws,"taskId":plan["input"]["taskId"],"noteId":id,"change":plan["input"]["change"]})).await?
        } else {
            run.project(json!({"kind":"markdown","before":plan["before"][0]["markdown"],"markdown":plan["markdown"]})).await?
        };
        plan["dependencies"] = json!(reads
            .iter()
            .map(|(q, hash)| json!({"name":q.name,"args":q.args,"interval":q.interval,"calendarProof":q.calendar_proof,"hash":hash}))
            .collect::<Vec<_>>());
        run.guarded(|db| {
            domain::finalize(db, &mut plan, projection).map_err(|_| Error::InvalidRequest)
        })?;
        Ok(plan)
    }
}

// A changed discovery list can contain a user edit to an unrelated
// task or card. Only the exact target and its placement authorize a
// structural mutation. A changed content dependency always conflicts.
// Never transfer a discovery exception to a sibling's evidence.
fn dependencies(db: &Connection, run: &str, p: &Value) -> Result<bool> {
    context::check_action(db, run, p)?;
    let mut changes = dependency_stamps(db, run, p)?;
    if changes.is_empty() {
        return Ok(true);
    }
    let mut stmt = db.prepare(
        "SELECT postimage FROM chat_actions
        WHERE run=? AND status='APPLIED' AND automatic=0 LIMIT 6",
    )?;
    for receipt in stmt.query_map([run], |r| r.get::<_, String>(0))? {
        if let Ok(value) = serde_json::from_str::<Value>(&receipt?) {
            if let Some(known) = value["evidence"].as_array() {
                changes.retain(|(stamp, _)| !known.iter().any(|v| v == stamp.as_str()));
            }
        }
    }
    if changes.is_empty() {
        return Ok(true);
    }
    if changes.iter().all(|(_, discovery)| *discovery) {
        return Ok(false);
    }
    Err(Error::Changed)
}

fn dependency_stamps(db: &Connection, run: &str, p: &Value) -> Result<Vec<(String, bool)>> {
    let mut changes = Vec::new();
    let scope = context::load(db, run)?;
    if !scope
        .spaces
        .iter()
        .any(|id| p["location"]["spaceId"] == *id)
    {
        return Err(Error::Changed);
    }
    for d in p["dependencies"].as_array().ok_or(Error::Changed)? {
        let mut q = work::Query::parse(
            db,
            &scope,
            d["name"].as_str().ok_or(Error::Changed)?,
            d["args"].clone(),
        )
        .map_err(|_| Error::Changed)?;
        q.bind(db, run).map_err(|_| Error::Changed)?;
        if json!(q.calendar_proof) != d["calendarProof"] {
            return Err(Error::Changed);
        }
        if !d["interval"].is_null() {
            q.interval = Some(d["interval"].clone())
        }
        let hash = digest(q.run(db).map_err(|_| Error::Changed)?.to_string());
        if d["hash"] != hash {
            let discovery = matches!(
                (p["preview"]["kind"].as_str(), q.name.as_str()),
                (Some("task"), "find_tasks" | "get_task_context")
                    | (Some("move"), "find_entities" | "browse_structure")
            );
            changes.push((digest(json!([d, hash]).to_string()), discovery));
        }
    }
    Ok(changes)
}

fn execute(
    tx: &Transaction,
    id: &str,
    p: &Value,
    post: Option<&str>,
    automatic: bool,
) -> Result<()> {
    tx.execute_batch("SAVEPOINT change_action")?;
    let result = if let Some(hash) = post {
        domain::undo(tx, p, hash).map(|_| None)
    } else {
        domain::perform(tx, p).map(Some)
    };
    let (status, receipt, inverse) = match result {
        Ok(Some(hash)) => ("APPLIED", Some(hash), None),
        Ok(None) => ("UNDONE", None, Some(Uuid::new_v4().to_string())),
        Err(_) => {
            tx.execute_batch("ROLLBACK TO change_action")?;
            (
                if post.is_some() {
                    "UNDO_CONFLICT"
                } else {
                    "CONFLICT"
                },
                None,
                None,
            )
        }
    };
    tx.execute("UPDATE chat_actions SET status=?,postimage=coalesce(?,postimage),automatic=max(automatic,?),undo_id=? WHERE id=?",params![status,receipt,automatic,inverse,id])?;
    tx.execute_batch("RELEASE change_action")?;
    Ok(())
}

// A proposal card has no free-text factual claim. The independent
// decision covers the exact batch only. It cannot grant local authority.
pub(super) fn authorization_format() -> Value {
    json!({"name":"action_authorization","type":"json_schema","strict":true,
        "schema":{"type":"object","additionalProperties":false,
        "properties":{"exactUserRequest":{"type":"boolean"}},"required":["exactUserRequest"]}})
}

pub(super) fn confirmed_intent(raw: &str) -> bool {
    #[derive(Deserialize)]
    #[serde(deny_unknown_fields, rename_all = "camelCase")]
    struct Decision {
        exact_user_request: bool,
    }
    serde_json::from_str::<Decision>(raw).is_ok_and(|d| d.exact_user_request)
}

#[test]
fn intent_requires_a_single_unambiguous_decision() {
    assert!(confirmed_intent(r#"{"exactUserRequest":true}"#));
    for raw in [
        "{}",
        r#"{"exactUserRequest":false}"#,
        r#"{"exactUserRequest":"true"}"#,
        r#"{"exactUserRequest":true,"other":true}"#,
        r#"{"exactUserRequest":false,"exactUserRequest":true}"#,
    ] {
        assert!(!confirmed_intent(raw));
    }
}

// A scoped browse can return exactly one workspace even under ALL_SPACES.
// Only admission metadata records an explicit choice in the composer.
pub(super) fn composer_scope(db: &Connection, run: &str) -> Result<Value> {
    let (scope,revision):(String,i64)=db.query_row(
        "SELECT s.scope,s.revision FROM chat_runs r JOIN chat_turns t ON t.id=r.turn
         JOIN chat_scope s ON s.conversation=t.conversation JOIN chat_context c ON c.run=r.id AND c.revision=s.revision
         WHERE r.id=?", [run],|r|Ok((r.get(0)?,r.get(1)?))).optional()?.ok_or(Error::Changed)?;
    if scope == "ALL_SPACES" {
        return Ok(json!({"mode":"ALL_SPACES","revision":revision}));
    }
    if context::load(db, run)?.spaces.as_slice() != std::slice::from_ref(&scope) {
        return Err(Error::Changed);
    }
    Ok(json!({"mode":"CURRENT_SPACE","spaceId":scope,"revision":revision}))
}

pub fn publish(tx: &Transaction, run: &str, prepared: &Prepared) -> Result<()> {
    if prepared.plans.is_empty() {
        return Ok(());
    }
    let conversation = replay(tx, run)?.ok_or(Error::Changed)?;
    if !current_scope(tx, run)? {
        return Err(Error::Changed);
    }
    let auto=prepared.auto&&tx.prepare("SELECT 1 FROM chat_authority a JOIN chat_runs r ON r.id=a.run JOIN chat_turns t ON t.id=r.turn JOIN chat_policy p ON p.conversation=t.conversation WHERE a.run=? AND r.status='completed' AND p.mode='AUTO' AND a.mode='AUTO' AND p.epoch=a.epoch")?.exists([run])?;
    for id in &prepared.replace {
        let revision = prepared
            .catalogue
            .iter()
            .find(|r| r["proposalId"] == id.to_string())
            .and_then(|r| r["revision"].as_str())
            .ok_or(Error::Changed)?;
        if tx.execute("UPDATE chat_actions SET status='REVISED' WHERE id=? AND revision=? AND status='READY' AND expires>unixepoch() AND run IN (SELECT r.id FROM chat_runs r JOIN chat_turns t ON t.id=r.turn JOIN chat_context c ON c.run=r.id JOIN chat_scope s ON s.conversation=t.conversation AND c.revision=s.revision WHERE t.conversation=?)",params![id.to_string(),revision,conversation])?!=1{return Err(Error::Changed)}
    }
    let proof = context::proof_digest(tx, run)?;
    for p in &prepared.plans {
        let mut signed = p.clone();
        signed["proofDigest"] = json!(proof);
        let raw = signed.to_string();
        let id = p["id"].as_str().ok_or(Error::InvalidRequest)?;
        tx.execute("INSERT INTO chat_actions(id,run,revision,plan,status,expires) VALUES(?,?,?,?,'READY',unixepoch()+1800)",params![id,run,digest(&raw),raw])?;
        if auto && p["manual"] != true {
            execute(tx, id, p, None, true)?
        }
    }
    Ok(())
}
fn current_scope(db: &Connection, run: &str) -> Result<bool> {
    Ok(db.prepare("SELECT 1 FROM chat_runs r JOIN chat_turns t ON t.id=r.turn JOIN chat_context c ON c.run=r.id JOIN chat_scope s ON s.conversation=t.conversation WHERE r.id=? AND c.revision=s.revision AND r.status='completed'")?.exists([run])?)
}

#[derive(Deserialize)]
#[serde(
    tag = "operation",
    rename_all = "UPPERCASE",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum Operation {
    Apply,
    Reject,
    Undo,
    Check,
    Revise {
        space_id: Uuid,
        folder_id: Option<Uuid>,
        title: String,
    },
}
pub fn command(db: &Connection, id: Uuid, revision: &str, op: Operation) -> Result<Value> {
    let tx = db.unchecked_transaction()?;
    let id = id.to_string();
    let (run,status,raw,rev,auto,post,expired):(String,String,String,String,bool,Option<String>,bool)=tx.query_row("SELECT run,status,plan,revision,automatic,postimage,expires<=unixepoch() FROM chat_actions WHERE id=?",[&id],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?,r.get(5)?,r.get(6)?))).optional()?.ok_or(Error::Changed)?;
    if (!matches!(op, Operation::Check) && rev != revision) || digest(&raw) != rev {
        return Err(Error::Changed);
    }
    let mut p: Value = serde_json::from_str(&raw).map_err(|_| Error::Changed)?;
    let ready = status == "READY" && !expired;
    match op {
        Operation::Check => {}
        Operation::Reject if status == "READY" => {
            tx.execute(
                "UPDATE chat_actions SET status='REJECTED' WHERE id=?",
                [&id],
            )?;
        }
        Operation::Revise {
            space_id,
            folder_id,
            title,
        } if ready && current_scope(&tx, &run)? => {
            dependencies(&tx, &run, &p)?;
            domain::destination(
                &tx,
                &context::load(&tx, &run)?,
                &mut p,
                &title,
                &space_id.to_string(),
                folder_id.map(|x| x.to_string()).as_deref(),
            )
            .map_err(|_| Error::Changed)?;
            let raw = p.to_string();
            tx.execute(
                "UPDATE chat_actions SET plan=?,revision=? WHERE id=?",
                params![raw, digest(&raw), id],
            )?;
        }
        Operation::Apply if ready && current_scope(&tx, &run)? => {
            if let Ok(record_evidence) = dependencies(&tx, &run, &p) {
                execute(&tx, &id, &p, None, false)?;
                let more = tx
                    .prepare("SELECT 1 FROM chat_actions WHERE run=? AND status='READY'")?
                    .exists([&run])?;
                if more && record_evidence {
                    // Record the result in the very same transaction as the
                    // change. An unavailable source cannot authorize a sibling.
                    if let Ok(changes) = dependency_stamps(&tx, &run, &p) {
                        let stamps = changes
                            .into_iter()
                            .map(|(hash, _)| hash)
                            .collect::<Vec<_>>();
                        tx.execute("UPDATE chat_actions SET postimage=json_object('target',postimage,'evidence',json(?))
                            WHERE id=? AND status='APPLIED' AND automatic=0",params![json!(stamps).to_string(),id])?;
                    }
                }
            } else {
                tx.execute(
                    "UPDATE chat_actions SET status='CONFLICT' WHERE id=?",
                    [&id],
                )?;
            }
        }
        Operation::Undo if status == "APPLIED" && auto => execute(
            &tx,
            &id,
            &p,
            Some(post.as_deref().ok_or(Error::Changed)?),
            false,
        )?,
        Operation::Apply if matches!(status.as_str(), "APPLIED" | "UNDONE" | "CONFLICT") => {}
        Operation::Undo if matches!(status.as_str(), "UNDONE" | "UNDO_CONFLICT") => {}
        Operation::Reject if status == "REJECTED" => {}
        _ => return Err(Error::Changed),
    }
    let rows = list(&tx, &run)?;
    tx.commit()?;
    Ok(json!(rows))
}
pub fn list(db: &Connection, run: &str) -> Result<Vec<Value>> {
    let mut stmt=db.prepare("SELECT id,revision,json_extract(plan,'$.preview'),status,automatic,expires<=unixepoch(),json_extract(plan,'$.target'),json_extract(plan,'$.before[0].day') FROM chat_actions WHERE run=? AND status NOT IN ('REVISED','REJECTED') ORDER BY rowid LIMIT 6")?;
    let mut rows = stmt.query([run])?;
    let mut result = vec![];
    while let Some(r) = rows.next()? {
        let mut v: Value =
            serde_json::from_str(&r.get::<_, String>(2)?).map_err(|_| Error::Storage)?;
        let status: String = r.get(3)?;
        v["id"] = json!(r.get::<_, String>(0)?);
        v["revision"] = json!(r.get::<_, String>(1)?);
        v["approval"] = json!(if r.get::<_, bool>(4)? {
            "auto"
        } else {
            "manual"
        });
        v["state"] = json!(match status.as_str() {
            "READY" if !r.get::<_, bool>(5)? && current_scope(db, run)? => "ready",
            "READY" => "expired",
            "CONFLICT" => "stale",
            _ => "applied",
        });
        if status == "UNDONE" {
            v["undoState"] = json!("undone")
        } else if status == "UNDO_CONFLICT" {
            v["undoState"] = json!("conflict")
        }
        v["target"] = json!(r.get::<_, String>(6)?);
        v["day"] = json!(r.get::<_, Option<String>>(7)?);
        result.push(v)
    }
    Ok(result)
}
