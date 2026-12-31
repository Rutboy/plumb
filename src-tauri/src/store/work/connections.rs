//! Directional wiki and Journal links. Identity is the stored binding at
//! the editor's occurrence ordinal. A title never grants access to a target.
use super::*;
use crate::model::WikiBinding;
use rquickjs::{Context, Function, Runtime};
use std::time::{Duration, Instant};

#[derive(serde::Deserialize)]
struct Occurrence {
    ordinal: usize,
    raw: String,
    label: String,
    date: Option<String>,
}

fn parser() -> Result<Context> {
    let rt = Runtime::new().map_err(|_| Error::Invalid)?;
    rt.set_memory_limit(128 * 1024 * 1024);
    rt.set_max_stack_size(512 * 1024);
    let deadline = Instant::now() + Duration::from_secs(8);
    rt.set_interrupt_handler(Some(Box::new(move || Instant::now() > deadline)));
    let ctx = Context::full(&rt).map_err(|_| Error::Invalid)?;
    ctx.with(|ctx| ctx.eval::<(), _>(include_str!(concat!(env!("OUT_DIR"), "/wiki.js"))))
        .map_err(|_| Error::Invalid)?;
    Ok(ctx)
}

fn parse(ctx: &Context, body: &str) -> Result<Vec<Occurrence>> {
    let raw = ctx
        .with(|ctx| -> rquickjs::Result<String> {
            ctx.eval::<Function, _>("WikiEngine.occurrences")?
                .call((body,))
        })
        .map_err(|_| Error::TooLarge)?;
    serde_json::from_str(&raw).map_err(|_| Error::Invalid)
}

fn identity(row: &rusqlite::Row<'_>) -> rusqlite::Result<Value> {
    let day: Option<String> = row.get(2)?;
    Ok(json!({
        "kind":if day.is_some() {"journal"} else {"note"},
        "id":row.get::<_,String>(0)?, "spaceId":row.get::<_,String>(1)?,
        "title":row.get::<_,String>(3)?, "revision":row.get::<_,i64>(4)?, "day":day,
    }))
}

impl Query {
    pub(super) fn connections(&self, db: &Connection, out: &mut Rows) -> Result<()> {
        let a = &self.args;
        let anchor = db.query_row(
            "SELECT id,workspace_id,day,coalesce(day,title),revision FROM notes
             WHERE workspace_id IN (SELECT value FROM json_each(?1)) AND area='notes' AND deleted_at IS NULL
             AND (id=?2 OR (workspace_id=?3 AND day=?4))",
            params![json!(self.spaces).to_string(),a["noteId"].as_str(),a["spaceId"].as_str(),a["day"].as_str()],
            identity,
        ).optional()?.ok_or(Error::Missing)?;
        let space = string(&anchor, "spaceId");
        let id = string(&anchor, "id");
        let day = anchor["day"].as_str();
        let direction = string(a, "direction");
        // Like KakDela, keep both sides of a self-link. Narrow the candidate
        // sources first, then verify every occurrence in canonical Markdown.
        // Separate lookups allow the UUID and one_daily_note indexes to
        // constrain both columns instead of scanning a space per occurrence.
        let mut note_target = db.prepare(
            "SELECT id,workspace_id,day,coalesce(day,title),revision FROM notes
             WHERE workspace_id=?1 AND area='notes' AND deleted_at IS NULL
             AND id=?2 AND day IS NULL",
        )?;
        let mut day_target = db.prepare(
            "SELECT id,workspace_id,day,coalesce(day,title),revision FROM notes
             WHERE workspace_id=?1 AND area='notes' AND deleted_at IS NULL AND day=?2",
        )?;
        let mut engine = None;
        let mut bytes = 0;
        for side in ["outgoing", "incoming"] {
            if !direction.is_empty() && direction != "both" && side != direction {
                continue;
            }
            let outgoing = side == "outgoing";
            let (filter, key) = match (outgoing, day) {
                (true, _) => ("id=?2", id),
                (false, Some(day)) => ("instr(markdown,?2)>0", day),
                (false, None) => ("EXISTS (SELECT 1 FROM json_each(wiki_bindings) b WHERE b.value->>'targetId'=?2)", id),
            };
            let mut sources = db.prepare(&format!(
                "SELECT id,workspace_id,day,coalesce(day,title),revision,markdown,wiki_bindings
                 FROM notes WHERE workspace_id=?1 AND area='notes' AND deleted_at IS NULL
                 AND {filter} ORDER BY id"
            ))?;
            let mut rows = sources.query(params![space, key])?;
            while let Some(row) = rows.next()? {
                let body: String = row.get(5)?;
                if !body.contains("[[") {
                    continue;
                }
                bytes += body.len();
                if bytes > 16_000_000 {
                    out.partial = true;
                    return Ok(());
                }
                let source = identity(row)?;
                let bindings: Vec<WikiBinding> =
                    serde_json::from_str(&row.get::<_, String>(6)?).map_err(|_| Error::Invalid)?;
                let ids = bindings
                    .iter()
                    .map(|b| (b.ordinal, b.target_id.as_str()))
                    .collect::<BTreeMap<_, _>>();
                if ids.len() != bindings.len() {
                    return Err(Error::Invalid);
                }
                if engine.is_none() {
                    engine = Some(parser()?);
                }
                for link in parse(engine.as_ref().ok_or(Error::Invalid)?, &body)? {
                    let bound = ids.get(&link.ordinal).copied();
                    // A stored binding takes precedence over date-shaped titles.
                    let date = link.date.as_deref().filter(|_| bound.is_none());
                    let other = if outgoing {
                        match (bound, date) {
                            (Some(id), _) => {
                                note_target.query_row([space, id], identity).optional()?
                            }
                            (_, Some(day)) => {
                                day_target.query_row([space, day], identity).optional()?
                            }
                            _ => None,
                        }
                    } else if day.map_or(bound == Some(id), |d| date == Some(d)) {
                        Some(anchor.clone())
                    } else {
                        continue;
                    };
                    let mut record = source.clone();
                    record["connection"] = json!({
                        "direction":side, "type":if date.is_some() {"DATE"} else {"WIKI"},
                        "ordinal":link.ordinal, "raw":link.raw, "label":link.label,
                        "source":source, "target":other, "resolved":other.is_some()
                    });
                    out.add(record);
                }
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests;
