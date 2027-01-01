use super::*;

// Argument binding and scope validation are separate from discovery. Never
// let an OR search or its rank narrow the set used to check uniqueness.
enum Resolution {
    Missing,
    Unique(Value),
    Ambiguous(Vec<Value>),
}

fn resolve(db: &Connection, m: &Session, a: &Value) -> Result<Resolution> {
    let literal = literal_replacement(m);
    if let Some(selected) = &m.selected {
        let matches = match &literal {
            Some(request) => request.matches(selected),
            None => eligible(m, selected, a).is_some(),
        };
        return Ok(if matches {
            Resolution::Unique(selected.clone())
        } else {
            Resolution::Missing
        });
    }
    if m.truncated {
        return Ok(Resolution::Ambiguous(vec![]));
    }
    let spaces = context::load(db, &m.run)?.spaces;
    let forget = m.intent == "forget";
    // Stream preimages, retain at most 12 clarification references, and
    // resolve canonical dependencies only for plausible candidates. A second
    // matching identity is sufficient to block mutation.
    let scope = json!(spaces).to_string();
    let multiple=db.prepare("SELECT 1 FROM memory_facts WHERE space IN (SELECT value FROM json_each(?)) LIMIT 1 OFFSET 1")?.exists([&scope])?;
    let mut query = db.prepare(
        "SELECT id,body,attributes FROM memory_facts
        WHERE space IN (SELECT value FROM json_each(?)) ORDER BY id",
    )?;
    let mut matches = Vec::new();
    let mut possible = Vec::new();
    let mut consider = |f: &Value| {
        if let Some(request) = &literal {
            if request.matches(f) {
                if possible.len() <= 12 {
                    possible.push(reference(f, false));
                }
                if matches.len() < 2 && !request.requires_choice() {
                    matches.push(f.clone());
                }
            }
            return;
        }
        let Some((q, deadline_only)) = eligible(m, f, a) else {
            return;
        };
        if possible.len() <= 12 {
            possible.push(reference(f, forget))
        }
        if matches.len() < 2 && matches_target(m, f, a, multiple, &q, deadline_only) {
            matches.push(f.clone());
        }
    };
    let mut rows = query.query([&scope])?;
    while let Some(row) = rows.next()? {
        let text: String = row.get(1)?;
        let attrs: String = row.get(2)?;
        if literal.as_ref().map_or_else(
            || score(&json!({"text":text,"attributes":attrs}), &m.request) == 0,
            |request| !request.matches_body(&text),
        ) {
            continue;
        }
        if let Some(f) = fact(db, &row.get::<_, String>(0)?, &spaces)? {
            consider(&f)
        }
    }
    if forget {
        for f in m
            .candidates
            .iter()
            .filter(|v| v["preference"].is_string() && score(v, &m.request) > 0)
        {
            consider(f)
        }
    }
    Ok(match matches.len() {
        0 if possible.is_empty() => Resolution::Missing,
        1 => Resolution::Unique(matches.pop().unwrap()),
        _ => Resolution::Ambiguous(possible),
    })
}

pub(super) fn choices(db: &Connection, m: &Session, a: &Value) -> Result<Option<String>> {
    if m.selected.is_some() || !(m.intent == "forget" || update_request(&m.request)) {
        return Ok(None);
    }
    let mut refs = match resolve(db, m, a)? {
        Resolution::Missing => return Ok(None),
        Resolution::Unique(f) => {
            let mut r = reference(&f, m.intent == "forget");
            r["identified"] = json!(true);
            vec![r]
        }
        Resolution::Ambiguous(refs) => refs,
    };
    if replacement::parse(&m.request).is_some() {
        for r in &mut refs {
            r["choiceStamp"] = json!(m.stamp);
        }
    }
    Ok((!refs.is_empty() && refs.len() <= 12).then(|| json!(refs).to_string()))
}

fn literal_replacement(m: &Session) -> Option<replacement::Replacement<'_>> {
    (m.intent != "forget")
        .then(|| replacement::parse(&m.request))
        .flatten()
}

pub(super) fn off_target(db: &Connection, m: &Session) -> Result<Option<Value>> {
    let Resolution::Unique(f) = resolve(db, m, &Value::Null)? else {
        return Ok(None);
    };
    Ok(m.candidates
        .iter()
        .find(|v| v["id"] == f["id"] && v["revision"] == f["revision"])
        .map(|v| v["frame"]["citationId"].clone()))
}

fn authorize_target(
    db: &Connection,
    m: &Session,
    a: &Value,
    f: &Value,
) -> Result<Option<&'static str>> {
    Ok(match resolve(db, m, a)? {
        Resolution::Missing => Some("NOT_FOUND"),
        Resolution::Unique(bound)
            if bound["id"] == f["id"] && bound["revision"] == f["revision"] =>
        {
            None
        }
        _ => Some("AMBIGUOUS"),
    })
}

