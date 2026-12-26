use super::*;

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "camelCase", deny_unknown_fields)]
pub enum Settings {
    Read,
    Check {
        id: Uuid,
    },
    Toggle {
        id: Uuid,
        stamp: String,
        enabled: bool,
    },
    Clear {
        id: Uuid,
        stamp: String,
    },
}

fn summary(db: &Connection) -> Result<Value> {
    Ok(db.query_row("SELECT enabled,generation,stamp,NOT EXISTS(SELECT 1 FROM memory_facts),restored FROM memory_state",[],|r|Ok(json!({
 "enabled":r.get::<_,bool>(0)?,"generation":r.get::<_,i64>(1)?,"stamp":r.get::<_,String>(2)?,"empty":r.get::<_,bool>(3)?,"restored":r.get::<_,bool>(4)?
 })))?)
}

pub fn receipt(db: &Connection, id: &str) -> Result<Value> {
    Ok(db.query_row("SELECT status,code,fact,revision FROM memory_operations WHERE id=?",[id],|r|Ok(json!({"operationId":id,"status":r.get::<_,String>(0)?,"code":r.get::<_,Option<String>>(1)?,"fact":r.get::<_,Option<String>>(2)?,"revision":r.get::<_,Option<i64>>(3)?}))).optional()?.unwrap_or(json!({"operationId":id,"status":"UNKNOWN"})))
}

// The app store mutex serializes preparation, commit and read-back.
// A check arriving first permanently fences late delivery.
pub fn settings(db: &Connection, input: Settings) -> Result<Value> {
    let (id, action, expected, value) = match input {
        Settings::Read => return Ok(json!({"summary":summary(db)?})),
        Settings::Check { id } => (id, "check", String::new(), false),
        Settings::Clear { id, stamp } => (id, "clear", stamp, false),
        Settings::Toggle { id, stamp, enabled } => (id, "toggle", stamp, enabled),
    };
    let id = id.to_string();
    let fingerprint = digest(json!([action, expected, value]).to_string());
    let tx = db.unchecked_transaction()?;
    let fresh = tx.execute(
        "INSERT OR IGNORE INTO memory_operations(id,action,fingerprint,status)
         VALUES(?,?,?,'PENDING')",
        params![id, action, fingerprint],
    )? == 1;
    if fresh {
        let accepted = action != "check" && summary(&tx)?["stamp"] == expected;
        if accepted {
            if action == "clear" {
                tx.execute("DELETE FROM memory_facts", [])?;
            }
            tx.execute(
                "UPDATE memory_state SET enabled=CASE WHEN ?1='toggle' THEN ?2 ELSE enabled END,
                 restored=0,generation=generation+1,stamp=lower(hex(randomblob(16)))",
                params![action, value],
            )?;
        }
        let status = if accepted { "SUCCEEDED" } else { "FAILED" };
        tx.execute(
            "UPDATE memory_operations SET status=? WHERE id=?",
            params![status, id],
        )?;
    } else if action != "check"
        && !tx
            .prepare(
                "SELECT 1 FROM memory_operations WHERE id=? AND (fingerprint=? OR action='check')",
            )?
            .exists(params![id, fingerprint])?
    {
        return Err(Error::Changed);
    }
    let result = json!({"receipt":receipt(&tx,&id)?,"summary":summary(&tx)?});
    tx.commit()?;
    Ok(result)
}

