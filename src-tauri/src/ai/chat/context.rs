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
        || jiff::tz::TimeZone::get(zone).is_err()
    {
        return Err(Error::InvalidRequest);
    }
    db.execute("INSERT INTO chat_context(run,revision,spaces,zone,today) SELECT ?1,?2,json_group_array(id ORDER BY id),?3,?4 FROM workspaces WHERE ?5='ALL_SPACES' OR id=?5",params![run,rev,zone,today,scope])?;
    db.execute("INSERT INTO chat_dav_scope SELECT ?1,calendar_id,workspace_id,revision FROM dav_chat_access
        WHERE workspace_id IN (SELECT value FROM chat_context,json_each(spaces) WHERE run=?1)",[run])?;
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
    pub memory: memory::Session,
    pub catalogue: Vec<files::Key>,
    pub files: Vec<files::Key>,
    pub media: Vec<(String, String, String, String)>,
    pub historical: Vec<String>,
    pub ceiling: String,
    pub web_history: bool,
    pub web_planned: bool,
    pub conversation: String,
    pub prepared: super::actions::Prepared,
    pub external: bool,
    pub local_meetings_only: bool,
    pub meeting_unavailable: bool,
    pub empty_meeting_selection: bool,
    pub unavailable_workspace_read: bool,
    pub unknown_note_dates: bool,
    pub workspace_source_limit: bool,
    pub reads: Vec<(Query, String)>,
    // Each interval belongs to one complete native read, never stitched pages.
    pub(super) whole_notes: Vec<std::ops::Range<usize>>,
    pub records: Vec<Value>,
    pub sources: Vec<Value>,
}
impl Evidence {
    // A grant present at admission is not in itself a dependency of a
    // file, memory or structure-only answer. Each parent proof is checked
    // separately in chronological order, including for a transitive read.
    pub fn calendar_dependency(db: &Connection, previous: &str) -> Result<bool> {
        Ok(db.query_row("SELECT coalesce(json_extract(proof,'$.external'),0)
          OR EXISTS(SELECT 1 FROM json_each(proof,'$.reads') WHERE json_type(value,'$.calendarProof')='text')
          FROM chat_proofs WHERE run=?",[previous],|r|r.get(0)).optional()?.unwrap_or(true))
    }
    pub fn covers(&self, db: &Connection, previous: &str) -> Result<bool> {
        if !Self::calendar_dependency(db, previous)? {
            return Ok(true);
        }
        Ok(!db
            .prepare(
                "SELECT calendar_id,workspace_id,revision FROM chat_dav_scope WHERE run=?
            EXCEPT SELECT calendar_id,workspace_id,revision FROM chat_dav_live WHERE run=?",
            )?
            .exists(params![previous, self.ceiling])?)
    }
    pub fn private(&self) -> bool {
        !self.reads.is_empty()
            || !self.files.is_empty()
            || self.records.iter().any(|r| r["kind"] == "memory")
    }
    // KakDela evidenceReviewEligible and the conversation-level reviewAllowed
    // fence. A tool call without a successful read does not qualify.
    pub fn research_review(&self, web_enabled: bool) -> bool {
        !self.reads.is_empty()
            && !web_enabled
            && self.catalogue.is_empty()
            && self.files.is_empty()
            && self.media.is_empty()
            && self.prepared.plans.is_empty()
            && self.prepared.catalogue.is_empty()
            && !self.memory.called
            && self.memory.refs.is_empty()
            && self.memory.selected.is_none()
            && !self.web_history
            && !self.web_planned
    }
    pub fn persist(&self, db: &Connection, run: &str) -> Result<()> {
        if !self.private() && self.historical.is_empty() && self.memory.refs.is_empty() {
            return Ok(());
        }
        let reads = self
            .reads
            .iter()
            .map(|(q, h)| json!({"name":q.name,"args":q.args,"interval":q.interval,"calendarProof":q.calendar_proof,"hash":h}))
            .collect::<Vec<_>>();
        db.execute("UPDATE chat_context SET private=1 WHERE run=?", [run])?;
        db.execute(
            "INSERT INTO chat_proofs VALUES(?,?)",
            params![
                run,
                json!({"external":self.external,"calendarAccessNotice":self.local_meetings_only || self.meeting_unavailable,"memory":self.memory.refs,"reads":reads,"files":self.files,"media":self.media,"history":self.historical}).to_string()
            ],
        )?;
        Ok(())
    }
    pub fn check(&self, db: &Connection) -> Result<()> {
        if !self.memory.run.is_empty() {
            memory::state(db, &self.memory.run)?;
            memory::validate(db, &self.memory.run, &self.memory.refs)?;
        }
        check_media(db, &self.conversation, &self.media)?;
        for k in &self.files {
            files::resolve(db, &self.conversation, k)?;
        }
        let mut valid = std::collections::HashSet::new();
        for r in &self.historical {
            if !self.covers(db, r)? {
                return Err(Error::Changed);
            }
            prove(db, &self.conversation, r, &valid, true)?;
            valid.insert(r.clone());
        }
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
        run.guarded(|db| q.bind(db, &run.id).map_err(|_| Error::Changed))?;
        if let Some((from, to)) = &q.window {
            let data = run.guarded(|db| schedule(db, &q.spaces))?;
            let mut interval = run
                .project(
                    json!({"kind":"calendar","data":data,"zone":scope.zone,"from":from,"to":to}),
                )
                .await?;
            for key in ["timeMin", "timeMax"] {
                if interval[key]
                    .as_str()
                    .is_none_or(|v| v.len() != 24 || !v.ends_with('Z'))
                {
                    return Err(Error::InvalidRequest);
                }
            }
            if !interval["batches"].is_array() {
                return Err(Error::InvalidRequest);
            }
            run.guarded(|db| {
                if schedule(db, &q.spaces)? != data {
                    return Err(Error::Changed);
                }
                interval["seriesStamp"] = json!(q.series_stamp(db).map_err(|_| Error::Changed)?);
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
        self.empty_meeting_selection = (self.reads.is_empty() || self.empty_meeting_selection)
            && (result["emptySelection"] == true || result["scope"] == "NO_AUTHORIZED_MEETINGS");
        self.local_meetings_only |= result["scope"] == "LOCAL_MEETINGS_ONLY";
        self.meeting_unavailable |= result["scope"] == "NO_AUTHORIZED_MEETINGS";
        self.external |= result["scope"] == "AUTHORIZED_LOCAL_MEETINGS";
        if name == "read_note_content"
            && q.args["noteId"].is_string()
            && q.args["heading"].is_null()
            && q.args["cursor"].is_null()
            && result["complete"] == true
            && result["accuracy"] == "EXACT"
            && result["nextCursor"].is_null()
            && result["hasMore"] != true
        {
            if let Some(items) = result["items"].as_array().filter(|items| {
                !items.is_empty()
                    && self.sources.len() + items.len() <= 48
                    && items
                        .iter()
                        .all(|r| r["kind"] == "note" && r["id"] == q.args["noteId"])
            }) {
                let start = self.records.len();
                self.whole_notes.push(start..start + items.len());
            }
        }
        self.reads
            .push((q, crate::ai::jobs::digest(result.to_string())));
        self.unknown_note_dates |= result["coverageLimit"] == "UNKNOWN_DATES";
        let remaining = 48usize.saturating_sub(self.sources.len());
        let items = result["items"]
            .as_array_mut()
            .ok_or(Error::InvalidResponse)?;
        if items.len() > remaining {
            items.truncate(remaining);
            self.workspace_source_limit = true;
            result["complete"] = json!(false);
            result["accuracy"] = json!("PARTIAL");
            result["hasMore"] = json!(false);
            result["nextCursor"] = Value::Null;
            if result["coverageLimit"].is_null() {
                result["coverageLimit"] = json!("source_limit");
            } else {
                result["sourceLimit"] = json!(true);
            }
        }
        for record in result["items"]
            .as_array_mut()
            .ok_or(Error::InvalidResponse)?
        {
            if record["kind"] == "aggregate" {
                if record["count"].is_null() && !record["knownCount"].is_number() {
                    // There is no numeric fact to cite when coverage is insufficient.
                    continue;
                }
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
            self.sources.push(json!({"kind":record["kind"],"id":record["id"],"spaceId":record["spaceId"],"title":title,"revision":record["revision"],"start":record["start"],"computed":record["computed"],"allDay":record["allDay"]}));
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

fn check_media(
    db: &Connection,
    id: &str,
    proofs: &[(String, String, String, String)],
) -> Result<()> {
    for (run, file, step, sha) in proofs {
        let text: String = db
            .query_row(
                "SELECT s.result FROM chat_stages s JOIN chat_files f ON f.id=s.file
      JOIN chat_runs r ON r.id=s.run JOIN chat_turns t ON t.id=r.turn
      WHERE s.run=? AND s.file=? AND s.step=? AND s.sha=? AND s.state='completed'
      AND f.owner=? AND f.owner=t.conversation AND f.media=1",
                params![run, file, step, sha, id],
                |r| r.get(0),
            )
            .optional()?
            .ok_or(Error::Changed)?;
        if crate::ai::jobs::digest(text) != *sha {
            return Err(Error::Changed);
        }
    }
    Ok(())
}

// Dependencies form a bounded DAG in conversation order. Never recursively
// follow an arbitrary graph from a restored database.
pub fn prove(
    db: &Connection,
    id: &str,
    run: &str,
    prior: &std::collections::HashSet<String>,
    reads: bool,
) -> Result<()> {
    prove_run(db, id, run, prior, Replay::Current { reads })
}

enum Replay {
    Current { reads: bool },
    MeetingNavigation,
}

// Only historical meeting navigation may compare the old wire shape. Never
// authorize model history, a new answer or an action with a legacy digest.
fn legacy_navigation_match(q: &Query, mut live: Value, expected: &Value) -> bool {
    if !q.args["cursor"].is_null() || !live["nextCursor"].is_null() {
        return false;
    }
    let plain_tasks = q.kind == "task"
        && matches!(q.name.as_str(), "find_tasks" | "find_entities")
        && q.args["boardOnly"] != true
        && q.args["unassigned"] != true
        && live["complete"] == true;
    let meeting_count = q.kind == "meeting" && q.name == "aggregate_entities";
    if !plain_tasks && !meeting_count {
        return false;
    }
    let Some(fields) = live.as_object_mut() else {
        return false;
    };
    fields.remove("selectionDigest");
    if plain_tasks {
        fields.remove("hasMore");
    }
    crate::ai::jobs::digest(live.to_string()) == *expected
}

fn prove_run(
    db: &Connection,
    id: &str,
    run: &str,
    prior: &std::collections::HashSet<String>,
    replay: Replay,
) -> Result<()> {
    let reads = !matches!(replay, Replay::Current { reads: false });
    let raw:String=db.query_row("SELECT proof FROM chat_proofs p JOIN chat_runs r ON r.id=p.run JOIN chat_turns t ON t.id=r.turn JOIN chat_scope s ON s.conversation=t.conversation JOIN chat_context c ON c.run=p.run WHERE p.run=? AND t.conversation=? AND r.status='completed' AND s.revision=c.revision AND c.spaces=(SELECT json_group_array(id ORDER BY id) FROM workspaces WHERE s.scope='ALL_SPACES' OR id=s.scope)",params![run,id],|r|r.get(0)).optional()?.ok_or(Error::Changed)?;
    let proof: Value = serde_json::from_str(&raw).map_err(|_| Error::Changed)?;
    if let Some(refs) = proof.get("memory") {
        memory::validate(db, run, refs.as_array().ok_or(Error::Changed)?)?;
    }
    let media: Vec<(String, String, String, String)> =
        serde_json::from_value(proof["media"].clone()).map_err(|_| Error::Changed)?;
    check_media(db, id, &media)?;
    if proof["history"]
        .as_array()
        .ok_or(Error::Changed)?
        .iter()
        .any(|r| !prior.contains(r.as_str().unwrap_or_default()))
    {
        return Err(Error::Changed);
    }
    let scope = load(db, run)?;
    for k in serde_json::from_value::<Vec<files::Key>>(proof["files"].clone())
        .map_err(|_| Error::Changed)?
    {
        files::resolve(db, id, &k)?;
    }
    if reads
        || proof["external"] == true
        || proof["reads"]
            .as_array()
            .is_some_and(|v| v.iter().any(|d| d["calendarProof"].is_string()))
    {
        for d in proof["reads"].as_array().ok_or(Error::Changed)? {
            let mut q = Query::parse(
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
            let live = q.run(db).map_err(|_| Error::Changed)?;
            if crate::ai::jobs::digest(live.to_string()) != d["hash"]
                && !(matches!(replay, Replay::MeetingNavigation)
                    && legacy_navigation_match(&q, live, &d["hash"]))
            {
                return Err(Error::Changed);
            }
        }
    }
    Ok(())
}

pub fn proof_digest(db: &Connection, run: &str) -> Result<Option<String>> {
    let raw: Option<String> = db
        .query_row("SELECT proof FROM chat_proofs WHERE run=?", [run], |r| {
            r.get(0)
        })
        .optional()?;
    Ok(raw.map(crate::ai::jobs::digest))
}
pub fn check_action(db: &Connection, run: &str, plan: &Value) -> Result<()> {
    if let Some(expected) = plan.get("proofDigest") {
        if json!(proof_digest(db, run)?) != *expected {
            return Err(Error::Changed);
        }
    }
    if !db
        .prepare("SELECT 1 FROM chat_proofs WHERE run=?")?
        .exists([run])?
    {
        return Ok(());
    }
    let id = replay(db, run)?.ok_or(Error::Changed)?;
    let mut valid = std::collections::HashSet::new();
    let mut stmt=db.prepare("SELECT r.id FROM chat_turns t JOIN chat_runs r ON r.turn=t.id WHERE t.conversation=? AND status='completed' ORDER BY seq")?;
    for r in stmt.query_map([&id], |r| r.get::<_, String>(0))? {
        let r = r?;
        if r == run {
            return prove(db, &id, run, &valid, false);
        }
        if prove(db, &id, &r, &valid, true).is_ok() {
            valid.insert(r);
        }
    }
    Err(Error::Changed)
}

// A historical citation remains a navigation aid for a live identity in its
// original workspace, even if its old query digest no longer verifies. It
// cannot open a workspace excluded by either the run or the current composer.
pub fn check_workspace_source(db: &Connection, run: &str, source: &Value) -> Result<()> {
    let space = source["spaceId"].as_str().ok_or(Error::Changed)?;
    let allowed: bool = db.query_row(
        "SELECT EXISTS(SELECT 1 FROM chat_runs r
          JOIN chat_turns t ON t.id=r.turn
          LEFT JOIN chat_context c ON c.run=r.id
          LEFT JOIN chat_scope s ON s.conversation=t.conversation
          WHERE r.id=?1
          AND (c.run IS NULL OR ?2 IN (SELECT value FROM json_each(c.spaces)))
          AND (s.scope IS NULL OR s.scope='ALL_SPACES' OR s.scope=?2))",
        params![run, space],
        |r| r.get(0),
    )?;
    if allowed {
        Ok(())
    } else {
        Err(Error::Changed)
    }
}

pub fn meeting_source(db: &Connection, run: &str, source: &Value) -> Result<Value> {
    if let Ok(local) = crate::store::work::resolve(db, source) {
        return Ok(local);
    }
    let id = replay(db, run)?.ok_or(Error::Changed)?;
    let mut valid = std::collections::HashSet::new();
    let mut stmt=db.prepare("SELECT r.id FROM chat_turns t JOIN chat_runs r ON r.turn=t.id WHERE t.conversation=? AND status='completed' ORDER BY seq")?;
    for r in stmt.query_map([&id], |r| r.get::<_, String>(0))? {
        let r = r?;
        if prove_run(db, &id, &r, &valid, Replay::MeetingNavigation).is_ok() {
            valid.insert(r.clone());
        }
        if r == run {
            break;
        }
    }
    if !valid.contains(run) {
        return Err(Error::Changed);
    }
    let space = source["spaceId"].as_str().ok_or(Error::Changed)?;
    if !load(db, run)?.spaces.iter().any(|w| w == space) {
        return Err(Error::Changed);
    }
    if source["computed"] == true {
        return Ok(
            json!({"spaceId":space,"start":source["start"],"allDay":source["allDay"],"computed":true}),
        );
    }
    let (start,day):(String,bool)=db.query_row("SELECT e.start,e.all_day FROM active_events e JOIN chat_dav_live a USING(calendar_id) WHERE a.run=? AND a.workspace_id=? AND e.id=?",params![run,space,source["id"].as_str()],|r|Ok((r.get(0)?,r.get(1)?))).optional()?.ok_or(Error::Changed)?;
    Ok(json!({"spaceId":space,"meeting":source["id"],"start":start,"allDay":day}))
}

// Count the visible text of ordinary Markdown prose. Formatting can
// divide a word, so count only after reconstructing the text. Link
// destinations, embedded content and code never supply words or commands.
fn prose_word_count(markdown: &str) -> Option<usize> {
    use pulldown_cmark::{Event, LinkType, Parser, Tag, TagEnd};
    let mut visible = String::new();
    let mut link = false;
    let mut prose = false;
    for event in Parser::new(markdown) {
        match event {
            Event::Text(text) => {
                prose |= !link && text.chars().any(char::is_alphabetic);
                visible.push_str(&text);
            }
            Event::Start(Tag::Paragraph | Tag::Heading { .. } | Tag::Emphasis | Tag::Strong)
            | Event::End(TagEnd::Strong | TagEnd::Emphasis) => {}
            Event::End(TagEnd::Paragraph | TagEnd::Heading(_))
            | Event::SoftBreak
            | Event::HardBreak => visible.push(' '),
            Event::Start(Tag::Link {
                link_type: LinkType::Inline,
                ..
            }) => link = true,
            Event::End(TagEnd::Link) => link = false,
            _ => return None,
        }
    }
    if !prose && !markdown.trim().is_empty() {
        return None;
    }
    visible.split_whitespace().try_fold(0, |n, token| {
        let word = token.trim_matches([
            '.', ',', '!', '?', ':', ';', '"', '«', '»', '“', '”', '(', ')',
        ]);
        (!word.is_empty() && word.chars().all(char::is_alphabetic)).then_some(n + 1)
    })
}

impl Evidence {
    pub(super) fn note_word_count(
        &mut self,
        run: &Run<'_>,
        scope: &Scope,
        question: &str,
        draft: &str,
    ) -> Result<Option<String>> {
        let Some(id) = super::answer::word_count_source(draft) else {
            return Ok(None);
        };
        if !self.prepared.plans.is_empty()
            || !self.files.is_empty()
            || !self.catalogue.is_empty()
            || !self.media.is_empty()
            || !self.memory.feedback.is_empty()
            || self.web_planned
        {
            return Ok(None);
        }
        // The title comes from the issued record, never the draft. It
        // must be the sole quoted name in the original user request.
        let mut quotes = question.match_indices(['"', '«', '»', '“', '”']);
        let open = quotes.next();
        let close = quotes.next();
        let (name, ru) = match (open, close, quotes.next()) {
            (Some((i, left)), Some((j, right)), None)
                if matches!((left, right), ("\"", "\"") | ("«", "»") | ("“", "”")) =>
            {
                let ru = question[..i]
                    .chars()
                    .chain(question[j..].chars())
                    .any(|c| ('А'..='я').contains(&c));
                (&question[i + left.len()..j], ru)
            }
            _ => ("", question.chars().any(|c| ('А'..='я').contains(&c))),
        };
        let incomplete = || {
            Some(
                if ru {
                    "Не удалось подтвердить полный текст одной заметки для подсчёта слов."
                } else {
                    "I couldn't verify the complete text of a single note to count its words."
                }
                .to_owned(),
            )
        };
        let title = name.to_lowercase();
        if self.workspace_source_limit
            || self.unavailable_workspace_read
            || title.is_empty()
            || title.len() > 200
            || title.trim() != title
            || title.contains(['\n', '\r', '\0'])
        {
            return Ok(incomplete());
        }
        let Some(items) = self
            .whole_notes
            .iter()
            .filter_map(|range| self.records.get(range.clone()))
            .find(|items| items.iter().any(|r| r["citationId"] == id))
        else {
            return Ok(incomplete());
        };
        let Some(note) = items.first() else {
            return Ok(incomplete());
        };
        let mut text = String::new();
        let mut offset = 0;
        for item in items {
            let Some(part) = item["text"].as_str() else {
                return Ok(incomplete());
            };
            if item["kind"] != "note"
                || item["id"] != note["id"]
                || item["revision"] != note["revision"]
                || item["spaceId"] != note["spaceId"]
                || item["start"] != offset
                || item["title"]
                    .as_str()
                    .is_none_or(|s| s.to_lowercase() != title)
            {
                return Ok(incomplete());
            }
            offset += part.encode_utf16().count();
            text.push_str(part);
        }
        let Some(words) = prose_word_count(&text) else {
            return Ok(Some(
                if ru {
                    "Для такой записи нельзя надёжно определить число слов."
                } else {
                    "I can't reliably count the words in this note format."
                }
                .to_owned(),
            ));
        };

        // Check exact titles in a complete search of the frozen scope, not
        // just the IDs selected by the provider. Persist this query too so
        // a new namesake invalidates the proof before publication.
        let (query, result) = run.guarded(|db| {
            let mut query = Query::parse(
                db,
                scope,
                "find_entities",
                json!({"query":title,"limit":20}),
            )
            .map_err(|_| Error::Changed)?;
            query.bind(db, &self.ceiling).map_err(|_| Error::Changed)?;
            let result = query.run(db).map_err(|_| Error::Changed)?;
            Ok((query, result))
        })?;
        let items = result["items"].as_array().ok_or(Error::Changed)?;
        let mut exact = items.iter().filter(|item| {
            item["kind"] == "note"
                && item["title"]
                    .as_str()
                    .is_some_and(|s| s.to_lowercase() == title)
        });
        if result["complete"] != true
            || exact.next().is_none_or(|item| item["id"] != note["id"])
            || exact.next().is_some()
        {
            return Ok(incomplete());
        }
        self.reads
            .push((query, crate::ai::jobs::digest(result.to_string())));
        let label = if ru { "Слов" } else { "Word count" };
        Ok(Some(format!("{label}: {words} [source](#citation-{id})")))
    }
}