// A model may have recorded just the head noun as the subject. For a
// one-word match require an entire, simple assignment in the original text.
// A remaining qualifier (e.g. what is being inspected) must not disappear.
fn simple_assignment(f: &Value) -> bool {
    let attrs = &f["attributes"];
    let actor = norm(string(attrs, "actor"));
    let subject = norm(string(attrs, "subject"));
    if actor.is_empty() || subject.is_empty() {
        return false;
    }
    let text = norm(string(f, "text"));
    let mut clause = text.trim_end_matches(['.', '!']).trim_end_matches(" года");
    for form in date_forms(string(attrs, "deadline")) {
        if let Some(head) = clause.strip_suffix(&form) {
            clause = head.trim_end();
            for prep in [" к", " до", " на", " by", " until", " on"] {
                if let Some(head) = clause.strip_suffix(prep) {
                    clause = head;
                    break;
                }
            }
            break;
        }
    }
    clause
        .split_once(&actor)
        .filter(|(prefix, _)| {
            prefix.is_empty()
                || prefix.ends_with(" что ")
                || prefix.ends_with(" that ")
                || prefix.ends_with(": ")
        })
        .map(|(_, tail)| tail)
        .and_then(|tail| tail.strip_suffix(&subject))
        .is_some_and(|verb| {
            matches!(
                verb,
                " отвечает за "
                    | " ведет "
                    | " готовит "
                    | " сдает "
                    | " owns "
                    | " is responsible for "
            )
        })
}

