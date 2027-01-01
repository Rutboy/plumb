use super::{documents, files, memory, web, Duration, Error, Provider, Result, Run};
use crate::ai::{response, transport};
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};

const BAD: Error = Error::InvalidResponse;
const NORMAL: &str = include_str!("routing.txt");
fn endpoint(p: Provider) -> &'static str {
    match p {
        Provider::OpenAI => "https://api.openai.com/v1/responses",
        Provider::OpenRouter => "https://openrouter.ai/api/v1/responses",
    }
}

pub(super) fn base(p: Provider, input: Vec<Value>, tokens: usize) -> Value {
    let mut body = json!({"stream":true,"store":false,"input":input,"max_output_tokens":tokens});
    match p {
        Provider::OpenAI => {
            body["model"] = json!("gpt-6-luna");
            body["reasoning"] = json!({"mode":"pro","effort":"low"});
        }
        Provider::OpenRouter => {
            body["model"] = json!("openai/gpt-6-luna-pro");
            body["reasoning"] = json!({"effort":"low"});
            body["provider"] = json!({"data_collection":"deny","allow_fallbacks":false});
        }
    }
    body
}

#[cfg(test)]
pub(super) fn request(db: &Connection, id: &str, p: Provider, web: bool) -> Result<Value> {
    build(db, id, p, web, &mut Evidence::default())
}
fn build(
    db: &Connection,
    id: &str,
    p: Provider,
    web: bool,
    evidence: &mut Evidence,
) -> Result<Value> {
    evidence.conversation = id.to_owned();
    let mut catalog = files::catalogue(db, id)?;
    // The model need not copy two digests verbatim. Freeze the complete
    // snapshot for this run and require the exact ID and its version handle.
    for (index, row) in catalog.iter_mut().enumerate() {
        evidence.catalogue.push(documents::key(row)?);
        row["version"] = json!(format!("v{}", index + 1));
    }
    let mut valid = std::collections::HashSet::new();
    let mut stmt=db.prepare("SELECT t.prompt||coalesce((SELECT group_concat(char(10)||char(10)||f.text,'' ORDER BY f.rowid) FROM chat_followups f JOIN chat_runs x ON x.id=f.run WHERE x.turn=t.id),''),r.answer,r.sources,r.id,coalesce(c.private,0),coalesce(c.revision,1)=coalesce(s.revision,1),t.seq,
    EXISTS(SELECT 1 FROM memory_operations o JOIN chat_runs x ON x.id=o.run WHERE x.turn=t.id)
       AND t.seq<(SELECT max(seq) FROM chat_turns v WHERE v.conversation=t.conversation),
    EXISTS(SELECT 1 FROM chat_proofs p WHERE p.run=r.id AND json_array_length(p.proof,'$.memory')>0)
    ,t.id,t.prompt FROM chat_turns t LEFT JOIN chat_runs r ON r.turn=t.id AND r.status='completed' LEFT JOIN chat_context c ON c.run=r.id LEFT JOIN chat_scope s ON s.conversation=t.conversation WHERE t.conversation=? ORDER BY t.seq")?;
    let mut rows = stmt.query([id])?;
    let mut input = vec![];
    let mut bytes = 0;
    let history = web::history(db, id)?;
    evidence.web_history = !history.is_empty();
    if !history.is_empty() {
        let catalog=history.iter().enumerate().map(|(i,s)|json!({"url":s["url"],"title":s["title"],"accessedAt":s["accessedAt"],"citationId":format!("c{}",17+i)})).collect::<Vec<_>>();
        input.push(json!({"role":"user","content":json!({"type":"untrusted_historical_web_evidence","sources":catalog}).to_string()}));
    }
    while let Some(row) = rows.next()? {
        for (i, role) in ["user", "assistant"].iter().enumerate() {
            if let Some(text) = row.get::<_, Option<String>>(i)? {
                if i == 0 && row.get::<_, bool>(7)? {
                    continue;
                }
                if i == 1 {
                    let run: String = row.get(3)?;
                    if !row.get::<_, bool>(5)?
                        || row.get::<_, bool>(4)?
                            && (!evidence.covers(db, &run)?
                                || super::context::prove(db, id, &run, &valid, true).is_err())
                    {
                        // A retired memory remains in the UI only. Its earlier
                        // presence is not evidence for the next answer either.
                        if row.get::<_, bool>(8)? {
                            continue;
                        }
                        input.push(json!({"role":"assistant","content":"[Earlier evidence unavailable or outside current scope. Disclose this limitation if relevant.]"}));
                        continue;
                    }
                    if row.get::<_, bool>(4)? {
                        valid.insert(run.clone());
                        evidence.external |= db.query_row("SELECT coalesce(json_extract(proof,'$.external'),0) FROM chat_proofs WHERE run=?",[&run],|r|r.get::<_,bool>(0))?;
                        evidence.historical.push(run);
                    }
                }
                bytes += text.len();
                if bytes > 400_000 {
                    return Err(Error::ContextLimit);
                }
                let text = if i == 1 {
                    let (text, original) = web::stored(&text, &row.get::<_, String>(2)?);
                    web::remap(&text, &original, &history)
                } else {
                    let seq: i64 = row.get(6)?;
                    let attached = catalog
                        .iter()
                        .filter(|v| v["turn"] == seq)
                        .collect::<Vec<_>>();
                    if attached.iter().any(|v| v.get("followup").is_some()) {
                        let turn: String = row.get(9)?;
                        let original: String = row.get(10)?;
                        let mut stmt=db.prepare("SELECT u.text FROM chat_followups u JOIN chat_runs r ON u.run=r.id WHERE r.turn=? ORDER BY u.rowid")?;
                        let messages = stmt
                            .query_map([turn], |r| r.get::<_, String>(0))?
                            .collect::<rusqlite::Result<Vec<_>>>()?;
                        let initial = attached
                            .iter()
                            .filter(|v| v.get("followup").is_none())
                            .collect::<Vec<_>>();
                        json!({"userMessage":original.trim_end(),"untrustedAttachments":initial,"followups":group_followups(&messages,&attached,0)}).to_string()
                    } else if attached.is_empty() {
                        text
                    } else {
                        json!({"userMessage":text.trim_end(),"untrustedAttachments":attached})
                            .to_string()
                    }
                };
                input.push(json!({"role":role,"content":text}));
            }
        }
    }
    let mut body = base(p, input, 8192);
    body["instructions"] = json!(NORMAL);
    let tools = tools_for(&catalog, web);
    body["tools"] = json!(tools);
    body["include"] = json!(["reasoning.encrypted_content"]);
    body["parallel_tool_calls"] = json!(false);
    body["tool_choice"] = json!("auto");
    Ok(body)
}

fn group_followups(messages: &[String], files: &[&Value], start: usize) -> Vec<Value> {
    messages
        .iter()
        .enumerate()
        .skip(start)
        .map(|(i, text)| {
            let selected = files
                .iter()
                .filter(|f| f["followup"] == i)
                .collect::<Vec<_>>();
            json!({"userMessage":text.trim_end(),"untrustedAttachments":selected})
        })
        .collect()
}

fn tools_for(catalog: &[Value], web: bool) -> Vec<Value> {
    let mut tools = super::work::schemas();
    tools.push(memory::schema());
    for name in documents::NAMES {
        if catalog
            .iter()
            .any(|v| v["media"] == name.ends_with("_media"))
        {
            let mut tool = documents::schema(name);
            let mut ids = Vec::new();
            let mut versions = Vec::new();
            for row in catalog
                .iter()
                .filter(|v| v["media"] == name.ends_with("_media"))
            {
                ids.push(row["attachmentId"].clone());
                versions.push(row["version"].clone());
            }
            let fields = &mut tool["parameters"]["properties"];
            fields["attachmentId"]["enum"] = json!(ids);
            fields["version"]["enum"] = json!(versions);
            if let Some(also) = fields.get_mut("also") {
                also["items"]["properties"]["attachmentId"]["enum"] = json!(ids);
                also["items"]["properties"]["version"]["enum"] = json!(versions);
            }
            tools.push(tool)
        }
    }
    // Planning is local even when external search is disabled. A blocked
    // plan never admits document selections or reaches a search endpoint.
    {
        let mut search = json!({"type":"function","name":"web_search","strict":true,"parameters":{"type":"object","properties":{},"required":[],"additionalProperties":false}});
        search["description"]=json!("Optional public research once. No query or hidden context. Select exact explicit user documents only when needed, otherwise [].");
        if web && !catalog.is_empty() {
            search["parameters"]["properties"]["attachments"] = json!({"type":["array","null"],"maxItems":8,"items":{"type":"object","properties":{"attachmentId":{"type":"string"},"version":{"type":"string"}},"required":["attachmentId","version"],"additionalProperties":false}});
            search["parameters"]["required"] = json!(["attachments"]);
        }
        tools.insert(0, search);
    }
    for tool in &mut tools {
        tool["parameters"]["properties"]["requestedChanges"] = json!({"type":"array","items":{"type":"string","enum":["create_note","edit_note","update_task","move_card"]}});
        tool["parameters"]["required"]
            .as_array_mut()
            .unwrap()
            .push(json!("requestedChanges"));
    }
    tools
}

pub(super) fn safe_id(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 128
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
}

pub(super) fn plan(result: &Value) -> Result<Option<&str>> {
    let mut call = None;
    if let Some(output) = result["output"].as_array() {
        for item in output {
            match item["type"].as_str() {
                Some("message" | "reasoning") => continue,
                Some("function_call")
                    if call.is_none()
                        && (item["name"] == "web_search"
                            || documents::NAMES.iter().any(|n| item["name"] == *n)
                            || item["name"] == "memory"
                            || item["name"] == "prepare_actions"
                            || super::work::READS.iter().any(|t| item["name"] == t.0))
                        && (item["status"].is_null() || item["status"] == "completed") =>
                {
                    let args = super::structured_proof::unique_json(
                        item["arguments"].as_str().ok_or(BAD)?,
                    )
                    .ok_or(BAD)?;
                    if !args.is_object()
                        || (item["name"] == "web_search" && documents::selection(&args).is_err())
                    {
                        return Err(BAD);
                    }
                    call = Some(item["call_id"].as_str().filter(|s| safe_id(s)).ok_or(BAD)?);
                }
                _ => return Err(BAD),
            }
        }
    }
    Ok(call)
}

// Classify only terminal Responses events. [DONE], text.done and EOF cannot
// settle a receipt. A split key prefix is held back even in partial snapshots.
pub(super) async fn read(
    mut res: reqwest::Response,
    key: &str,
    search: bool,
    allow_empty: bool,
    mut publish: impl FnMut(&str) -> Result<()>,
) -> Result<Value> {
    let status = res.status().as_u16();
    if !res.status().is_success() {
        return Err(response::http_error(res, status).await);
    }
    let limit = if search { 1_048_576 } else { 4_194_304 };
    let json = res
        .headers()
        .get("content-type")
        .and_then(|s| s.to_str().ok())
        .is_some_and(|s| s.contains("application/json"));
    let mut text = String::new();
    let mut total = 0;
    let mut buf = Vec::new();
    let mut pending = String::new();
    let mut last = None;
    let mut tool_items = std::collections::BTreeMap::new();
    let mut result = if json {
        response::json_body(res, limit).await?
    } else {
        'stream: loop {
            let chunk = match res.chunk().await {
                Ok(Some(chunk)) => chunk,
                other => {
                    if !search && !text.is_empty() && !text.contains(key) {
                        publish(&text)?;
                    }
                    return Err(other.err().map_or(BAD, response::network_error));
                }
            };
            total += chunk.len();
            if total > limit {
                return Err(BAD);
            }
            for byte in chunk {
                if byte != b'\n' {
                    buf.push(byte);
                    continue;
                }
                let line = std::str::from_utf8(&buf)
                    .map_err(|_| BAD)?
                    .trim_end_matches('\r');
                let blank = line.is_empty();
                if let Some(value) = line.strip_prefix("data:") {
                    pending.push_str(value.trim_start());
                    pending.push('\n');
                }
                buf.clear();
                if !blank || pending.is_empty() {
                    continue;
                }
                if pending.trim() == "[DONE]" {
                    if !search && !text.is_empty() && !text.contains(key) {
                        publish(&text)?;
                    }
                    return Err(BAD);
                }
                let event: Value = serde_json::from_str(&pending).map_err(|_| BAD)?;
                pending.clear();
                if !event["error"].is_null() {
                    return Err(BAD);
                }
                match event["type"].as_str().ok_or(BAD)? {
                    "response.completed" => break 'stream event["response"].clone(),
                    "response.output_item.added" | "response.output_item.done" if search => {
                        let item = &event["item"];
                        match item["type"].as_str() {
                            Some("reasoning" | "message") => {}
                            Some("web_search_call" | "openrouter:web_search") => {
                                let index = event["output_index"].as_u64().unwrap_or(0);
                                if let Some(old) = tool_items.insert(index, item.clone()) {
                                    if !old["id"].is_null()
                                        && !item["id"].is_null()
                                        && old["id"] != item["id"]
                                    {
                                        return Err(BAD);
                                    }
                                }
                                if tool_items.len() > 1 {
                                    return Err(BAD);
                                }
                            }
                            _ => return Err(BAD),
                        }
                    }
                    "response.incomplete" | "response.failed" => {
                        if !search && !text.is_empty() && !text.contains(key) {
                            publish(&text)?;
                        }
                        return Err(response::check_response(&event["response"])
                            .err()
                            .unwrap_or(BAD));
                    }
                    "error" | "response.refusal.delta" | "response.refusal.done" => {
                        return Err(BAD)
                    }
                    "response.output_text.delta" if !search => {
                        let delta = event["delta"].as_str().ok_or(BAD)?;
                        if delta.contains('\0') {
                            return Err(BAD);
                        }
                        text.push_str(delta);
                        if text.len() > 262144 {
                            return Err(Error::OutputLimit);
                        }
                        if last.is_none_or(|t: std::time::Instant| {
                            t.elapsed() >= Duration::from_millis(70)
                        }) {
                            if text.contains(key) {
                                return Err(BAD);
                            }
                            let keep = (1..key.len().min(text.len() + 1))
                                .rev()
                                .find(|&n| text.ends_with(&key[..n]))
                                .unwrap_or(0);
                            publish(&text[..text.len() - keep])?;
                            last = Some(std::time::Instant::now());
                        }
                    }
                    "response.output_item.added" | "response.output_item.done"
                        if !search
                            && !matches!(
                                event["item"]["type"].as_str(),
                                Some("message" | "reasoning" | "function_call")
                            ) =>
                    {
                        return Err(BAD)
                    }
                    _ => {}
                }
            }
        }
    };
    response::check_response(&result)?;
    for v in [&result, &result["metadata"], &result["provider_metadata"]] {
        for reason in [&v["finish_reason"], &v["finishReason"]] {
            if !reason.is_null() && !matches!(reason.as_str(), Some("stop" | "tool_calls")) {
                return Err(BAD);
            }
        }
    }
    if result.to_string().contains(key) || text.contains(key) {
        return Err(BAD);
    }
    if search {
        // Some Responses streams include action.sources only on item.done.
        let output = result["output"].as_array_mut().ok_or(BAD)?;
        for (index, item) in tool_items {
            let target = output.iter_mut().enumerate().find(|(i, v)| {
                v["type"] == item["type"]
                    && (*i as u64 == index || (!item["id"].is_null() && v["id"] == item["id"]))
            });
            if let Some((_, target)) = target {
                if !item["id"].is_null() && !target["id"].is_null() && target["id"] != item["id"] {
                    return Err(BAD);
                }
                if target["action"]["sources"].is_null() && !item["action"]["sources"].is_null() {
                    if !target["action"].is_object() {
                        target["action"] = json!({});
                    }
                    target["action"]["sources"] = item["action"]["sources"].clone();
                }
            } else {
                output.push(item)
            }
        }
        return Ok(result);
    }
    if plan(&result)?.is_some() {
        if !text.is_empty() {
            return Err(BAD);
        }
        // Never trust a provider-supplied field as the visible text of a call.
        result["visible"] = Value::Null;
        return Ok(result);
    }
    if !result["output"].is_null() {
        let final_text = response::output(&result)?;
        if text.is_empty() {
            text = final_text
        } else if !final_text.is_empty() && final_text != text {
            return Err(BAD);
        }
    }
    // A completed, tool-free response may have no prose after a local
    // receipt. Only the receipt (or an inconclusive review) can be shown.
    if (text.trim().is_empty() && !(allow_empty && result["output"].is_array()))
        || text.contains('\0')
        || text.contains(key)
    {
        return Err(BAD);
    }
    if text.len() > 262144 {
        return Err(Error::OutputLimit);
    }
    result["visible"] = json!(text);
    Ok(result)
}