pub fn admit(db: &Connection, run: &str, retry: bool) -> Result<()> {
    db.execute("INSERT INTO memory_runs(run,library,generation,writable)
 SELECT ?1,s.library,s.generation, NOT ?2 OR EXISTS(
 SELECT 1 FROM chat_runs r JOIN memory_runs m ON m.run=r.id
 WHERE r.turn=(SELECT turn FROM chat_runs WHERE id=?1) AND m.generation=s.generation AND m.library=s.library AND m.writable=1)
 FROM memory_state s",params![run,retry])?;
    Ok(())
}

pub fn state(db: &Connection, run: &str) -> Result<(bool, bool)> {
    db.query_row("SELECT s.enabled,m.writable FROM memory_runs m JOIN memory_state s USING(library,generation) WHERE m.run=?",[run],|r|Ok((r.get(0)?,r.get(1)?))).optional()?.ok_or(Error::Changed)
}

pub fn fact(db: &Connection, id: &str, spaces: &[String]) -> Result<Option<Value>> {
    let raw:Option<String>=db.query_row("SELECT json_object('id',id,'spaceId',space,'revision',revision,'text',body,'attributes',json(attributes),'dependencies',json(dependencies),'preference',preference,'updated',updated)
 FROM memory_facts f WHERE id=? AND EXISTS(SELECT 1 FROM memory_origins o WHERE o.fact=f.id)
 AND (space IS NULL OR space IN (SELECT id FROM workspaces WHERE id IN (SELECT value FROM json_each(?))))",params![id,json!(spaces).to_string()],|r|r.get(0)).optional()?;
    let Some(raw) = raw else { return Ok(None) };
    let mut f: Value = serde_json::from_str(&raw).map_err(|_| Error::Storage)?;
    if let Some(space) = f["spaceId"].as_str() {
        let name: String =
            db.query_row("SELECT name FROM workspaces WHERE id=?", [space], |r| {
                r.get(0)
            })?;
        f["spaceHash"] = json!(digest(name));
    }
    for d in f["dependencies"].as_array().ok_or(Error::Changed)? {
        let current:Option<String>=db.query_row(
            "SELECT markdown FROM notes WHERE id=? AND workspace_id=? AND revision=? AND deleted_at IS NULL AND area='notes'",
            params![d["id"].as_str(),d["spaceId"].as_str(),d["revision"].as_i64()],|r|r.get(0)).optional()?;
        if d["spaceId"] != f["spaceId"] || current.is_none_or(|text| digest(text) != d["hash"]) {
            return Ok(None);
        }
    }
    Ok(Some(f))
}

pub fn validate(db: &Connection, run: &str, refs: &[Value]) -> Result<()> {
    if refs.is_empty() {
        return Ok(());
    }
    let (enabled, _) = state(db, run)?;
    let spaces = context::load(db, run)?.spaces;
    for r in refs {
        if !enabled && r["forget"] != true {
            return Err(Error::Changed);
        }
        let f =
            fact(db, r["id"].as_str().ok_or(Error::Changed)?, &spaces)?.ok_or(Error::Changed)?;
        if f["revision"] != r["revision"]
            || f["spaceId"] != r["spaceId"]
            || f["spaceHash"] != r["spaceHash"]
        {
            return Err(Error::Changed);
        }
    }
    Ok(())
}

pub fn source(db: &Connection, run: &str, s: &Value) -> Result<Value> {
    let proof:String=db.query_row("SELECT proof FROM chat_proofs p JOIN chat_runs r ON r.id=p.run JOIN chat_turns t ON t.id=r.turn JOIN chat_scope s ON s.conversation=t.conversation JOIN chat_context c ON c.run=p.run WHERE p.run=? AND s.revision=c.revision AND c.spaces=(SELECT json_group_array(id ORDER BY id) FROM workspaces WHERE s.scope='ALL_SPACES' OR id=s.scope)",[run],|r|r.get(0)).optional()?.ok_or(Error::Changed)?;
    let proof: Value = serde_json::from_str(&proof).map_err(|_| Error::Changed)?;
    let r = proof["memory"]
        .as_array()
        .and_then(|a| {
            a.iter().find(|r| {
                r["id"] == s["id"] && r["revision"] == s["revision"] && r["forget"] != true
            })
        })
        .ok_or(Error::Changed)?;
    validate(db, run, std::slice::from_ref(r))?;
    let f = fact(
        db,
        r["id"].as_str().ok_or(Error::Changed)?,
        &context::load(db, run)?.spaces,
    )?
    .ok_or(Error::Changed)?;
    let mut dest = if let Some(d) = f["dependencies"].get(0) {
        work::resolve(db, d).map_err(|_| Error::Changed)?
    } else {
        json!({})
    };
    dest["memory"] = json!({"text":f["text"],"preference":f["preference"],"attributes":f["attributes"],"updated":f["updated"]});
    Ok(dest)
}

pub fn save(
    db: &Connection,
    mut f: Value,
    markers: &[String],
    explicit: bool,
) -> Result<Option<Value>> {
    let id = f["id"].as_str().ok_or(Error::Changed)?.to_owned();
    let rev = f["revision"].as_i64().ok_or(Error::Changed)?;
    let body = f["text"].as_str().ok_or(Error::Changed)?;
    let key = content(&f["spaceId"], body);
    let mut markers = markers.to_vec();
    // KakDela service.ts suppresses repeated origins for both categories.
    // Only WORK has a content tombstone. A closed preference value can be
    // requested again by a different, current USER after clear.
    if f["preference"].is_null() {
        markers.push(key.clone());
    }
    if !explicit
        && db
            .prepare(
                "SELECT 1 FROM memory_suppression WHERE marker IN (SELECT value FROM json_each(?))",
            )?
            .exists([json!(markers).to_string()])?
    {
        return Ok(None);
    }
    if rev == 0 {
        db.execute("INSERT INTO memory_facts(id,category,space,preference,body,attributes,dependencies,fingerprint,revision)
 VALUES(?,?,?,?,?,?,?,?,1)",params![id,if f["preference"].is_null(){"WORK"}else{"PREFERENCE"},f["spaceId"].as_str(),f["preference"].as_str(),body,f["attributes"].to_string(),f["dependencies"].to_string(),key])?;
    } else {
        let changed=db.execute("UPDATE memory_facts SET body=?,attributes=?,dependencies=?,preference=?,fingerprint=?,revision=revision+1,updated=unixepoch() WHERE id=? AND revision=?",params![body,f["attributes"].to_string(),f["dependencies"].to_string(),f["preference"].as_str(),key,id,rev])?;
        if changed != 1 {
            return Err(Error::Changed);
        }
    }
    db.execute("INSERT INTO memory_changes SELECT id,revision,body,attributes,dependencies,updated FROM memory_facts WHERE id=?",[&id])?;
    for m in markers {
        db.execute(
            "INSERT OR IGNORE INTO memory_origins VALUES(?,?)",
            params![id, m],
        )?;
    }
    db.execute(
        "UPDATE memory_state SET stamp=lower(hex(randomblob(16)))",
        [],
    )?;
    if let Some(space) = f["spaceId"].as_str() {
        let name: String =
            db.query_row("SELECT name FROM workspaces WHERE id=?", [space], |r| {
                r.get(0)
            })?;
        f["spaceHash"] = json!(digest(name));
    }
    f["revision"] = json!(rev + 1);
    Ok(Some(f))
}