fn eligible(m: &Session, f: &Value, a: &Value) -> Option<(String, bool)> {
    // Never edit or erase a jointly stated agreement by selecting one party.
    let body = norm(string(f, "text"));
    if has(&body, &[" and ", " и "]) && ["both", "оба", "обе"].iter().any(|w| whole(&body, w))
    {
        return None;
    }
    let mut q = norm(&m.request);
    if q.chars().count() > 500 || terms(&q).len() == 24 {
        return None;
    }
    let deadline_only = m.intent != "forget"
        && a["attributes"]
            .as_object()
            .is_some_and(|o| o.len() == 1 && o.get("deadline").is_some_and(Value::is_string));
    if deadline_only {
        // An independent style preference and an instruction to preserve
        // the owner are not identifiers of the work item.
        q = q
            .split(". ")
            .filter(|s| {
                let clause = s.trim_end_matches('.');
                !matches!(
                    clause,
                    "ответственного не трогай"
                        | "исполнителя не меняй"
                        | "keep the owner"
                        | "keep the owner unchanged"
                ) && !style_clause(clause)
            })
            .collect::<Vec<_>>()
            .join(". ");
    }
    if ["не", "not", "never"].iter().any(|w| whole(&q, w))
        || has(
            &q,
            &[
                "кроме",
                "оставь",
                "не трогай",
                "except",
                "keep ",
                "don’t",
                "don't",
                "instead of deleting",
            ],
        )
        || m.truncated
    {
        return None;
    }
    if m.intent == "forget"
        && f["preference"].is_string()
        && !has(
            &q,
            &[
                "предпочт",
                "ответ",
                "preference",
                "reply",
                "answer",
                "responses",
            ],
        )
    {
        return None;
    }
    // A named project is an identity constraint even when a short label
    // disappears from FTS or another fact matches every generic word.
    if f["preference"].is_null() {
        let words = q
            .split(|c: char| !c.is_alphanumeric())
            .filter(|w| !w.is_empty())
            .collect::<Vec<_>>();
        let text = norm(&format!("{} {}", string(f, "text"), f["attributes"]));
        for pair in words.windows(2) {
            if project_qualifier(pair[0])
                && !matches!(
                    pair[1],
                    "на" | "до"
                        | "в"
                        | "к"
                        | "по"
                        | "за"
                        | "с"
                        | "и"
                        | "теперь"
                        | "переносим"
                        | "перенесли"
                        | "запускаем"
                        | "to"
                        | "on"
                        | "by"
                        | "from"
                        | "is"
                        | "and"
                        | "deadline"
                )
                && !whole(&text, pair[1])
            {
                return None;
            }
        }
    }
    // Short product names and initials disappear from the search vocabulary.
    // They must still match exactly before a mutation (e.g. project X vs Y).
    if f["preference"].is_null() {
        let names = if deadline_only {
            m.request.strip_prefix("С ").unwrap_or(&m.request)
        } else {
            &m.request
        };
        for name in names.split(|c: char| !c.is_alphabetic()) {
            if name.chars().count() <= 2
                && name.starts_with(char::is_uppercase)
                && !matches!(
                    name,
                    "Я" | "I" | "Мы" | "На" | "В" | "По" | "А" | "И" | "We" | "My"
                )
                && !whole(string(f, "text"), name)
            {
                return None;
            }
        }
    }
    Some((q, deadline_only))
}
fn matches_target(
    m: &Session,
    f: &Value,
    a: &Value,
    multiple: bool,
    q: &str,
    deadline_only: bool,
) -> bool {
    if f["preference"].is_null() {
        // Search is disjunctive. Mutation authority is conjunctive: all
        // substantive words must match, apart from the supplied new values.
        let mut identity = q.to_owned();
        if deadline_only {
            // Relative descriptions are never evidence for a new date.
            // patch() separately checks the absolute date in the USER span.
            for phrase in ["сдвиг на", "сдвинули на", "перенесли на"] {
                if let Some((_, tail)) = identity.split_once(phrase) {
                    let mut words = tail.split_whitespace();
                    if let (Some(n), Some(unit)) = (words.next(), words.next()) {
                        let unit = unit.trim_end_matches(',');
                        if matches!(n, "один" | "два" | "три" | "четыре" | "пять")
                            && matches!(unit, "день" | "дня" | "дней")
                        {
                            identity = identity.replace(&format!("{phrase} {n} {unit}"), " ");
                        }
                    }
                }
            }
        }
        if m.intent != "forget" {
            if let Some(fields) = a["attributes"].as_object() {
                for (field, v) in fields {
                    if let Some(value) = v.as_str() {
                        if field == "deadline" {
                            for literal in date_forms(value) {
                                identity = identity
                                    .replace(&format!("{literal} года"), " ")
                                    .replace(&literal, " ");
                            }
                        }
                        identity = identity.replace(&norm(value), " ");
                    }
                }
            }
        }
        let text = norm(string(f, "text"));
        let mut matched = Vec::new();
        for w in terms(&identity) {
            if deadline_only && matches!(w.as_str(), "сдаем" | "сдвиг" | "due") {
                continue;
            }
            if [
                "договоренн",
                "забыть",
                "повтор",
                "просьб",
                "прошу",
                "срок",
                "пожалуйста",
                "please",
                "from",
                "memory",
                "remove",
                "delete",
                "факт",
                "agreement",
                "about",
                "обнов",
                "измен",
                "перенес",
                "перенос",
                "теперь",
                "новый",
                "новая",
                "новое",
                "назнач",
                "вместо",
                "update",
                "change",
                "deadline",
                "move",
                "reschedule",
                "текущ",
                "памят",
                "удал",
                "убер",
                "сотр",
            ]
            .iter()
            .any(|a| w.starts_with(a))
            {
                continue;
            }
            if !text
                .split(|c: char| !c.is_alphanumeric())
                .any(|x| x.starts_with(&w))
            {
                return false;
            }
            matched.push(w);
        }
        if multiple {
            // A proposed new date cannot identify the old fact. Require an
            // actor or the complete subject, not a single overlapping noun.
            let subject = terms(string(&f["attributes"], "subject"));
            let actor = string(&f["attributes"], "actor");
            let named = !actor.is_empty() && whole(&identity, actor);
            let identified = if subject.is_empty() {
                // Older literal saves may have no structured subject.
                // Preserve an explicitly named project in that case.
                matched
                    .iter()
                    .filter(|s| s.chars().any(char::is_alphabetic))
                    .count()
                    >= 2
                    || string(f, "text")
                        .split_whitespace()
                        .collect::<Vec<_>>()
                        .windows(2)
                        .any(|pair| {
                            let name = pair[1].trim_matches(|c: char| !c.is_alphanumeric());
                            matches!(norm(pair[0]).as_str(), "проект" | "проекта" | "project")
                                && name.starts_with(char::is_uppercase)
                                && whole(&identity, name)
                        })
            } else {
                subject.len() < 24
                    && subject.iter().all(|term| matched.contains(term))
                    && (subject.len() > 1 || matched.len() > 1 || simple_assignment(f))
            };
            if !named && !identified {
                return false;
            }
        }
        // A date or action verb shared by unrelated records is not a
        // subject. An unqualified patch may use the sole existing deadline.
        if matched.is_empty() {
            return !multiple && deadline_only && f["attributes"]["deadline"].is_string();
        }
    }
    true
}
fn target<'a>(m: &'a Session, a: &Value) -> Option<&'a Value> {
    let handle = string(a, "targetCitation").trim_start_matches("#citation-");
    m.candidates
        .iter()
        .find(|f| f["frame"]["citationId"] == handle)
}
fn blank() -> Value {
    json!({"id":Uuid::new_v4(),"revision":0,"attributes":{},"dependencies":[]})
}
// Resolve all edits against the preimage. Never replace the first of
// several occurrences, or text inserted by another attribute in this patch.
fn unique_span(body: &str, old: &str, field: &str) -> Option<std::ops::Range<usize>> {
    let mut variants = if field == "deadline" {
        date_forms(old)
    } else {
        vec![]
    };
    if variants.is_empty() {
        variants.push(old.to_owned())
    }
    let folded = body.to_ascii_lowercase();
    let mut found = None;
    for literal in variants {
        for (start, _) in folded.match_indices(&literal.to_ascii_lowercase()) {
            let mut end = start + literal.len();
            if field == "deadline" && body[end..].starts_with(" года") {
                end += " года".len();
            }
            if !body[..start].ends_with(char::is_alphanumeric)
                && !body[end..].starts_with(char::is_alphanumeric)
            {
                if found.is_some() {
                    return None;
                }
                found = Some(start..end);
            }
        }
    }
    found
}
// A model may repeat the preimage, including the very subject that
// identifies the target. As in the reference service, compare against
// the bound revision first. Only changed fields participate in the patch.
// Keep previous intact for conflict checks and fingerprint the original call.
fn proposed_delta(a: &Value, old: &Value) -> Value {
    let mut delta = a.clone();
    // In a deadline correction the subject locates the work. Its surface
    // form in USER may differ from the stored one. Renaming it in the same
    // patch requires a separate, checked previous subject. Never use a
    // model-supplied subject to shorten the user's identity constraints.
    let date_patch = a["attributes"]["deadline"].is_string() && a["previous"]["subject"].is_null();
    if let Some(fields) = delta["attributes"].as_object_mut() {
        if date_patch {
            fields.remove("subject");
        }
        fields.retain(|key, value| {
            if !matches!(key.as_str(), "actor" | "subject" | "deadline" | "status") {
                return true;
            }
            if value.is_null() {
                return false;
            }
            let Some(text) = value.as_str() else {
                return true;
            };
            let before = string(&old["attributes"], key);
            before.is_empty()
                || (text.trim() != before && !(key == "subject" && norm(text) == norm(before)))
        });
    }
    delta
}