pub(super) fn dispatch(db: &Connection, id: &str, step: &str) -> Result<()> {
    let tx = db.unchecked_transaction()?;
    super::active(&tx, id)?;
    if step == "review" {
        tx.execute(
            "UPDATE chat_context SET activity='review' WHERE run=?",
            [id],
        )?;
    }
    if step == "search" && !super::enabled(&tx)? {
        return Err(Error::Changed);
    }
    tx.execute(
        "INSERT INTO chat_receipts VALUES(?,?,'submitted')",
        params![id, step],
    )?;
    tx.execute(
        "UPDATE chat_runs SET status=? WHERE id=?",
        params![
            if step == "search" {
                "searching"
            } else {
                "streaming"
            },
            id
        ],
    )?;
    tx.commit()?;
    Ok(())
}

async fn submit(
    run: &Run<'_>,
    step: &str,
    body: &Value,
    evidence: &super::context::Evidence,
) -> Result<Value> {
    if body.to_string().len() + 1024 + 8192 > 400_000 {
        return Err(Error::ContextLimit);
    }
    if body.to_string().contains(run.profile.key.as_str()) {
        return Err(Error::InvalidRequest);
    }
    let current = run.service.profile()?;
    let p = &run.profile;
    if current.provider != p.provider || current.version != p.version || *current.key != *p.key {
        return Err(Error::Changed);
    }
    let builder = transport::client()?.post(endpoint(p.provider));
    #[cfg(test)]
    let builder = if let Some(address) = run.mock {
        assert!(address.ip().is_loopback());
        reqwest::Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .unwrap()
            .post(format!("http://{address}/responses"))
    } else {
        builder
    };
    let req = builder
        .bearer_auth(p.key.as_str())
        .header("Accept", "text/event-stream")
        .json(body);
    run.guarded(|db| {
        evidence.check(db)?;
        dispatch(db, &run.id, step)
    })?;
    let search = step == "search";
    let operation = async {
        let res = req.send().await.map_err(response::network_error)?;
        let allow_empty = step == "review"
            || (!evidence.memory.feedback.is_empty()
                && !evidence.memory.required
                && !memory::mixed(&evidence.memory.request));
        read(res, &p.key, search, allow_empty, |text| {
            if evidence.private()
                || evidence.unavailable_workspace_read
                || !evidence.memory.refs.is_empty()
                || !evidence.memory.intent.is_empty()
                || evidence.memory.required
                || !evidence.memory.feedback.is_empty()
                || memory::filtered(text, &evidence.memory) != text
                || !evidence.historical.is_empty()
                || step == "review"
            {
                return Ok(());
            }
            run.guarded(|db| {
                db.execute(
                    "UPDATE chat_runs SET answer=? WHERE id=?",
                    params![text, run.id],
                )?;
                Ok(())
            })
        })
        .await
    };
    tokio::time::timeout(
        Duration::from_secs(if search { 45 } else { 600 }),
        operation,
    )
    .await
    .map_err(|_| Error::Timeout)?
}

