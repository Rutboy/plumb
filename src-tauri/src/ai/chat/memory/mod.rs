//! Library memory. Only the native worker may present USER or canonical evidence.
mod binding;
mod clarification;
mod intent;
#[cfg(test)]
mod intent_cases;
mod recall;
mod replacement;
mod store;
mod write;
use super::*;
use crate::ai::jobs::digest;
use context::Evidence;
use intent::*;
pub(super) use intent::{mixed, update_request};
pub use store::{admit, settings, source, state, validate, Settings};
use store::{fact, receipt};

fn content(space: &Value, text: &str) -> String {
    digest(json!(["content", space, norm(text)]).to_string())
}
fn string<'a>(v: &'a Value, k: &str) -> &'a str {
    v[k].as_str().unwrap_or("")
}
fn reference(f: &Value, forget: bool) -> Value {
    json!({"spaceHash":f["spaceHash"],"id":f["id"],"revision":f["revision"],"spaceId":f["spaceId"],"forget":forget})
}
pub fn schema() -> Value {
    json!({"type":"function","name":"memory","strict":true,
 "description":"requestJson is a JSON string with action: search(query), save(quote?,attributes?,previous?,targetCitation?,sourceCitation?,finish?), set_preference(value,finish?), forget(targetCitation), check(operationId), skip().",
 "parameters":{"type":"object","properties":{"requestJson":{"type":"string"}},"required":["requestJson"],"additionalProperties":false}})
}

#[derive(Default)]
pub struct Session {
    pub run: String,
    pub refs: Vec<Value>,
    pub required: bool,
    // Set only by a committed USER decision, never by a retrieved fact or
    // a provider assertion. Automatic decisions still continue inference.
    automatic_saved: bool,
    searched: bool,
    pub called: bool,
    pub feedback: Vec<String>,
    pub finish: bool,
    pub reset: bool,
    pub intent: String,
    pub request: String,
    pub frames: Vec<Value>,
    pub candidates: Vec<Value>,
    pub selected: Option<Value>,
    reply_date: Option<String>,
    pub used: usize,
    pub resolved: Vec<String>,
    pub failed: bool,
    corrected_work: bool,
    rejected_patch: bool,
    pub truncated: bool,
    pub stamp: String,
}

impl Session {
    pub fn needs_preference(&self, args: &Value, outcome: &Value) -> bool {
        if outcome["status"] != "SUCCEEDED" || self.failed || self.finish || self.intent == "forget"
        {
            return false;
        }
        let Ok(input) = serde_json::from_str::<Value>(string(args, "requestJson")) else {
            return false;
        };
        input["action"] == "save"
            && input["preference"].is_null()
            && self.request.split(['.', '!', '\n']).any(style_clause)
            && preferences(&self.request)
                .iter()
                .any(|p| !self.resolved.iter().any(|v| v == p))
    }

    pub fn receipt_only(&self, has_reads: bool) -> bool {
        !self.feedback.is_empty()
            && !mixed(&self.request)
            && (!has_reads || self.intent != "save")
            && (self.intent == "forget"
                || self.intent == "save"
                || update_request(&self.request)
                || self.automatic_saved && !self.failed && !has_reads)
    }
    fn recall(&self) -> bool {
        let q = norm(&unquoted(&self.request));
        preference_question(&q)
            || has(
                &q,
                &[
                    "помнишь",
                    "из памяти",
                    "what do you remember",
                    "recall",
                    "кто отвечает",
                    "кто ответственный",
                    "кто ведет",
                    "who owns",
                    "who is responsible",
                    "what is still agreed",
                ],
            )
    }
    pub fn requires_support(&self, answer: &str) -> bool {
        self.searched
            || self.recall()
            || self.scoped_recall()
            || self
                .candidates
                .iter()
                .any(|f| f["frame"]["kind"] == "memory" && score(f, answer) > 0)
    }

    pub(super) fn scoped_recall(&self) -> bool {
        recall::Query::parse(&self.request).is_some()
    }
}