fn patch(db: &Connection, a: &Value, proof: &str, f: &mut Value, new: bool) -> bool {
    for field in ["attributes", "previous"] {
        if !a[field].is_null() && !a[field].is_object() {
            return false;
        }
    }
    if let Some(previous) = a["previous"].as_object() {
        for (k, v) in previous {
            if new || !v.is_string() || f["attributes"][k] != *v {
                return false;
            }
        }
    }
    let mut body = string(f, "text").to_owned();
    let mut changes = Vec::new();
    let mut additions = String::new();
    if let Some(attrs) = a["attributes"].as_object() {
        for (k, v) in attrs {
            if new
                && v.is_null()
                && matches!(k.as_str(), "actor" | "subject" | "deadline" | "status")
            {
                continue;
            }
            let Some(value) = v
                .as_str()
                .map(str::trim)
                .filter(|v| !v.is_empty() && v.chars().count() <= 300 && !v.contains('\0'))
            else {
                return false;
            };
            if !matches!(k.as_str(), "actor" | "subject" | "deadline" | "status") {
                return false;
            }
            let old = string(&f["attributes"], k);
            if !new && old == value {
                continue;
            }
            let outside = unquoted(proof);
            let proof = if k == "subject" { proof } else { &outside };
            let next = if k == "deadline" {
                let Some(date) = deadline(db, value, proof, old) else {
                    return false;
                };
                date
            } else if whole(proof, value) {
                value.to_owned()
            } else if k == "actor" && new {
                continue;
            } else {
                return false;
            };
            if !new && old != next {
                if old.is_empty() {
                    if k == "deadline" && contains_date_hint(&body) {
                        return false;
                    }
                    additions.push_str(&format!(" · {k} {next}"))
                } else {
                    let Some(range) = unique_span(&body, old, k) else {
                        return false;
                    };
                    changes.push((range, next.clone()));
                }
            }
            f["attributes"][k] = json!(next);
        }
    }
    changes.sort_by_key(|(range, _)| std::cmp::Reverse(range.start));
    let mut limit = body.len();
    for (range, replacement) in changes {
        if range.end > limit {
            return false;
        }
        limit = range.start;
        body.replace_range(range, &replacement);
    }
    body.push_str(&additions);
    f["text"] = json!(body);
    string(f, "text").chars().count() <= 2000
}