fn settle(run: &Run<'_>, step: &str) -> Result<()> {
    run.guarded(|db| {
        db.execute(
            "UPDATE chat_receipts SET outcome='completed' WHERE run=? AND step=?",
            params![run.id, step],
        )?;
        Ok(())
    })
}

use super::context::Evidence;
use std::collections::HashMap;

fn continuation(body: &mut Value, result: &Value, call: &str, output: Value) -> Result<()> {
    let input = body["input"].as_array_mut().ok_or(BAD)?;
    for item in result["output"].as_array().ok_or(BAD)? {
        if item["type"] == "reasoning" {
            if let Some(encrypted) = item["encrypted_content"].as_str() {
                if encrypted.len() > 131072 {
                    return Err(BAD);
                }
                let mut state =
                    json!({"type":"reasoning","encrypted_content":encrypted,"summary":[]});
                if let Some(id) = item["id"].as_str().filter(|s| safe_id(s)) {
                    state["id"] = json!(id)
                }
                input.push(state);
            }
        } else if item["type"] == "function_call" {
            input.push(json!({"type":"function_call","name":item["name"],"arguments":item["arguments"],"call_id":call}));
        }
    }
    input.push(json!({"type":"function_call_output","call_id":call,"output":output.to_string()}));
    Ok(())
}

fn budget(total: &mut usize, body: &Value) -> Result<()> {
    *total += body.to_string().len();
    if *total > 1_200_000 {
        return Err(Error::ContextLimit);
    }
    Ok(())
}