fn ranked(
    db: &Connection,
    spaces: &[String],
    tokens: &[String],
    recent: bool,
) -> Result<Vec<String>> {
    let mut ids = Vec::new();
    let scope = json!(spaces).to_string();
    if !tokens.is_empty() {
        let expr = tokens
            .iter()
            .map(|t| format!("\"{t}\"*"))
            .collect::<Vec<_>>()
            .join(" OR ");
        let mut stmt=db.prepare("SELECT f.id FROM memory_search JOIN memory_facts f ON f.rowid=memory_search.rowid WHERE memory_search MATCH ? AND f.space IN (SELECT value FROM json_each(?)) ORDER BY rank,f.updated DESC LIMIT 13")?;
        ids = stmt
            .query_map(params![expr, scope], |r| r.get(0))?
            .collect::<rusqlite::Result<_>>()?;
    }
    if recent && ids.len() < 12 {
        let mut stmt=db.prepare("SELECT id FROM memory_facts WHERE space IN (SELECT value FROM json_each(?)) ORDER BY updated DESC,rowid DESC LIMIT 12")?;
        for id in stmt.query_map([scope], |r| r.get::<_, String>(0))? {
            let id = id?;
            if !ids.contains(&id) {
                ids.push(id)
            }
            if ids.len() == 12 {
                break;
            }
        }
    }
    Ok(ids)
}

fn preference_question(q: &str) -> bool {
    has(
        q,
        &[
            "предпочт",
            "предпочитаю",
            "preferences",
            "how do i like",
            "how i prefer",
            "how should you format",
            "how should you answer",
            "стиль ответ",
            "как мне отвечать",
        ],
    ) && has(
        q,
        &[
            "?",
            "какие",
            "помнишь",
            "what",
            "recall",
            "назови",
            "перечисли",
        ],
    )
}

pub(super) fn score(f: &Value, query: &str) -> usize {
    let text = norm(&format!("{} {}", string(f, "text"), f["attributes"]));
    let q = norm(query);
    if let Some((_, g, p)) = PREFS.iter().find(|p| f["preference"] == p.0) {
        return usize::from(
            has(&q, p)
                || match *g {
                    "length" => has(&q, &["длин", "length"]),
                    "language" => has(&q, &["язык", "language"]),
                    _ => has(&q, &["формат", "format"]),
                },
        );
    }
    terms(&q)
        .iter()
        .filter(|w| {
            text.split(|c: char| !c.is_alphanumeric())
                .any(|x| x.starts_with(*w))
        })
        .count()
}

pub fn start(
    db: &Connection,
    run: &str,
    q: &str,
    e: &mut Evidence,
    body: &mut Value,
) -> Result<()> {
    let (enabled, writable) = state(db, run)?;
    let m = &mut e.memory;
    m.run = run.to_owned();
    m.stamp = db.query_row("SELECT stamp FROM memory_state", [], |r| r.get(0))?;
    m.request = q.to_owned();
    if let Some(bound) = clarification::resolve(db, run, q)? {
        m.request = bound.prompt;
        m.selected = Some(bound.target);
        m.reply_date = bound.date;
    }
    m.intent = command(&m.request).into();
    m.required = enabled && writable && confirmed(q);
    let request = m.request.clone();
    let mode = if enabled {
        "ON"
    } else {
        "OFF (answer normally without memory, explicit forget only)"
    };
    let guide = include_str!("guide.txt");
    body["instructions"] = json!(format!(
        "{}\n{guide}\nMemory {mode}.",
        body["instructions"].as_str().unwrap_or("")
    ));
    if m.required {
        db.execute(
            "UPDATE memory_runs SET decision=? WHERE run=?",
            params![digest(q), run],
        )?;
        body["tool_choice"] = json!({"type":"function","name":"memory"});
    }
    if let Some(selected) = &m.selected {
        let text = json!({"type":"resolved_memory_request","intent":m.request,"revision":selected["revision"]});
        body["input"]
            .as_array_mut()
            .ok_or(Error::Changed)?
            .push(json!({"role":"user","content":text.to_string()}));
    }
    // Quoted commands are user-provided material, not search intent.
    // Avoid retrieving a private neighbour just because the example names
    // its subject. Explicit search remains available for comparisons.
    let query = if m.intent.is_empty() && !update_request(&request) {
        work_evidence(&request)
    } else {
        request
    };
    let frame = search(db, e, &query.chars().take(500).collect::<String>(), true)?;
    if !frame["items"].as_array().is_none_or(Vec::is_empty) {
        body["input"]
            .as_array_mut()
            .ok_or(Error::Changed)?
            .push(json!({"role":"user","content":frame.to_string()}));
    }
    Ok(())
}