type Outcome = (&'static str, Option<Value>);
fn failed(code: &'static str) -> Result<Outcome> {
    Ok((code, None))
}
fn mutate(db: &Connection, e: &Evidence, a: &Value, action: &str) -> Result<Outcome> {
    let m = &e.memory;
    let (enabled, writable) = state(db, &m.run)?;
    if !db
        .prepare("SELECT 1 FROM memory_state WHERE stamp=?")?
        .exists([&m.stamp])?
    {
        return failed("STALE");
    }
    if !writable {
        return failed("STALE");
    }
    let spaces = context::load(db, &m.run)?.spaces;
    let t = target(m, a);
    let delta = t
        .filter(|_| action == "save")
        .map(|old| proposed_delta(a, old));
    let a = delta.as_ref().unwrap_or(a);
    if (!a["targetCitation"].is_null() || m.selected.is_some()) && t.is_none() {
        return failed("TARGET_REQUIRED");
    }
    if action == "forget" {
        if m.intent != "forget" {
            return failed("NO_PERMISSION");
        }
        let Some(f) = t else {
            return failed("TARGET_REQUIRED");
        };
        if let Some(reason) = authorize_target(db, m, a, f)? {
            return failed(reason);
        }
        if db.execute(
            "DELETE FROM memory_facts WHERE id=? AND revision=?",
            params![string(f, "id"), f["revision"].as_i64()],
        )? != 1
        {
            return failed("STALE");
        }
        db.execute(
            "UPDATE memory_state SET generation=generation+1,stamp=lower(hex(randomblob(16)))",
            [],
        )?;
        db.execute(
            "UPDATE memory_runs SET generation=generation+1 WHERE run=?",
            [&m.run],
        )?;
        return Ok(("FORGOTTEN", Some(f.clone())));
    }
    if !enabled || m.intent == "forget" {
        return failed("DISABLED");
    }
    if action == "save" && replacement::conflicting_tail(&m.request) {
        return failed("UNSUPPORTED");
    }
    let explicit = m.intent == "save";
    let mut markers = vec![db
        .query_row("SELECT turn FROM chat_runs WHERE id=?", [&m.run], |r| {
            r.get::<_, String>(0)
        })
        .map(digest)?];
    let mut f = blank();
    if action == "set_preference" || !a["preference"].is_null() {
        let value = if action == "set_preference" {
            string(a, "value")
        } else {
            string(a, "preference")
        };
        let Some((_, group, _)) = PREFS.iter().find(|p| p.0 == value) else {
            return failed("INVALID_PREFERENCE");
        };
        let supported = preferences(&m.request);
        if !supported.contains(&value)
            || PREFS
                .iter()
                .any(|p| p.1 == *group && p.0 != value && supported.contains(&p.0))
            || ["attributes", "previous", "sourceCitation", "targetCitation"]
                .iter()
                .any(|k| !a[*k].is_null())
        {
            return failed("UNSUPPORTED");
        }
        let other = PREFS
            .iter()
            .find(|p| p.1 == *group && p.0 != value)
            .ok_or(Error::Changed)?
            .0;
        if let Some(id) = db
            .query_row(
                "SELECT id FROM memory_facts WHERE preference IN (?,?)",
                [value, other],
                |r| r.get::<_, String>(0),
            )
            .optional()?
        {
            f = fact(db, &id, &spaces)?.ok_or(Error::Changed)?;
            if !m
                .refs
                .iter()
                .any(|v| v["id"] == id && v["revision"] == f["revision"])
            {
                return failed("STALE");
            }
            if f["preference"] == value {
                return Ok(("ALREADY_CURRENT", Some(f)));
            }
        }
        f["text"] = json!(value);
        f["preference"] = json!(value);
    } else if let Some(request) = literal_replacement(m) {
        let Some(old) = t else {
            return failed("TARGET_REQUIRED");
        };
        if m.reply_date.is_some() || !a["quote"].is_null() && !whole(&m.request, string(a, "quote"))
        {
            return failed("PATCH_UNCLEAR");
        }
        if let Some(reason) = authorize_target(db, m, a, old)? {
            return failed(reason);
        }
        let Some(body) = request.apply(old, a) else {
            return failed("PATCH_UNCLEAR");
        };
        if old["text"] == body {
            return Ok(("ALREADY_CURRENT", Some(old.clone())));
        }
        f = old.clone();
        f["text"] = json!(body);
    } else {
        let proposed = string(a, "quote").trim();
        // KakDela binds a reconstructed update to the literal current USER.
        // Never store its paraphrase. Every changed field must still pass patch.
        let quote = if t.is_some() && a["sourceCitation"].is_null() && !whole(&m.request, proposed)
        {
            ""
        } else {
            proposed
        };
        if (t.is_none() || !quote.is_empty())
            && (!(5..=2000).contains(&quote.chars().count())
                || quote.contains('\0')
                || risky(quote))
        {
            return failed("UNSUPPORTED");
        }
        let statement = if explicit && t.is_none() {
            explicit_evidence(&m.request)
        } else {
            &m.request
        };
        let user = work_evidence(statement);
        let mut proof = user.as_str();
        let mut dep = None;
        if !a["sourceCitation"].is_null() {
            let handle = string(a, "sourceCitation").trim_start_matches("#citation-");
            let Some(r) = e.records.iter().find(|r| {
                r["citationId"] == handle
                    && matches!(string(r, "kind"), "note" | "journal")
                    && r["text"].is_string()
            }) else {
                return failed("INVALID_SOURCE");
            };
            proof = string(r, "text");
            if risky(proof)
                || t.is_some()
                || !grounded(proof, quote)
                || !grounded(quote, quote)
                || has(&norm(proof), &["запомни", "remember ", "forget ", "забудь"])
            {
                return failed("UNSUPPORTED");
            }
            let markdown:String=db.query_row("SELECT markdown FROM notes WHERE id=? AND workspace_id=? AND revision=? AND area='notes' AND deleted_at IS NULL",params![r["id"].as_str(),r["spaceId"].as_str(),r["revision"].as_i64()],|row|row.get(0))?;
            if !whole(&markdown, quote) {
                return failed("INVALID_SOURCE");
            }
            let d = json!({"id":r["id"],"kind":r["kind"],"revision":r["revision"],"spaceId":r["spaceId"],"hash":digest(markdown)});
            markers.push(digest(d.to_string()));
            dep = Some(d);
        } else if (explicit && (risky(statement) || user.trim_end().ends_with('?')))
            || (t.is_some() && user.trim_end().ends_with('?'))
            || (!explicit
                && !grounded(&m.request, quote)
                && !(t.is_some() && update_request(&m.request)))
        {
            return failed("UNSUPPORTED");
        }
        if dep.is_none()
            && !preferences(&m.request).is_empty()
            && has(
                &norm(quote),
                &[
                    "ответ",
                    "предпочита",
                    "answer",
                    "respond",
                    "reply",
                    "prefer",
                ],
            )
        {
            return failed("USE_PREFERENCE");
        }
        if dep.is_none()
            && !quote.is_empty()
            && !whole(&unquoted(statement), quote)
            && (!quote.contains(['«', '“', '"', '\'']) || unquoted(quote).trim().is_empty())
        {
            return failed("NO_EVIDENCE");
        }
        if !quote.is_empty() && !whole(proof, quote) {
            return failed("NO_EVIDENCE");
        }
        let evidence = if let Some(reply) = m.reply_date.as_deref() {
            if a["attributes"]
                .as_object()
                .is_none_or(|fields| fields.len() != 1 || !fields.contains_key("deadline"))
            {
                return failed("PATCH_UNCLEAR");
            }
            reply
        } else if quote.is_empty() {
            proof
        } else {
            quote
        };
        if t.is_none()
            && a["attributes"]["deadline"].is_string()
            && has(&norm(quote), &[" and ", " и "])
            && ["both", "оба", "обе"].iter().any(|w| whole(quote, w))
        {
            return failed("AMBIGUOUS");
        }
        if let Some(old) = t {
            if !old["preference"].is_null() {
                return failed("AMBIGUOUS");
            }
            if let Some(reason) = authorize_target(db, m, a, old)? {
                return failed(reason);
            }
            if !a["attributes"].as_object().is_some_and(|o| !o.is_empty()) && old["text"] != quote {
                return failed("ATTRIBUTES_REQUIRED");
            }
            f = old.clone();
            if let Some((field, previous)) = replacement::typed_previous(&m.request, old, a) {
                // This is the verified preimage for patch(), not a separate
                // write. A failed patch or stale revision persists neither.
                f["attributes"][field] = json!(previous);
            } else if replacement::needs_typed_previous(&m.request, old, a) {
                return failed("PATCH_UNCLEAR");
            }
            if !patch(db, a, evidence, &mut f, false) {
                return failed("PATCH_UNCLEAR");
            }
            if f["attributes"] == old["attributes"] && dep.is_none() {
                return Ok(("ALREADY_CURRENT", Some(f)));
            }
        } else {
            if m.rejected_patch
                || a["previous"].as_object().is_some_and(|o| !o.is_empty())
                || has(
                    &norm(&m.request),
                    &[
                        "переносим",
                        "переносится",
                        "новый срок",
                        "срок измен",
                        "срок теперь",
                        "изменили срок",
                        "new deadline",
                        "moved to",
                        "перенеси",
                        "перенес",
                        "вместо",
                        "измени срок",
                        "обнови",
                        "reschedule",
                        "instead of",
                        "change the deadline",
                    ],
                )
            {
                return failed("TARGET_REQUIRED");
            }
            let Some(space) = dep
                .as_ref()
                .and_then(|d| d["spaceId"].as_str())
                .or_else(|| {
                    if spaces.len() == 1 {
                        Some(&spaces[0])
                    } else {
                        None
                    }
                })
            else {
                return failed("SCOPE_REQUIRED");
            };
            f["spaceId"] = json!(space);
            f["text"] = json!(quote);
            if !patch(db, a, evidence, &mut f, true) {
                return failed("NO_EVIDENCE");
            }
            let key = content(&f["spaceId"], quote);
            if let Some((id, rev)) = db
                .query_row(
                    "SELECT id,revision FROM memory_facts WHERE fingerprint=?",
                    [key],
                    |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)),
                )
                .optional()?
            {
                let live = fact(db, &id, &spaces)?;
                if let Some(old) = live {
                    if dep.is_none() && old["dependencies"] == json!([]) {
                        db.execute(
                            "INSERT OR IGNORE INTO memory_origins VALUES(?,?)",
                            params![id, markers[0]],
                        )?;
                        return Ok(("ALREADY_CURRENT", Some(old)));
                    }
                }
                f["id"] = json!(id);
                f["revision"] = json!(rev);
            } else {
                let mut stmt=db.prepare("SELECT attributes FROM memory_facts f JOIN memory_origins o ON o.fact=f.id WHERE o.marker=? AND f.space=? LIMIT 13")?;
                for row in stmt.query_map(params![markers[0], space], |r| r.get::<_, String>(0))? {
                    let attrs: Value = serde_json::from_str(&row?).map_err(|_| Error::Storage)?;
                    let same = |k: &str| {
                        attrs[k].is_string()
                            && (attrs[k] == f["attributes"][k] || whole(quote, string(&attrs, k)))
                    };
                    if (same("subject") && (same("actor") || same("deadline")))
                        || (!f["attributes"]["subject"].is_string()
                            && (same("actor") || same("deadline")))
                    {
                        return failed("TARGET_REQUIRED");
                    }
                }
            }
        }
        if let Some(d) = dep {
            if d["spaceId"] != f["spaceId"] {
                return failed("SCOPE_REQUIRED");
            }
            let deps = f["dependencies"].as_array_mut().ok_or(Error::Changed)?;
            if !deps.contains(&d) {
                deps.push(d)
            }
            if deps.len() > 12 {
                return failed("LIMIT");
            }
        }
    }
    let code = if f["revision"] == 0 {
        "SAVED"
    } else {
        "UPDATED"
    };
    match store::save(db, f, &markers, explicit)? {
        Some(f) => Ok((code, Some(f))),
        None => failed("SUPPRESSED"),
    }
}