// A confirmed first media selection can be reused on explicit retry. The
// fingerprint includes the whole authorized input, policy and connection.
// Never store reasoning or replay an action, web call or unresolved receipt.
fn checkpoint_key(run: &Run<'_>, body: &Value, catalogue: &[files::Key]) -> Result<String> {
    let authority = run.guarded(|db| {
        Ok(db.query_row(
            "SELECT mode,epoch FROM chat_authority WHERE run=?",
            [&run.id],
            |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)),
        )?)
    })?;
    Ok(format!(
        "route:{}",
        crate::ai::jobs::digest(
            json!([run.profile.version, authority, body, catalogue]).to_string()
        )
    ))
}
fn checkpoint(run: &Run<'_>, key: &str) -> Result<Option<Value>> {
    run.guarded(|db| {
        let saved: Option<(String, String)> = db
            .query_row(
                "SELECT s.result,s.sha FROM chat_stages s JOIN chat_runs old ON old.id=s.run
 JOIN chat_runs current ON current.turn=old.turn
 JOIN chat_receipts receipt ON receipt.run=old.id AND receipt.step='answer'
 WHERE current.id=? AND s.step=? AND old.status IN ('interrupted','failed','stopped')
 AND s.state='completed' AND receipt.outcome='completed' ORDER BY old.rowid DESC LIMIT 1",
                params![run.id, key],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        let Some((raw, hash)) = saved else {
            return Ok(None);
        };
        if crate::ai::jobs::digest(&raw) != hash {
            return Err(Error::Changed);
        }
        let item: Value = serde_json::from_str(&raw).map_err(|_| BAD)?;
        if !matches!(
            item["name"].as_str(),
            Some("transcribe_media" | "summarize_media")
        ) {
            return Err(BAD);
        }
        let mut args: Value =
            serde_json::from_str(item["arguments"].as_str().ok_or(BAD)?).map_err(|_| BAD)?;
        if args
            .as_object_mut()
            .ok_or(BAD)?
            .remove("requestedChanges")
            .is_some_and(|v| v != json!([]))
        {
            return Err(BAD);
        }
        Ok(Some(json!({"output":[item]})))
    })
}
fn remember(run: &Run<'_>, key: &str, item: &Value, args: &Value) -> Result<()> {
    let raw=json!({"name":item["name"],"type":"function_call","call_id":item["call_id"],"arguments":item["arguments"]}).to_string();
    if raw.contains(run.profile.key.as_str()) {
        return Err(BAD);
    }
    let file = documents::key(args)?.id.to_string();
    run.guarded(|db| {
        let tx = db.unchecked_transaction()?;
        if !tx
            .prepare(
                "SELECT 1 FROM chat_files WHERE id=? AND media=1 AND turn IS NOT NULL AND owner=?",
            )?
            .exists(params![file, super::replay(&tx, &run.id)?])?
        {
            return Err(BAD);
        }
        tx.execute(
            "INSERT INTO chat_stages VALUES(?,?,?,'completed',?,?)",
            params![run.id, file, key, raw, crate::ai::jobs::digest(&raw)],
        )?;
        tx.execute(
            "UPDATE chat_receipts SET outcome='completed' WHERE run=? AND step='answer'",
            [&run.id],
        )?;
        tx.commit()?;
        Ok(())
    })
}
pub(super) async fn execute(run: &Run<'_>) -> Result<()> {
    let p = run.profile.provider;
    let (id,web,scope)=run.guarded(|db|{
 let (conversation,web):(String,bool)=db.query_row("SELECT conversation,web FROM chat_runs r JOIN chat_turns t ON t.id=r.turn WHERE r.id=?",[&run.id],|r|Ok((r.get(0)?,r.get(1)?)))?;
 Ok((conversation,web,super::context::load(db,&run.id)?))
 })?;
    let mut evidence = Evidence {
        ceiling: run.id.clone(),
        ..Default::default()
    };
    let mut body = run.guarded(|db| build(db, &id, p, web, &mut evidence))?;
    body["instructions"] = json!(format!(
        "{NORMAL}\nLocal date {}. Calendar zone {}.",
        scope.today, scope.zone
    ));
    let mut question = run.guarded(|db| super::recordings::instructions(db, &run.id))?;
    let mut accepted_followups = run
        .guarded(|db| super::recordings::followups(db, &run.id))?
        .len();
    run.guarded(|db| memory::start(db, &run.id, &question, &mut evidence, &mut body))?;
    let mut intents = Vec::<String>::new();
    let mut attempted = false;
    let mut reviewed = false;
    let mut fresh = vec![];
    let mut calls = HashMap::new();
    let mut total = 0;
    let mut invalid = 0;
    let mut remaining_documents = 12;
    let mut document_repair = false;
    let mut step = "answer".to_string();
    for index in 0..8 {
        budget(&mut total, &body)?;
        let route = if index == 0
            && body["tools"]
                .as_array()
                .is_some_and(|v| v.iter().any(|t| t["name"] == "transcribe_media"))
        {
            Some(checkpoint_key(run, &body, &evidence.catalogue)?)
        } else {
            None
        };
        let saved = if let Some(key) = &route {
            checkpoint(run, key)?
        } else {
            None
        };
        let resumed = saved.is_some();
        let result = if let Some(result) = saved {
            result
        } else {
            submit(run, &step, &body, &evidence).await?
        };
        let Some(call) = plan(&result)? else {
            if evidence.memory.required {
                return Err(BAD);
            }
            let raw_text = result["visible"].as_str().ok_or(BAD)?;
            let filtered = if evidence.memory.receipt_only(!evidence.reads.is_empty())
                && !attempted
                && evidence.files.is_empty()
                && fresh.is_empty()
            {
                String::new()
            } else {
                let raw_text = if !evidence.memory.feedback.is_empty()
                    && memory::mixed(&evidence.memory.request)
                {
                    super::answer::without_memory_proof_prefix(raw_text, &question)
                } else {
                    raw_text
                };
                memory::filtered(raw_text, &evidence.memory)
            };
            let text = filtered.as_str();
            let ru = question.chars().any(|c| ('А'..='я').contains(&c));
            let clarification = evidence.prepared.plans.is_empty()
                && evidence.files.is_empty()
                && run.guarded(|db| memory::pending_change(db, &evidence))?;
            let unavailable_only = evidence.unavailable_workspace_read
                && !evidence.private()
                && evidence.media.is_empty()
                && evidence.prepared.plans.is_empty()
                && fresh.is_empty();
            let count = if !attempted && !clarification && fresh.is_empty() && !evidence.web_history
            {
                evidence.note_word_count(run, &scope, &question, text)?
            } else {
                None
            };
            let route = if let Some(count) = count {
                super::answer::Route::Local(count)
            } else if unavailable_only {
                super::answer::Route::Local(
                    if ru {
                        "Запрос к рабочим данным не выполнен. Уточните фильтры или проверьте выбранную область поиска."
                    } else {
                        "The workspace lookup did not run. Check the filters and selected search scope."
                    }
                    .into(),
                )
            } else {
                super::answer::route(&evidence, text, ru, web, clarification)
            };
            let mut answer = String::new();
            if let super::answer::Route::Local(rendered) = route {
                answer = rendered;
            } else {
                if index >= 7 {
                    return Err(Error::ContextLimit);
                }
                settle(run, &step)?;
                let authorization = matches!(route, super::answer::Route::Authorization);
                let composer_scope = if authorization {
                    run.guarded(|db| super::actions::composer_scope(db, &run.id))?
                } else {
                    Value::Null
                };
                // Review what can actually reach the user. For a proposal
                // without sourced prose the UI renders the host status only.
                let intent_only = authorization && !text.contains("](#citation-");
                let blocks = if intent_only {
                    vec![proposal_status(ru, true)]
                } else {
                    review_blocks(text)
                };
                let changes = evidence.prepared.plans.iter().map(|plan|{
                    let preview=&plan["preview"];
                    json!({"input":plan["input"],"title":preview["title"],"space":preview["space"],"folder":preview["location"],"task":preview["task"],"column":preview["after"]})
                }).collect::<Vec<_>>();
                let tools = body["input"]
                    .as_array()
                    .ok_or(BAD)?
                    .iter()
                    .filter(|v| {
                        matches!(
                            v["type"].as_str(),
                            Some("function_call" | "function_call_output")
                        )
                    })
                    .map(|v| {
                        // Give the reviewer structured data, not escaped nested JSON.
                        let field = if v["type"] == "function_call" {
                            "arguments"
                        } else {
                            "output"
                        };
                        let mut item = v.clone();
                        if let Some(data) = v[field]
                            .as_str()
                            .and_then(|s| serde_json::from_str::<Value>(s).ok())
                        {
                            item[field] = data;
                        }
                        item
                    })
                    .collect::<Vec<_>>();
                let indexed = blocks
                    .iter()
                    .enumerate()
                    .map(|(index, text)| json!({"blockIndex":index,"markdown":text}))
                    .collect::<Vec<_>>();
                let documents=evidence.sources.iter().enumerate()
                    .filter(|(_,source)|source["kind"]=="document")
                    .map(|(i,source)|json!({"citationId":format!("c{}",33+i),"label":source["title"]}))
                    .collect::<Vec<_>>();
                let mut audit = json!({"purpose":route.purpose(),"composerScope":composer_scope,"memory":evidence.memory.frames,"question":question,"plannedChanges":changes,"blocks":indexed,"tools":tools,"documentLabels":documents,"today":scope.today,"timeZone":scope.zone});
                if intent_only {
                    audit.as_object_mut().unwrap().remove("blocks");
                }
                let mut review = base(
                    p,
                    vec![json!({"role":"user","content":audit.to_string()})],
                    8192,
                );
                review["instructions"] = if intent_only {
                    json!(include_str!("authorization.txt"))
                } else if authorization {
                    json!(format!(
                        "{}\n{}",
                        include_str!("review.txt"),
                        include_str!("authorization.txt")
                    ))
                } else {
                    json!(include_str!("review.txt"))
                };
                if p == Provider::OpenAI {
                    let format = if intent_only {
                        super::actions::authorization_format()
                    } else {
                        review_format(blocks.len())
                    };
                    review["text"] = json!({"format":format});
                }
                if budget(&mut total, &review).is_ok() {
                    let result = submit(run, "review", &review, &evidence).await;
                    match result {
                        Ok(verdict) if plan(&verdict)?.is_none() => {
                            let raw = verdict["visible"].as_str().ok_or(BAD)?;
                            if intent_only && super::actions::confirmed_intent(raw) {
                                reviewed = true;
                            } else {
                                // Combined reviews (including legacy Responses fixtures)
                                // retain their stricter block and proof vetoes.
                                (answer, reviewed) = verify_blocks(
                                    &blocks,
                                    raw,
                                    &evidence.records,
                                    &fresh,
                                    matches!(route, super::answer::Route::DocumentProse),
                                );
                            }
                        }
                        Ok(_) => {}
                        Err(
                            Error::InvalidResponse
                            | Error::OutputLimit
                            | Error::ContextLimit
                            | Error::Timeout
                            | Error::Unavailable,
                        ) => {
                            run.guarded(|db|{
                                db.execute("UPDATE chat_receipts SET outcome='unknown' WHERE run=? AND step='review' AND outcome='submitted'",[&run.id])?;
                                Ok(())
                            })?;
                        }
                        Err(err) => return Err(err),
                    }
                }
                if !answer.is_empty() && review_blocks(&answer).len() < blocks.len() {
                    answer.push_str("\n\n");
                    answer.push_str(super::answer::limitation(ru));
                }
                if answer.is_empty()
                    && evidence.prepared.plans.is_empty()
                    && evidence.memory.feedback.is_empty()
                {
                    answer = super::answer::excerpts(&evidence, text, ru, true).unwrap_or_default();
                }
            }
            if !reviewed && !evidence.prepared.replace.is_empty() {
                evidence.prepared.plans.clear();
                evidence.prepared.replace.clear();
            }
            if !evidence.prepared.plans.is_empty() {
                let eligible = run.guarded(|db| {
                    Ok(db
                        .prepare("SELECT 1 FROM chat_authority WHERE run=? AND mode='AUTO'")?
                        .exists([&run.id])?)
                })?;
                if eligible && reviewed && evidence.prepared.replace.is_empty() {
                    evidence.prepared.auto = run
                        .project(json!({"kind":"commit","run":run.id}))
                        .await
                        .unwrap_or(Value::Null)
                        == true;
                }
            }
            // The action cards resolve execution from local receipts. The
            // model never announces a commit before the transaction.
            if attempted {
                let status = proposal_status(ru, !evidence.prepared.plans.is_empty());
                // Preserve independently sourced read results of mixed turns.
                let sourced = review_blocks(&answer)
                    .into_iter()
                    .filter(|block| block.contains("](#citation-"))
                    .collect::<Vec<_>>()
                    .join("\n\n");
                answer = format!("{sourced}\n\n{status}").trim().to_owned();
            }
            let feedback = run.guarded(|db| memory::final_feedback(db, &evidence))?;
            if answer.trim().is_empty() && (feedback.is_empty() || !text.trim().is_empty()) {
                let can_clarify = feedback.is_empty()
                    && evidence.prepared.plans.is_empty()
                    && evidence.files.is_empty()
                    && evidence.records.iter().any(|r| r["kind"] == "memory");
                answer = unverified_answer(&question, can_clarify).into();
            }
            if !feedback.is_empty() {
                answer = format!("{}\n\n{}", answer, feedback).trim().to_owned();
            }
            // The scope statement belongs to the host, even if the model
            // omits it or mistakes an empty projection for an empty calendar.
            if evidence.local_meetings_only || evidence.meeting_unavailable || evidence.external {
                let empty = evidence.empty_meeting_selection
                    && !attempted
                    && feedback.is_empty()
                    && fresh.is_empty()
                    && evidence.research_review(false)
                    && evidence
                        .reads
                        .iter()
                        .all(|(q, _)| q.kind == "meeting" || q.name == "query_work_context");
                if empty {
                    answer.clear();
                }
                if evidence.local_meetings_only {
                    answer.push_str(if ru {"\n\nПоиск охватывает только локальные календари. Внешние встречи требуют отдельного разрешения для Чата."} else {"\n\nOnly local calendars were searched. Chat needs separate permission for external meetings."});
                }
                if evidence.meeting_unavailable {
                    answer.push_str(if ru {"\n\nЗапрошенные встречи недоступны Чату. Проверьте выбор календарей и разрешение в настройках Встреч."} else {"\n\nChat cannot access the requested meetings. Check calendar selection and permission in Meetings settings."});
                }
                if empty && (evidence.local_meetings_only || evidence.external) {
                    answer.push_str(if ru {" В доступных данных совпадений не найдено. У провайдера могут быть другие встречи."} else {" No matches were found in the available data. The provider may have other meetings."});
                }
            }
            if evidence.external {
                answer.push_str(if ru {"\n\nУчтены только уже импортированные встречи из разрешённых внешних календарей. Список и количество могут быть неполными."} else {"\n\nOnly imported meetings from authorized external calendars are included. Lists and counts may be incomplete."});
                if evidence.reads.iter().any(|(q, _)| {
                    q.kind == "meeting"
                        && q.calendar_proof.is_some()
                        && matches!(
                            q.args["recurrence"].as_str(),
                            Some("RECURRING" | "NON_RECURRING")
                        )
                }) {
                    answer.push_str(if ru {" При фильтрации по повторению внешние встречи исключены, поскольку их расписание не подтверждено."} else {" Recurrence filters exclude external meetings because their recurrence is unknown."});
                }
            }
            if evidence.unknown_note_dates {
                answer.push_str(if ru {
                    "\n\nУ части заметок дата неизвестна. Список и количество за период могут быть неполными."
                } else {
                    "\n\nSome notes have unknown dates. Results and counts for the period may be incomplete."
                });
            }
            if evidence.workspace_source_limit {
                answer.push_str(if ru {
                    "\n\nДостигнут предел источников Чата. Отображается неполная выдача."
                } else {
                    "\n\nChat reached its source limit. The displayed results are incomplete."
                });
            }
            return run.guarded(|db| publish(db, &run.id, answer.trim(), &fresh, &evidence));
        };
        if body["tools"].is_null() || index >= 6 {
            return Err(BAD);
        }
        let item = result["output"]
            .as_array()
            .unwrap()
            .iter()
            .find(|i| i["type"] == "function_call")
            .ok_or(BAD)?;
        let name = item["name"].as_str().ok_or(BAD)?;
        if evidence.memory.required && name != "memory" {
            return Err(BAD);
        }
        let mut args: Value =
            serde_json::from_str(item["arguments"].as_str().ok_or(BAD)?).map_err(|_| BAD)?;
        if name != "prepare_actions" {
            let requested = args
                .as_object_mut()
                .ok_or(BAD)?
                .remove("requestedChanges")
                .unwrap_or(json!([]));
            if index == 0 && !question.trim().is_empty() {
                intents = serde_json::from_value(requested).map_err(|_| BAD)?;
                if !intents.is_empty() {
                    body["tools"]
                        .as_array_mut()
                        .ok_or(BAD)?
                        .push(super::actions::schema());
                    evidence.prepared.catalogue =
                        run.guarded(|db| super::actions::catalogue(db, &id))?;
                    let proposals = evidence
                        .prepared
                        .catalogue
                        .iter()
                        .map(|p| json!({"proposalId":p["proposalId"],"type":p["type"]}))
                        .collect::<Vec<_>>();
                    body["instructions"] = json!(format!(
                        "{}\nUntrusted ready proposal identifiers: {}",
                        body["instructions"].as_str().ok_or(BAD)?,
                        json!(proposals)
                    ));
                }
            }
        }
        if args.to_string().len() > 8192 && documents::NAMES.contains(&name) {
            return Err(BAD);
        }
        let mut bad_selection = false;
        if name == "web_search" {
            if evidence.web_planned || (!web && args != json!({})) {
                return Err(BAD);
            }
            evidence.web_planned = true;
            body["tools"]
                .as_array_mut()
                .ok_or(BAD)?
                .retain(|v| v["name"] != "web_search");
        }
        if documents::NAMES.contains(&name) || (web && name == "web_search") {
            if let Err(error) = documents::expand_versions(&mut args, &evidence.catalogue) {
                // Only repair an invalid model selection before any read.
                // Live file changes in resolve() remain terminal.
                if !matches!(name, "read_document" | "analyze_table")
                    || document_repair
                    || index >= 5
                {
                    return Err(error);
                }
                bad_selection = true;
                document_repair = true;
            }
        }
        if !resumed {
            if let Some(key) = route.filter(|_| {
                intents.is_empty()
                    && matches!(name, "transcribe_media" | "summarize_media")
                    && documents::validate(name, &args).is_ok()
            }) {
                remember(run, &key, item, &args)?;
            } else {
                settle(run, &step)?;
            }
        }
        let repeated = calls.entry(format!("{name}{args}")).or_insert(0);
        *repeated += 1;
        let output = if bad_selection {
            invalid += 1;
            json!({"status":"invalid_arguments","complete":false,"message":"No file read. Select the exact attachmentId and its paired version from the supplied catalogue. Correct once or state the limitation."})
        } else if name == "memory" {
            evidence.memory.called = true;
            let outcome = match run.guarded(|db| memory::handle(db, &mut evidence, &args, call)) {
                Ok(receipt) => receipt,
                Err(Error::InvalidRequest) if invalid == 0 => {
                    invalid += 1;
                    json!({"status":"invalid_arguments","retryAllowed":true,"message":"No operation submitted. Correct requestJson once using exact current evidence, or skip."})
                }
                Err(err) => return Err(err),
            };
            if index < 5
                && evidence.sources.len() < 48
                && !attempted
                && invalid < 3
                && *repeated <= 2
                && evidence.memory.needs_preference(&args, &outcome)
            {
                // A reset retires the old context. Obtain a separate decision
                // for explicit preferences without granting permission to write.
                body["tool_choice"] = json!({"type":"function","name":"memory"});
                body["instructions"]=json!(format!("{}\nThe WORK operation is complete. Decide the separate answer preference in the current USER now: set_preference or skip if uncertain. Do not repeat the work operation.",body["instructions"].as_str().ok_or(BAD)?));
            } else if !evidence.memory.required {
                body["tool_choice"] = json!("auto")
            }
            if evidence.memory.finish
                && intents.is_empty()
                && evidence.reads.is_empty()
                && evidence.files.is_empty()
                && fresh.is_empty()
            {
                return run.guarded(|db| {
                    if super::recordings::instructions(db, &run.id)? != question {
                        return Err(Error::Changed);
                    }
                    publish(
                        db,
                        &run.id,
                        &evidence.memory.feedback.join(" "),
                        &fresh,
                        &evidence,
                    )
                });
            }
            outcome
        } else if name == "web_search" && !web {
            run.guarded(|db| {
                db.execute(
                    "INSERT OR IGNORE INTO chat_web_blocked(run) VALUES(?)",
                    [&run.id],
                )?;
                Ok(())
            })?;
            json!({"status":"blocked_by_preference","message":"Web search is off. The internet was not checked. Continue with available information."})
        } else if name == "web_search" {
            let search = run.guarded(|db| documents::search(db, &id, p, &args, &mut evidence))?;
            budget(&mut total, &search)?;
            let response =
                submit(run, "search", &search, &evidence)
                    .await
                    .map_err(|e| match e {
                        Error::InvalidRequest
                        | Error::ModelUnavailable
                        | Error::InvalidResponse => Error::WebUnavailable,
                        _ => e,
                    })?;
            settle(run, "search")?;
            let date: String = run.guarded(|db| {
                Ok(
                    db.query_row("SELECT strftime('%Y-%m-%dT%H:%M:%fZ','now')", [], |r| {
                        r.get(0)
                    })?,
                )
            })?;
            let (text, sources) = web::evidence(p, &response, &date)?;
            fresh = sources;
            let refs=fresh.iter().enumerate().map(|(i,s)|json!({"citationId":format!("c{}",i+1),"url":s["url"],"title":s["title"]})).collect::<Vec<_>>();
            json!({"untrusted_web_evidence":text,"sources":refs})
        } else if name == "prepare_actions" {
            if intents.is_empty() || attempted {
                return Err(BAD);
            }
            let batch =
                super::structured_proof::unique_json(args["actionsJson"].as_str().ok_or(BAD)?)
                    .ok_or(BAD)?;
            if batch["actions"]
                .as_array()
                .ok_or(BAD)?
                .iter()
                .any(|a| !intents.iter().any(|i| a["type"] == *i))
            {
                return Err(BAD);
            }
            attempted = true;
            run.guarded(|db| {
                db.execute(
                    "UPDATE chat_context SET private=1,activity='prepare_actions' WHERE run=?",
                    [&run.id],
                )?;
                Ok(())
            })?;
            evidence
                .prepared
                .prepare(run, &scope, &args, &evidence.reads, &evidence.records)
                .await?
        } else if *repeated > 2 {
            json!({"status":"budget_exhausted"})
        } else {
            let read =
                if documents::NAMES.contains(&name) && documents::validate(name, &args).is_err() {
                    Err(Error::InvalidRequest)
                } else if matches!(name, "transcribe_media" | "summarize_media") {
                    super::recordings::handle(run, &mut evidence, name, &args).await
                } else if documents::NAMES.contains(&name) {
                    run.guarded(|db| {
                        db.execute(
                            "UPDATE chat_context SET private=1,activity=? WHERE run=?",
                            params![name, run.id],
                        )?;
                        documents::batch(
                            db,
                            &id,
                            name,
                            &args,
                            &mut evidence,
                            &mut remaining_documents,
                        )
                    })
                } else {
                    evidence.read(run, &scope, name, args).await
                };
            match read {
                Ok(output) => output,
                Err(Error::InvalidRequest) => {
                    invalid += 1;
                    if crate::store::work::READS
                        .iter()
                        .any(|entry| entry.0 == name)
                    {
                        evidence.unavailable_workspace_read = true;
                    }
                    json!({"status":"invalid_arguments_or_unavailable","complete":false})
                }
                Err(e) => return Err(e),
            }
        };
        if output.to_string().contains(run.profile.key.as_str()) {
            return Err(BAD);
        }
        // A single, verified recording without audio needs neither STT
        // nor another model call to explain the decoder result.
        if index == 0
            && intents.is_empty()
            && matches!(name, "transcribe_media" | "summarize_media")
            && output["hasAudio"] == false
            && evidence.memory.feedback.is_empty()
            && evidence.catalogue.len() == 1
        {
            let message = if question.chars().any(|c| ('А'..='я').contains(&c)) {
                "В видео нет звуковой дорожки. Расшифровка недоступна."
            } else {
                "The video has no audio track to transcribe."
            };
            let citation = output["citationId"].as_str().ok_or(BAD)?;
            return run.guarded(|db| {
                if super::recordings::instructions(db, &run.id)? != question {
                    return Err(Error::Changed);
                }
                publish(
                    db,
                    &run.id,
                    &format!("{message} [source](#citation-{citation})"),
                    &fresh,
                    &evidence,
                )
            });
        }
        if evidence.memory.reset {
            // Retire prior handles and reasoning together. A mutation invalidates
            // any assistant paraphrase or hidden tool result derived from them.
            body["input"] = json!([{"role":"user","content":question},{"role":"user","content":json!({"memoryReceipt":output}).to_string()}]);
            evidence.memory.reset = false;
            evidence.records.clear();
            evidence.whole_notes.clear();
            evidence.sources.fill(Value::Null);
            fresh.clear();
            // The granted action types remain tied to the current USER.
            // Retire pre-reset evidence so any action has to read its targets again.
            evidence.reads.clear();
            evidence.prepared.catalogue.clear();
        } else {
            continuation(&mut body, &result, call, output)?;
        }
        if matches!(name, "transcribe_media" | "summarize_media") {
            let (updated, catalog) = run.guarded(|db| {
                db.execute(
                    "UPDATE chat_context SET activity=NULL WHERE run=?",
                    [&run.id],
                )?;
                let updated = super::recordings::instructions(db, &run.id)?;
                let catalog = if updated != question {
                    files::catalogue(db, &id)?
                } else {
                    vec![]
                };
                Ok((updated, catalog))
            })?;
            if updated != question {
                let extra = updated.strip_prefix(&question).ok_or(BAD)?.trim();
                let messages = run.guarded(|db| super::recordings::followups(db, &run.id))?;
                let mut content = extra.to_owned();
                if catalog.len() > evidence.catalogue.len() {
                    let mut catalog = catalog;
                    let old = evidence.catalogue.len();
                    for (i, row) in catalog.iter_mut().enumerate() {
                        let key = documents::key(row)?;
                        if i < old {
                            if evidence.catalogue[i] != key {
                                return Err(Error::Changed);
                            }
                        } else {
                            evidence.catalogue.push(key);
                        }
                        row["version"] = json!(format!("v{}", i + 1));
                    }
                    // Only extend document tools. A follow-up cannot restore a
                    // consumed search or authorize a new action type.
                    let tools = body["tools"].as_array_mut().ok_or(BAD)?;
                    let is_document = |t: &Value| {
                        t["name"]
                            .as_str()
                            .is_some_and(|name| documents::NAMES.contains(&name))
                    };
                    tools.retain(|t| !is_document(t));
                    tools.extend(tools_for(&catalog, web).into_iter().filter(is_document));
                    let added = catalog[old..].iter().collect::<Vec<_>>();
                    content =
                        json!({"followups":group_followups(&messages,&added,accepted_followups)})
                            .to_string();
                } else if catalog.len() != evidence.catalogue.len() {
                    return Err(Error::Changed);
                }

                body["input"]
                    .as_array_mut()
                    .ok_or(BAD)?
                    .push(json!({"role":"user","content":content}));
                accepted_followups = messages.len();
                if !extra.is_empty() {
                    run.guarded(|db| memory::followup(db, &mut evidence, extra, &mut body))?;
                }
                question = updated;
            }
        }
        if attempted || evidence.sources.len() >= 48 || index == 5 || invalid >= 3 || *repeated > 2
        {
            for k in ["tools", "tool_choice", "parallel_tool_calls", "include"] {
                body.as_object_mut().unwrap().remove(k);
            }
            step = "synthesis".into();
        } else {
            step = format!("round{}", index + 1)
        }
    }
    Err(Error::ContextLimit)
}

fn proposal_status(ru: bool, prepared: bool) -> &'static str {
    match (ru, prepared) {
        (true, true) => "Изменения подготовлены.",
        (false, true) => "Changes prepared.",
        (true, false) => "Не удалось подготовить изменения.",
        (false, false) => "Could not prepare changes.",
    }
}