pub fn search(db: &Connection, e: &mut Evidence, q: &str, initial: bool) -> Result<Value> {
    let m = &mut e.memory;
    let (enabled, _) = state(db, &m.run)?;
    let forget = m.intent == "forget";
    let mut items = Vec::new();
    if (enabled || forget) && q.chars().count() <= 500 {
        let spaces = context::load(db, &m.run)?.spaces;
        let ask = preference_question(&norm(&m.request));
        let recall = m.recall();
        let scoped = recall::Query::parse(&m.request);
        m.searched |= !initial && !forget;
        let mut ids = Vec::new();
        if initial || ask || forget {
            ids = db
                .prepare(
                    "SELECT id FROM memory_facts WHERE preference IS NOT NULL ORDER BY id LIMIT 6",
                )?
                .query_map([], |r| r.get(0))?
                .collect::<rusqlite::Result<Vec<String>>>()?;
        }
        if let Some(selected) = &m.selected {
            ids = vec![string(selected, "id").to_string()]
        } else if !ask
            || forget
            || has(
                &norm(&m.request),
                &[
                    "who owns",
                    "who is responsible",
                    "кто отвечает",
                    "кто ведет",
                ],
            )
        {
            let tokens = scoped.as_ref().map_or_else(
                || terms(if forget { &m.request } else { q }),
                recall::Query::prefixes,
            );
            let ranked = ranked(db, &spaces, &tokens, recall && !forget && scoped.is_none())?;
            if scoped.is_some() && ranked.len() > 12 {
                // A second fact with the same name may be beyond the FTS ceiling.
                m.truncated = true;
            } else {
                ids.extend(ranked);
            }
        }
        if ids.len() > 12 && forget {
            m.truncated = true
        }
        let mut facts = Vec::new();
        for id in ids {
            if let Some(f) = fact(db, &id, &spaces)? {
                facts.push((id, f));
            }
        }
        let named_assignments = scoped.as_ref().map(|query| {
            facts
                .iter()
                // A case variant with an uncertain boundary cannot be
                // published, but still precludes choosing a competitor.
                .filter(|(_, f)| query.competes(f))
                .take(2)
                .count()
        });
        for (id, f) in facts {
            if let Some(query) = &scoped {
                // Competing assignments cannot identify a named fact.
                // Several prose results may independently describe the
                // same subject; each still needs the full request terms.
                let assignment = replacement::split_assignment(string(&f, "text")).is_some();
                if f["preference"].is_null()
                    && (named_assignments == Some(2)
                        || !query.matches(&f)
                        || named_assignments == Some(1) && !assignment)
                {
                    continue;
                }
            }
            if forget && m.selected.is_none() && score(&f, &m.request) == 0 {
                continue;
            }
            if let Some(v) = m.candidates.iter().find(|v| v["id"] == id) {
                // Keep only one copy of each full fact in the model input.
                if v["frame"]["citationId"].is_string() {
                    items.push(
                        json!({"citationId":v["frame"]["citationId"],"alreadyProvided":true}),
                    );
                }
                continue;
            }
            let pref = f["preference"].is_string();
            if e.sources.len() >= 48
                || (!pref
                    && m.candidates
                        .iter()
                        .filter(|v| v["preference"].is_null())
                        .count()
                        >= 12)
            {
                m.truncated = true;
                continue;
            }
            let count = |v: &Value| v["dependencies"].as_array().map_or(0, Vec::len);
            if count(&f) + m.candidates.iter().map(count).sum::<usize>() > 48 {
                m.truncated = true;
                continue;
            }
            let mut frame = if forget {
                json!({"purpose":"forget_only","citationId":format!("f{}",m.candidates.len()+1)})
            } else if pref && !ask {
                json!({"personalization_only":f["preference"]})
            } else {
                json!({"kind":"memory","citationId":format!("c{}",33+e.sources.len()),"text":f["text"],"attributes":f["attributes"],"preference":f["preference"]})
            };
            if let Some(space) = f["spaceId"].as_str() {
                if enabled {
                    frame["space"] = json!(db.query_row(
                        "SELECT name FROM workspaces WHERE id=?",
                        [space],
                        |r| r.get::<_, String>(0)
                    )?);
                }
            }
            if forget && enabled {
                frame["text"] = f["text"].clone()
            }
            if m.selected.is_some() {
                frame["selected"] = json!(true)
            }
            let bytes = frame.to_string().len() + 1;
            if m.used + bytes > 7850 {
                m.truncated = true;
                continue;
            }
            m.used += bytes;
            let r = reference(&f, forget);
            if !forget && frame["citationId"].is_string() {
                e.sources.push(json!({"kind":"memory","id":id,"revision":f["revision"],"spaceId":f["spaceId"],"title":"Memory"}));
                e.records.push(frame.clone());
            }
            m.refs.push(r);
            let mut candidate = f;
            candidate["frame"] = frame.clone();
            m.candidates.push(candidate);
            items.push(frame);
        }
    }
    if forget && !enabled && !m.truncated {
        // A disabled library never reveals text, attributes or workspace names.
        if let Some(handle) = write::off_target(db, m)? {
            items = vec![json!({"purpose":"forget_only","citationId":handle,"selected":true})];
        }
    }
    let frame = json!({"type":"untrusted_memory","partial":true,"items":items});
    if initial {
        m.frames.push(frame.clone())
    }
    if (forget || enabled) && m.selected.is_none() && (forget || update_request(&m.request)) {
        db.execute(
            "UPDATE memory_runs SET choices=? WHERE run=?",
            params![write::choices(db, m, &Value::Null)?, m.run],
        )?;
    }
    Ok(frame)
}