fn message(code: &str, ru: bool) -> &'static str {
    let (r, en) = match code {
        "SAVED" => ("Запомнил.", "Remembered."),
        "UPDATED" => ("Обновил.", "Updated."),
        "ALREADY_CURRENT" => ("Уже сохранено.", "Already saved."),
        "NOT_FOUND" => (
            "Не нашёл такого факта в памяти.",
            "I found no matching memory.",
        ),
        "FORGOTTEN" => ("Забыл.", "Forgotten."),
        "DISABLED" => (
            "Память выключена. Ничего не сохранил.",
            "Memory is off. Nothing saved.",
        ),
        "PATCH_UNCLEAR" | "ATTRIBUTES_REQUIRED" => (
            "Уточните, какое значение нужно заменить и на что. Это изменение не внесено.",
            "Which value should I replace, and with what? This change was not made.",
        ),
        "AMBIGUOUS" | "TARGET_REQUIRED" => (
            "Уточните, какую именно договорённость вы имеете в виду. Это изменение не внесено.",
            "Which agreement do you mean? This change was not made.",
        ),
        "SCOPE_REQUIRED" => (
            "Выберите конкретное пространство для этого факта.",
            "Select a specific workspace for this fact.",
        ),
        "UNKNOWN" | "PENDING" => (
            "Не удалось подтвердить результат.",
            "The result could not be confirmed.",
        ),
        _ => (
            "Это изменение памяти не выполнено.",
            "This memory change was not made.",
        ),
    };
    if ru {
        r
    } else {
        en
    }
}