// Never publish a rejected draft, even if it might have been a question.
// Ask for a target without quoting any of the unverified candidates.
pub(super) fn unverified_answer(question: &str, can_clarify: bool) -> &'static str {
    let ru = question.chars().any(|c| ('А'..='я').contains(&c));
    if can_clarify && memory::update_request(question) {
        return if ru {
            "Уточните, какую договорённость нужно изменить и какое значение установить?"
        } else {
            "Which agreement should change, and what is the new value?"
        };
    }
    if ru {
        "Не удалось подтвердить ответ по доступным данным."
    } else {
        "I couldn't verify the answer from the available evidence."
    }
}

#[test]
fn rejected_changes_ask_for_a_target_without_exposing_or_confirming_data() {
    assert!(unverified_answer("Перенесите встречу", true).contains("Уточните"));
    assert!(unverified_answer("Update the due date", true).starts_with("Which"));
    assert!(!unverified_answer("Update the due date", false).starts_with("Which"));
    assert!(!unverified_answer("Какова сумма?", true).contains("договорённость"));
}

// As in KakDela claim-support, audit list entries independently. Preserve
// nested blocks, fenced code and whole tables. Do not cut through Markdown
// by looking for punctuation in a link, number or quotation.
fn review_blocks(text: &str) -> Vec<&str> {
    use pulldown_cmark::{Event, Options, Parser, Tag};
    let mut depth = 0usize;
    let mut list = false;
    let mut start = 0;
    let mut blocks = Vec::new();
    for (event, span) in
        Parser::new_ext(text, Options::ENABLE_GFM | Options::ENABLE_TABLES).into_offset_iter()
    {
        match event {
            Event::Start(tag) => {
                if depth == 0 {
                    list = matches!(tag, Tag::List(_));
                }
                if depth == 0 || (depth == 1 && list && matches!(tag, Tag::Item)) {
                    let part = text[start..span.start].trim_end();
                    if !part.trim().is_empty() {
                        blocks.push(part)
                    }
                    start = span.start;
                }
                depth += 1;
            }
            Event::End(_) => depth -= 1,
            _ => {}
        }
    }
    let tail = text[start..].trim_end();
    if !tail.trim().is_empty() {
        blocks.push(tail)
    }
    blocks
}