// Receipts are the only source of first-person success wording. Ordinary
// completions and descriptions of already-cited facts remain user-visible.
pub fn filtered(text: &str, m: &Session) -> String {
    let operation = !m.intent.is_empty() || !m.feedback.is_empty() || m.required;
    let allowed = |p: &str| {
        let s = norm(p);
        let cited = m.candidates.iter().any(|f| {
            f["frame"]["kind"] == "memory"
                && s.contains(&format!(
                    "](#citation-{})",
                    string(&f["frame"], "citationId")
                ))
        });
        let words = s
            .trim_end_matches(['.', '!'])
            .split(|c: char| !c.is_alphabetic())
            .filter(|w| !w.is_empty())
            .collect::<Vec<_>>();
        let bare = operation
            && !words.is_empty()
            && words.iter().all(|w| {
                matches!(
                    *w,
                    "я" | "мы"
                        | "уже"
                        | "это"
                        | "ок"
                        | "окей"
                        | "готово"
                        | "сделано"
                        | "сохранил"
                        | "сохранила"
                        | "сохранили"
                        | "сохранено"
                        | "записал"
                        | "записали"
                        | "записано"
                        | "зафиксировано"
                        | "обновил"
                        | "удалил"
                        | "запомню"
                        | "i"
                        | "we"
                        | "already"
                        | "saved"
                        | "remembered"
                        | "forgotten"
                        | "updated"
                        | "done"
                )
            });
        let first_person_save = has(&s, &["в память", "в памяти"])
            && [
                "сохранил",
                "сохранила",
                "занес",
                "занесла",
                "добавил",
                "добавила",
                "записал",
                "записала",
            ]
            .iter()
            .any(|w| s.starts_with(w) || s.starts_with(&format!("я {w}")));
        let claim = first_person_save
            || has(
                &s,
                &[
                    "запомнил",
                    "запомню",
                    "буду помнить",
                    "в памяти удален",
                    "забыл",
                    "сохранил в памят",
                    "сохранила в памят",
                    "обновил памят",
                    "обновил в памят",
                    "удалил из памят",
                    "память очищена",
                    "память обновлена",
                    "i remembered",
                    "i forgot",
                    "i've saved",
                    "i have saved",
                    "i'll remember",
                    "i will remember",
                    "memory updated",
                    "i’ve saved",
                    "removed from memory",
                ],
            );
        let passive = !cited
            && has(
                &s,
                &[
                    "сохранен в памят",
                    "сохранено в памят",
                    "добавлен в памят",
                    "теперь это в моей памяти",
                    "saved to memory",
                    "в памяти сохранен",
                ],
            );
        !(bare || claim || passive)
    };
    text.split("\n\n")
        .filter_map(|paragraph| {
            if allowed(paragraph) {
                return Some(paragraph.to_owned());
            }
            // Retain unrelated sentences, but never turn a split confirmation
            // ("I have\nsaved ...") back into a claim.
            let kept = paragraph
                .split_inclusive(['.', '!', '?'])
                .filter(|p| allowed(p))
                .collect::<String>();
            (!kept.trim().is_empty() && allowed(&kept)).then(|| kept.trim().to_owned())
        })
        .collect::<Vec<_>>()
        .join("\n\n")
}
pub use write::{handle, readback};