// This guard only selects the presentation after admission and commit.
// A partial quote must leave room for a separate, possibly unfamiliar task.
fn standalone_agreement(request: &str, saved: &str) -> bool {
    let request = request.trim().trim_end_matches(['.', '!']);
    if request.contains(['.', '!', '?', '\n', ';']) {
        return false;
    }
    let whole = norm(request);
    let fact = norm(saved.trim().trim_end_matches(['.', '!']));
    !fact.is_empty()
        && whole.strip_suffix(&fact).is_some_and(|prefix| {
            matches!(
                prefix.trim(),
                "" | "we agreed that"
                    | "we agreed"
                    | "мы договорились, что"
                    | "мы договорились"
                    | "мы согласовали, что"
                    | "окончательно согласовали, что"
            )
        })
}

pub fn handle(db: &Connection, e: &mut Evidence, args: &Value, call: &str) -> Result<Value> {
    let run = e.memory.run.clone();
    if args.as_object().is_none_or(|fields| fields.len() != 1)
        || string(args, "requestJson").len() > 12000
    {
        return Err(Error::InvalidRequest);
    }
    let a: Value = super::super::structured_proof::unique_json(string(args, "requestJson"))
        .ok_or(Error::InvalidRequest)?;
    let action = match string(&a, "action") {
        "remember_memory" => "save",
        "search_memory" => "search",
        "forget_memory" => "forget",
        "check_memory_operation" => "check",
        "skip_memory" => "skip",
        other => other,
    };
    active(db, &run)?;
    e.check(db)?;
    e.memory.finish = false;
    if action == "search" {
        let q = string(&a, "query");
        if q.is_empty() || q.chars().count() > 500 {
            return Err(Error::InvalidRequest);
        }
        return search(db, e, q, false);
    }
    if action == "check" {
        let id = string(&a, "operationId");
        Uuid::parse_str(id).map_err(|_| Error::InvalidRequest)?;
        let exists=db.prepare("SELECT 1 FROM memory_operations o JOIN chat_runs r ON r.id=o.run JOIN chat_turns t ON t.id=r.turn WHERE o.id=? AND t.conversation=?")?.exists(params![id,e.conversation])?;
        return if exists {
            db.execute("UPDATE memory_operations SET status='FAILED',code='NOT_COMMITTED' WHERE id=? AND status='PENDING'",[id])?;
            let result = receipt(db, id)?;
            let ru = e.memory.request.chars().any(|c| ('А'..='я').contains(&c));
            e.memory
                .feedback
                .push(message(string(&result, "code"), ru).to_owned());
            Ok(result)
        } else {
            Ok(json!({"status":"UNKNOWN"}))
        };
    }
    if matches!(action, "save" | "set_preference")
        && (e.external
            || e.historical.iter().any(|r| {
                super::super::context::Evidence::calendar_dependency(db, r).unwrap_or(true)
            })
            || e.reads.iter().any(|(q, _)| q.calendar_proof.is_some()))
    {
        return Err(Error::Changed);
    }
    if !matches!(action, "save" | "forget" | "set_preference" | "skip") {
        return Err(Error::InvalidRequest);
    }
    if action == "skip" {
        db.execute("UPDATE memory_runs SET decision=NULL WHERE run=?", [&run])?;
        e.memory.required = false;
        return Ok(json!({"status":"SKIPPED"}));
    }
    let hash = digest(json!([run, call]).to_string());
    let id = Uuid::parse_str(&hash[..32])
        .map_err(|_| Error::Changed)?
        .to_string();
    let fingerprint = digest(a.to_string());
    let inserted = db.execute(
        "INSERT OR IGNORE INTO memory_operations(id,run,action,fingerprint,status)
         VALUES(?,?,?,?,'PENDING')",
        params![id, run, action, fingerprint],
    )?;
    if inserted == 0 {
        if !db
            .prepare("SELECT 1 FROM memory_operations WHERE id=? AND fingerprint=? AND run=?")?
            .exists(params![id, fingerprint, run])?
        {
            return Err(Error::Changed);
        }
        return receipt(db, &id);
    }
    let tx = db.unchecked_transaction()?;
    active(&tx, &run)?;
    e.check(&tx)?;
    let (code, f) =
        if action == "forget" && e.memory.intent == "forget" && e.memory.candidates.is_empty() {
            ("NOT_FOUND", None)
        } else {
            mutate(&tx, e, &a, action)?
        };
    let status = if f.is_some() { "SUCCEEDED" } else { "FAILED" };
    tx.execute(
        "UPDATE memory_operations SET status=?,code=?,fact=?,revision=? WHERE id=?",
        params![
            status,
            code,
            f.as_ref().map(|f| string(f, "id")),
            f.as_ref().and_then(|f| f["revision"].as_i64()),
            id
        ],
    )?;
    let m = &mut e.memory;
    let choices = if matches!(
        code,
        "AMBIGUOUS" | "TARGET_REQUIRED" | "PATCH_UNCLEAR" | "ATTRIBUTES_REQUIRED"
    ) {
        choices(&tx, m, &a)?
    } else {
        None
    };
    tx.execute(
        "UPDATE memory_runs SET decision=NULL,choices=? WHERE run=?",
        params![choices, run],
    )?;
    tx.commit()?;
    let receipt = receipt(db, &id)?;
    // A standalone agreement already has its answer in the operation
    // receipt. Never substitute a search neighbour for an acknowledgement.
    m.automatic_saved |= m.required
        && m.intent.is_empty()
        && action == "save"
        && m.selected.is_none()
        && a["targetCitation"].is_null()
        && a["sourceCitation"].is_null()
        && a["previous"].is_null()
        && matches!(code, "SAVED" | "ALREADY_CURRENT")
        && f.as_ref().is_some_and(|fact| {
            fact["preference"].is_null()
                && norm(string(fact, "text")) == norm(string(&a, "quote"))
                && standalone_agreement(&m.request, string(fact, "text"))
        });
    m.required = false;
    if f.is_some() {
        m.stamp = db.query_row("SELECT stamp FROM memory_state", [], |r| r.get(0))?;
    }
    let ru = m.request.chars().any(|c| ('А'..='я').contains(&c));
    let detail = match a["value"].as_str() {
        Some("SHORT" | "DETAILED") => {
            if ru {
                "Длина ответа"
            } else {
                "Answer length"
            }
        }
        Some("RUSSIAN" | "ENGLISH") => {
            if ru {
                "Язык ответа"
            } else {
                "Answer language"
            }
        }
        Some("LISTS" | "PROSE") => {
            if ru {
                "Формат ответа"
            } else {
                "Answer format"
            }
        }
        _ => "",
    };
    let feedback = message(code, ru);
    m.feedback.push(if detail.is_empty() {
        feedback.to_owned()
    } else {
        format!("{detail} — {feedback}")
    });
    if let Some(f) = f {
        if let Some(p) = f["preference"].as_str() {
            m.resolved.push(p.into())
        }
        if code == "FORGOTTEN" || code == "UPDATED" {
            m.reset = true;
            // Other preference groups from the same authorized snapshot are still
            // needed when the user replaces several dimensions in one turn.
            m.refs
                .retain(|r| r["spaceId"].is_null() && r["id"] != f["id"] && code != "FORGOTTEN");
            m.candidates.clear();
            m.frames.clear();
            m.used = 0;
            e.records.retain(|v| v["kind"] != "memory");
            for s in &mut e.sources {
                if s["kind"] == "memory" {
                    *s = Value::Null
                }
            }
            e.historical.clear();
        }
        if code != "FORGOTTEN" {
            m.refs.push(reference(&f, false))
        }
        m.corrected_work |=
            code == "UPDATED" && action == "save" && a["targetCitation"].is_string();
        m.finish = !m.failed
            && !mixed(&m.request)
            && (((m.intent == "save"
                || (m.corrected_work && (code == "UPDATED" || action == "set_preference")))
                && a["finish"] == true
                && preferences(&m.request)
                    .iter()
                    .all(|p| m.resolved.iter().any(|v| v == p)))
                || code == "FORGOTTEN");
    } else {
        m.failed = true;
        m.rejected_patch |= action == "save"
            && (!a["targetCitation"].is_null()
                || a["previous"].as_object().is_some_and(|p| !p.is_empty()));
    }
    Ok(receipt)
}

pub fn readback(db: &Connection, row: &mut Value) -> Result<()> {
    if !matches!(string(row, "status"), "stopped" | "interrupted" | "failed") {
        return Ok(());
    }
    let ru = string(row, "text")
        .chars()
        .any(|c| ('А'..='я').contains(&c));
    let mut stmt = db.prepare(
        "SELECT coalesce(code,status) FROM memory_operations WHERE run=? ORDER BY rowid",
    )?;
    let messages = stmt
        .query_map([string(row, "run")], |r| r.get::<_, String>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    if !messages.is_empty() {
        row["answer"] = json!(messages
            .iter()
            .map(|code| message(code, ru))
            .collect::<Vec<_>>()
            .join(" "));
    }
    Ok(())
}