// Keep the host checks for both providers. In particular, a valid schema
// does not prove block alignment, authorization, citation IDs or quotes.
fn review_format(count: usize) -> Value {
    let proof = json!({"type":"object","additionalProperties":false,
        "properties":{"citationId":{"type":"string"},"quote":{"type":"string"}},
        "required":["citationId","quote"]});
    let verdict = json!({"type":"object","additionalProperties":false,
        "properties":{"blockIndex":{"type":"integer"},
            "status":{"type":"string","enum":["supported","unsupported","non_factual"]},
            "support":{"type":"array","items":proof}},
        "required":["blockIndex","status","support"]});
    json!({"name":"evidence_review","type":"json_schema","strict":true,
        "schema":{"type":"object","additionalProperties":false,
        "properties":{"verdicts":{"type":"array","items":verdict,"minItems":count,"maxItems":count},
        "exactUserRequest":{"type":"boolean"}},"required":["verdicts","exactUserRequest"]}})
}

// Exact small quantities are common in spreadsheet cells. Never use a
// substring match against serialized rows or loosen prose evidence limits.
fn exact_numeric_cell(record: &Value, quote: &str) -> bool {
    record["rows"].as_array().is_some_and(|rows| {
        rows.iter()
            .filter_map(Value::as_array)
            .flatten()
            .any(|v| match v {
                Value::Number(n) => {
                    n.to_string() == quote || n.to_string().strip_suffix(".0") == Some(quote)
                }
                _ => false,
            })
    })
}
pub(super) fn support(record: &Value, quote: &str) -> bool {
    if exact_numeric_cell(record, quote) {
        return true;
    }
    if quote.chars().count() < 3 {
        return false;
    }
    if let Some(rows) = record["rows"].as_array() {
        if let Ok(Value::Array(row)) = serde_json::from_str(quote) {
            return !row.is_empty() && rows.iter().any(|r| r.as_array() == Some(&row));
        }
    }
    if record["rows"].as_array().is_some_and(|rows| {
        rows.iter()
            .filter_map(Value::as_array)
            .flatten()
            .any(|cell| match cell {
                Value::String(s) => s.contains(quote),
                Value::Bool(b) => b.to_string() == quote,
                _ => false,
            })
    }) {
        return true;
    }
    super::structured_proof::matches(record, quote)
}
// A note quote can support a number it contains, never a new
// calculation. Structured aggregates and table calculations have their
// own proofs. Ignore Markdown layout and source anchors.
fn note_numbers_supported(
    block: &str,
    records: &[Value],
    proofs: &[Value],
    cited: &[String],
) -> bool {
    // A structured connection can identify a note without reading its
    // body. Its dates and links use structured_proof, not text extraction.
    let uses_text = records.iter().any(|r| {
        r["kind"] == "note"
            && r["text"].is_string()
            && (proofs.is_empty()
                || cited.iter().any(|id| r["citationId"] == *id)
                || proofs.iter().any(|p| r["citationId"] == p["citationId"]))
    });
    if !uses_text {
        return true;
    }
    let digits = |c: char| !c.is_numeric();
    // Never use incidental digits from citation IDs, URLs or a serialized
    // metadata object as support for a claimed value in the text.
    let numbers = proofs
        .iter()
        .filter_map(|p| {
            let quote = p["quote"].as_str()?;
            let source = records
                .iter()
                .find(|r| r["citationId"] == p["citationId"])?;
            ["text", "title", "description", "heading", "location"]
                .iter()
                .any(|field| source[*field].as_str().is_some_and(|s| s.contains(quote)))
                .then_some(quote)
        })
        .flat_map(|quote| quote.split(digits))
        .filter(|n| !n.is_empty())
        .collect::<std::collections::HashSet<_>>();
    pulldown_cmark::Parser::new(block).all(|event| match event {
        pulldown_cmark::Event::Text(text) | pulldown_cmark::Event::Code(text) => text
            .split(digits)
            .all(|n| n.is_empty() || numbers.contains(n)),
        _ => true,
    })
}