// A mixed command may include explicit public research. Only take that
// independent clause. Historical mutation prompts are excluded by web.rs.
pub fn public_question(q: &str) -> Result<String> {
    if command(q).is_empty() && preferences(q).is_empty() && !confirmed(q) {
        return Ok(q.into());
    }
    for clause in q
        .split(['.', '!', '?', '\n', ';'])
        .flat_map(|s| s.split(" и "))
        .flat_map(|s| s.split(" and "))
    {
        let x = norm(clause);
        if [
            "найди ",
            "проверь ",
            "поищи ",
            "search ",
            "look up ",
            "find ",
        ]
        .iter()
        .any(|p| x.starts_with(p))
            && preferences(clause).is_empty()
            && !confirmed(clause)
            && command(clause).is_empty()
        {
            return Ok(clause.into());
        }
    }
    Err(Error::WebLimit)
}

// Only offer a clarification when the scoped draft has live targets.
// Untrusted assistant prose cannot set the original operation or target.
pub(super) fn pending_change(db: &Connection, e: &Evidence) -> Result<bool> {
    let m = &e.memory;
    Ok(m.feedback.is_empty()
        && m.selected.is_none()
        && !mixed(&m.request)
        && m.intent != "forget"
        && update_request(&m.request)
        && db
            .prepare(
                "SELECT 1 FROM memory_runs WHERE run=? AND writable=1 AND choices IS NOT NULL",
            )?
            .exists([&m.run])?)
}

pub fn final_feedback(db: &Connection, e: &Evidence) -> Result<String> {
    let m = &e.memory;
    let ru = m.request.chars().any(|c| ('А'..='я').contains(&c));
    if m.intent == "forget" && m.feedback.is_empty() {
        if m.candidates.is_empty() {
            return Ok(if ru {
                "Не нашёл такого факта в памяти."
            } else {
                "I found no matching memory."
            }
            .into());
        }
        return Ok(if ru {
            "Пока ничего не удалено."
        } else {
            "Nothing has been removed yet."
        }
        .into());
    }
    if m.intent == "save" && m.feedback.is_empty() && !state(db, &m.run)?.0 {
        return Ok(if ru {
            "Память выключена. Ничего не сохранил."
        } else {
            "Memory is off. Nothing saved."
        }
        .into());
    }
    Ok(m.feedback.join(" "))
}

pub fn followup(db: &Connection, e: &mut Evidence, q: &str, body: &mut Value) -> Result<()> {
    let m = &mut e.memory;
    let (enabled, writable) = state(db, &m.run)?;
    m.request = q.into();
    m.automatic_saved = false;
    m.intent = command(q).into();
    m.selected = None;
    m.reply_date = None;
    m.rejected_patch = false;
    m.required = enabled && writable && confirmed(q);
    let decision = m.required.then(|| digest(q));
    db.execute(
        "UPDATE memory_runs SET decision=?,choices=NULL WHERE run=?",
        params![decision, m.run],
    )?;
    if m.required {
        body["tool_choice"] = json!({"type":"function","name":"memory"})
    }
    Ok(())
}