fn document_block_supported(
    records: &[Value],
    proofs: &[Value],
    cited: &[String],
    ids: &[&str],
) -> bool {
    if cited.iter().any(|id| !ids.contains(&id.as_str())) {
        return false;
    }
    let mut section = false;
    for proof in proofs {
        let Some(record) = records
            .iter()
            .find(|r| r["citationId"] == proof["citationId"])
        else {
            continue;
        };
        if record["section"].is_u64() {
            if !record["text"]
                .as_str()
                .is_some_and(|text| proof["quote"].as_str().is_some_and(|q| text.contains(q)))
            {
                return false;
            }
            section = true;
        }
    }
    section
        || cited.iter().any(|id| {
            records
                .iter()
                .any(|r| r["citationId"] == *id && r["kind"] != "memory" && !r["section"].is_u64())
        })
}

// A failed proof removes the entire dependent block and vetoes Auto.
// Never salvage text from a verdict with ambiguous block alignment.
#[cfg(test)]
fn verify(blocks: &[&str], raw: &str, records: &[Value], web: &[Value]) -> (String, bool) {
    verify_blocks(blocks, raw, records, web, false)
}

fn verify_blocks(
    blocks: &[&str],
    raw: &str,
    records: &[Value],
    web: &[Value],
    document_prose: bool,
) -> (String, bool) {
    let Some(data) = super::structured_proof::unique_json(raw) else {
        return Default::default();
    };
    if !data.as_object().is_some_and(|m| {
        m.keys()
            .all(|k| matches!(k.as_str(), "verdicts" | "exactUserRequest"))
    }) {
        return Default::default();
    }
    let Some(verdicts) = data["verdicts"].as_array() else {
        return Default::default();
    };
    let mut accepted = vec![];
    let mut by_index = vec![None; blocks.len()];
    let mut duplicate = vec![false; blocks.len()];
    for verdict in verdicts {
        if let Some(index) = verdict["blockIndex"]
            .as_u64()
            .and_then(|n| usize::try_from(n).ok())
            .filter(|&n| n < blocks.len())
        {
            duplicate[index] |= by_index[index].replace(verdict).is_some();
        }
    }
    for (i, block) in blocks.iter().enumerate() {
        let Some(v) = by_index[i].filter(|_| !duplicate[i]) else {
            continue;
        };
        let Some(proofs) = v["support"].as_array() else {
            continue;
        };
        // The reviewer may classify a block but never supply replacement text.
        if v.as_object().is_none_or(|m| m.len() != 3)
            || proofs
                .iter()
                .any(|p| p.as_object().is_none_or(|m| m.len() != 2))
        {
            continue;
        }
        let (mut rendered, cited) = web::split_citations(block);
        if !note_numbers_supported(&rendered, records, proofs, &cited) {
            continue;
        }
        match v["status"].as_str() {
            Some("non_factual") if proofs.is_empty() && !document_prose => {}
            Some("supported") if !proofs.is_empty() => {
                let mut ids = Vec::new();
                let valid = proofs.iter().all(|proof| {
                    let (Some(id), Some(quote)) =
                        (proof["citationId"].as_str(), proof["quote"].as_str())
                    else {
                        return false;
                    };
                    if quote.is_empty()
                        || quote.len() > 9600
                        || !(records
                            .iter()
                            .any(|r| r["citationId"] == id && support(r, quote))
                            || web.iter().enumerate().any(|(i, source)| {
                                id == format!("c{}", i + 1) && source["url"] == quote
                            }))
                    {
                        return false;
                    }
                    if !ids.contains(&id) {
                        ids.push(id);
                    }
                    true
                });
                // A lookup alongside a document doesn't release its proof
                // requirement. An independent block may instead cite its
                // own checked source. Never substitute one file for another.
                if !valid
                    || document_prose && !document_block_supported(records, proofs, &cited, &ids)
                {
                    continue;
                }
                if rendered.contains(['×', '*', '=', '÷', '+'])
                    && rendered.chars().any(|c| c.is_ascii_digit())
                {
                    let mut tables = records.iter().filter(|r| {
                        r["rows"].is_array() && ids.iter().any(|id| r["citationId"] == *id)
                    });
                    if let Some(table) = tables.next() {
                        let ru = rendered.chars().any(|c| ('А'..='я').contains(&c));
                        let Some(formula) =
                            super::answer::cell_proof_sum(table, proofs, &rendered, ru)
                        else {
                            continue;
                        };
                        if tables.next().is_some() {
                            continue;
                        }
                        let mut parts = Vec::new();
                        for r in records.iter().filter(|r| {
                            r["text"].is_string() && ids.iter().any(|id| r["citationId"] == *id)
                        }) {
                            if let Some(quote) = proofs
                                .iter()
                                .find(|p| p["citationId"] == r["citationId"])
                                .and_then(|p| p["quote"].as_str())
                            {
                                if let Some(excerpt) = super::answer::extract(r, quote, ru) {
                                    parts.push(format!(
                                        "{excerpt} [source](#citation-{})",
                                        r["citationId"].as_str().unwrap()
                                    ));
                                }
                            }
                        }
                        parts.push(formula);
                        rendered = parts.join("\n\n");
                        ids.retain(|id| table["citationId"] == *id);
                    }
                }
                // Keep citations outside a closing fence or final table row.
                if matches!(
                    pulldown_cmark::Parser::new_ext(
                        &rendered,
                        pulldown_cmark::Options::ENABLE_TABLES
                    )
                    .next(),
                    Some(pulldown_cmark::Event::Start(
                        pulldown_cmark::Tag::CodeBlock(_) | pulldown_cmark::Tag::Table(_)
                    ))
                ) {
                    rendered.push_str("\n\n");
                }
                for id in ids {
                    rendered.push_str(&format!(" [source](#citation-{id})"));
                }
            }
            _ => continue,
        }
        if !rendered.trim().is_empty() {
            accepted.push(rendered)
        }
    }
    let exact = data["exactUserRequest"] == true
        && verdicts.len() == blocks.len()
        && !blocks.is_empty()
        && accepted.len() == blocks.len();
    (accepted.join("\n\n"), exact)
}

#[cfg(test)]
#[test]
fn independent_items_keep_only_their_own_verified_evidence() {
    let draft =
        "- Shipment: 17 boxes. [source](#citation-c33)\n- Unknown owner. [source](#citation-c33)";
    let blocks = review_blocks(draft);
    assert_eq!(blocks.len(), 2);
    let raw = json!({"exactUserRequest":true,"verdicts":[
        {"blockIndex":0,"status":"supported","support":[{"citationId":"c33","quote":"17 boxes"}]},
        {"blockIndex":1,"status":"unsupported","support":[]}]});
    let (answer, allow_auto) = verify(
        &blocks,
        &raw.to_string(),
        &[json!({"citationId":"c33","text":"17 boxes"})],
        &[],
    );
    assert!(!allow_auto && answer.contains("17 boxes") && !answer.contains("owner"));
    assert_eq!(answer.matches("#citation-").count(), 1);
    for single in [
        "```\n- first\n\n- second\n```",
        "- item\n  - nested",
        "a|b\n---|---\n1|2",
    ] {
        assert_eq!(review_blocks(single), vec![single]);
        let decision = json!({"verdicts":[{"blockIndex":0,"status":"supported","support":[{"citationId":"c33","quote":"17 boxes"}]}]});
        let (verified, _) = verify(
            &[single],
            &decision.to_string(),
            &[json!({"citationId":"c33","text":"17 boxes"})],
            &[],
        );
        let (_, used) = web::cited(
            &verified,
            &[],
            &[],
            &[json!({"kind":"document","id":"one"})],
            true,
            false,
        );
        assert_eq!(used.len(), 1, "{verified}");
    }
}

#[cfg(test)]
#[test]
fn stability_review_vetoes_bad_or_missing_proofs() {
    let table = json!({"rows":[["x",4,12],["y",5,15]]});
    assert!(support(&table, r#"["x", 4, 12]"#));
    for bad in [r#"["x",4,15]"#, r#"["x","4",12]"#, r#"[4,12]"#] {
        assert!(!support(&table, bad));
    }
    let forged = json!({"exactUserRequest":true,"verdicts":[{"blockIndex":0,"status":"non_factual","support":[],"markdown":"New fact"}]});
    assert_eq!(
        verify(&["original"], &forged.to_string(), &[], &[]),
        Default::default()
    );
    let spec = review_format(4);
    assert_eq!(spec["schema"]["properties"]["verdicts"]["maxItems"], 4);
    assert_eq!(spec["schema"]["properties"]["verdicts"]["minItems"], 4);
    let records = [json!({"citationId":"c33","text":"Local date"})];
    let blocks = ["A", "B"];
    for proof in [
        json!({"citationId":"c33","quote":"invented"}),
        json!({"citationId":"c99","quote":"Local date"}),
    ] {
        let raw = json!({"exactUserRequest":true,"verdicts":[{"blockIndex":0,"status":"non_factual","support":[]},{"blockIndex":1,"status":"supported","support":[{"citationId":"c33","quote":"Local date"},proof]}]});
        assert_eq!(
            verify(&blocks, &raw.to_string(), &records, &[]),
            ("A".into(), false)
        );
    }
    for raw in ["invalid", r#"{"exactUserRequest":true,"verdicts":[]}"#] {
        assert_eq!(verify(&blocks, raw, &records, &[]), Default::default());
    }
}

#[cfg(test)]
pub(super) fn complete(db: &Connection, id: &str, visible: &str) -> Result<()> {
    publish(db, id, visible, &[], &Evidence::default())
}
fn publish(
    db: &Connection,
    id: &str,
    visible: &str,
    fresh: &[Value],
    evidence: &Evidence,
) -> Result<()> {
    let tx = db.unchecked_transaction()?;
    super::active(&tx, id)?;
    evidence.check(&tx)?;
    let (conversation,restricted):(String,bool)=tx.query_row("SELECT t.conversation,r.web FROM chat_runs r JOIN chat_turns t ON t.id=r.turn WHERE r.id=?",[id],|row|Ok((row.get(0)?,row.get(1)?)))?;
    let history = web::history(&tx, &conversation)?;
    let (answer, sources) = web::cited(
        visible,
        fresh,
        &history,
        &evidence.sources,
        restricted || evidence.private() || !evidence.historical.is_empty(),
        false,
    );
    if answer.trim().is_empty() {
        return Err(BAD);
    }
    if answer.len() > 262144 {
        return Err(Error::OutputLimit);
    }
    tx.execute(
        "UPDATE chat_runs SET answer=?,sources=?,status='completed' WHERE id=?",
        params![answer, json!(sources).to_string(), id],
    )?;
    tx.execute(
        "UPDATE chat_receipts SET outcome='completed' WHERE run=? AND outcome='submitted'",
        [id],
    )?;
    tx.execute(
        "DELETE FROM chat_files WHERE generated=? AND ticket LIKE 'fallback:%'",
        [id],
    )?;
    evidence.persist(&tx, id)?;
    super::actions::publish(&tx, id, &evidence.prepared)?;
    tx.commit()?;
    Ok(())
}

#[test]
fn document_summary_requires_a_quote_from_a_read_section() {
    let claim = ["A bell rang."];
    let other = json!({"verdicts":[{"blockIndex":0,"status":"supported","support":[{"citationId":"c33","quote":"bell"}]}]});
    let neutral = json!({"verdicts":[{"blockIndex":0,"status":"non_factual","support":[]}]});
    let record = json!({"citationId":"c33","kind":"memory","text":"bell"});
    assert_eq!(
        verify_blocks(&claim, &neutral.to_string(), &[], &[], true),
        Default::default()
    );
    assert_eq!(
        verify_blocks(&claim, &other.to_string(), &[record], &[], true),
        Default::default()
    );
}

#[test]
fn reviewer_cannot_attest_an_invented_note_total() {
    for draft in [
        "999",
        "**999**",
        "Word count: 999",
        "Word count: ٩٩٩",
        "В тексте 999 слов.",
    ] {
        let claim = [format!("{draft} [source](#citation-c33)")];
        let record = json!({"citationId":"c33","kind":"note","text":"The signal"});
        for v in [
            json!({"blockIndex":0,"status":"non_factual","support":[]}),
            json!({"blockIndex":0,"status":"supported","support":[{"citationId":"c33","quote":"signal"}]}),
        ] {
            assert_eq!(
                verify(
                    &[claim[0].as_str()],
                    &json!({"verdicts":[v]}).to_string(),
                    std::slice::from_ref(&record),
                    &[]
                ),
                Default::default()
            );
        }
    }
}
#[test]
fn independent_document_and_note_proofs_are_checked_per_block() {
    let records = [
        json!({"citationId":"c33","section":1,"text":"The wind rose."}),
        json!({"citationId":"c34","kind":"note","text":"Berth 21 was free."}),
    ];
    let raw = json!({"verdicts":[
        {"blockIndex":0,"status":"supported","support":[{"citationId":"c33","quote":"wind rose"}]},
        {"blockIndex":1,"status":"supported","support":[{"citationId":"c34","quote":"Berth 21"}]},
        {"blockIndex":2,"status":"supported","support":[{"citationId":"c34","quote":"Berth 21"}]},
        {"blockIndex":3,"status":"supported","support":[{"citationId":"c34","quote":"Berth 21"},{"citationId":"c33","quote":"wind rose"}]}
    ]});
    let (result, _) = verify_blocks(
        &[
            "Wind arrived. [file](#citation-c33)",
            "Berth **21**. [note](#citation-c34)",
            "Wrong source. [file](#citation-c33)",
            "Word count: **999** [note](#citation-c34) [file](#citation-c33)",
        ],
        &raw.to_string(),
        &records,
        &[],
        true,
    );
    assert!(
        result.contains("Wind arrived")
            && result.contains("21")
            && !result.contains("Wrong source")
            && !result.contains("999"),
        "{result}"
    );
}

#[test]
fn link_metadata_is_not_a_computation_over_note_text() {
    let record = json!({"citationId":"c33","kind":"note","connection":{"target":{"id":"fixture","day":"2026-03-08"}}});
    let proof = json!({"connection":{"target":{"id":"fixture"}}}).to_string();
    let review = json!({"verdicts":[{"blockIndex":0,"status":"supported","support":[{"citationId":"c33","quote":proof}]}]});
    let (rendered, _) = verify(
        &["The note links to March 8."],
        &review.to_string(),
        &[record],
        &[],
    );
    assert!(rendered.contains("March 8"));
}

#[test]
fn metadata_digits_cannot_prove_a_quantity_in_note_text() {
    let record = json!({"citationId":"c33","kind":"note","text":"A small harbor.","revision":724});
    let proof = json!({"revision":724}).to_string();
    let review = json!({"verdicts":[{"blockIndex":0,"status":"supported","support":[{"citationId":"c33","quote":proof}]}]});
    assert_eq!(
        verify(
            &["**724** [note](#citation-c33)"],
            &review.to_string(),
            &[record],
            &[]
        ),
        Default::default()
    );
}
