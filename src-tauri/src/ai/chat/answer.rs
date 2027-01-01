//! Terminal selections over this run's evidence. No model-supplied result,
//! Markdown, alias, formula, or row list crosses this rendering boundary.
use super::{context::Evidence, memory, web};
use serde::Deserialize;
use serde_json::Value;

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
enum Claim {
    Sourced {
        support: Vec<Proof>,
    },
    Sum {
        #[serde(rename = "citationId")]
        id: String,
        factors: Vec<String>,
        filters: Vec<Filter>,
    },
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Proof {
    #[serde(rename = "citationId")]
    id: String,
    quote: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Filter {
    column: String,
    equals: Value,
}

// Keep the display inert even for hostile filenames, Markdown, HTML and
// citation anchors. The only active link is appended by the host.
fn literal(text: &str) -> String {
    let line = text.split_whitespace().collect::<Vec<_>>().join(" ");
    let fence = "\x60".repeat(line.split(|c| c != '\x60').map(str::len).max().unwrap_or(0) + 1);
    format!("{fence} {line} {fence}")
}

pub(super) fn extract(r: &Value, needle: &str, ru: bool) -> Option<String> {
    let body = r["text"].as_str().or_else(|| r["title"].as_str())?;
    if needle.trim().is_empty() || needle.len() > 9600 || !body.contains(needle) {
        return None;
    }
    // A selected fragment can omit a negation. Include the surrounding
    // source line, or the whole agreement, never a reconstructed sentence.
    let excerpt = if body.chars().count() <= 2000 {
        body
    } else {
        let start = body.find(needle)?;
        let lo = body[..start].rfind('\n').map_or(0, |i| i + 1);
        let end = start + needle.len();
        let hi = body[end..].find('\n').map_or(body.len(), |i| end + i);
        &body[lo..hi]
    };
    if excerpt.len() > 12000 {
        return None;
    }
    let label = match (ru, r["kind"] == "memory") {
        (true, true) => "Из памяти",
        (false, true) => "From memory",
        (true, false) => "Из источника",
        (false, false) => "Source excerpt",
    };
    Some(format!("{label} — {}", literal(excerpt)))
}

// Checked fixed-point arithmetic on the extracted numeric values. At most
// six fractional digits per operand, two operands per row. No float sums.
const SCALE: i128 = 1_000_000;
fn decimal(cell: &Value) -> Option<i128> {
    let s = cell.as_number()?.to_string();
    let unsigned = s.strip_prefix('-').unwrap_or(&s);
    let (a, b) = unsigned.split_once('.').unwrap_or((unsigned, ""));
    if b.len() > 6 || !unsigned.bytes().all(|c| c.is_ascii_digit() || c == b'.') {
        return None;
    }
    let n = format!("{a}{b}")
        .parse::<i128>()
        .ok()?
        .checked_mul(10i128.pow(6 - b.len() as u32))?;
    if s.starts_with('-') {
        n.checked_neg()
    } else {
        Some(n)
    }
}
fn display(n: i128) -> String {
    let magnitude = n.unsigned_abs();
    let unit = (SCALE * SCALE) as u128;
    format!(
        "{}{}.{:012}",
        if n < 0 { "-" } else { "" },
        magnitude / unit,
        magnitude % unit
    )
    .trim_end_matches('0')
    .trim_end_matches('.')
    .into()
}

fn sum(table: &Value, factors: &[String], filters: &[Filter], ru: bool) -> Option<String> {
    let rows = table["rows"].as_array()?;
    let cols = table["columns"].as_array()?;
    if table["complete"] != true
        || table["truncated"] != false
        || table["missingFormulaCache"] == true
        || table["rowOffset"] != 2
        || table["columnOffset"] != 1
        || table["totalRows"] != rows.len()
        || table["totalColumns"] != cols.len()
        || !(1..=2).contains(&factors.len())
        || filters.len() > 4
    {
        return None;
    }
    let column = |key: &str| {
        let mut found = cols.iter().enumerate().filter(|(_, c)| c["name"] == key);
        let (index, _) = found.next()?;
        (found.next().is_none() && !key.trim().is_empty() && key.len() <= 256).then_some(index)
    };
    let mut operands = Vec::new();
    for key in factors {
        let i = column(key)?;
        if operands.contains(&i) {
            return None;
        }
        operands.push(i);
    }
    let mut predicates = Vec::new();
    let mut labels = Vec::new();
    for filter in filters {
        let i = column(&filter.column)?;
        let value = &filter.equals;
        if !(value.is_boolean() || value.is_number() || value.is_string())
            || value.to_string().len() > 256
        {
            return None;
        }
        predicates.push((i, value));
        labels.push(format!("{} = {}", filter.column, value));
    }
    let mut total = 0i128;
    let mut lines = Vec::new();
    for (index, row) in rows.iter().enumerate() {
        let cells = row.as_array()?;
        if cells.len() != cols.len() {
            return None;
        }
        if !predicates.iter().all(|&(i, value)| &cells[i] == value) {
            continue;
        }
        let mut parts = Vec::new();
        let mut product = 1i128;
        for &i in &operands {
            if table["cellTypes"][index][i] != "number" {
                return None;
            }
            product = product.checked_mul(decimal(&cells[i])?)?;
            parts.push(cells[i].to_string());
        }
        if operands.len() == 1 {
            product = product.checked_mul(SCALE)?
        }
        total = total.checked_add(product)?;
        let row_labels = cells
            .iter()
            .filter_map(Value::as_str)
            .filter(|s| s.len() <= 96)
            .take(2)
            .collect::<Vec<_>>()
            .join(", ");
        let label = if row_labels.is_empty() {
            String::new()
        } else {
            literal(&row_labels)
        };
        lines.push(format!("R{} {label} · {}", index + 2, parts.join(" × ")));
    }
    if lines.is_empty() {
        return None;
    }
    let label = if ru { "Расчёт" } else { "Calculation" };
    labels.push(factors.join(" × "));
    Some(format!(
        "{label} ({}) — {} = **{}**",
        literal(&labels.join(", ")),
        lines.join(" + "),
        display(total)
    ))
}

// A legacy prose draft may come with individual cell proofs. Only
// recover arithmetic where a unique literal filter and every numeric
// column are identified. Render the checked formula in place of prose.
pub(super) fn cell_proof_sum(
    table: &Value,
    proofs: &[Value],
    draft: &str,
    ru: bool,
) -> Option<String> {
    let columns = table["columns"].as_array()?;
    let rows = table["rows"].as_array()?;
    if !draft.contains(['×', '*']) {
        return None;
    }
    let mut selected = Vec::new();
    let mut cells = Vec::new();
    for proof in proofs
        .iter()
        .filter(|p| p["citationId"] == table["citationId"])
    {
        let quote = proof["quote"].as_str()?;
        if let Ok(row @ Value::Array(_)) = serde_json::from_str::<Value>(quote) {
            if !rows.contains(&row) {
                return None;
            }
            selected.push(row);
        } else {
            cells.push(quote);
        }
    }
    let mut factors = Vec::new();
    let mut filters = Vec::new();
    for (i, column) in columns.iter().enumerate() {
        let key = column["name"].as_str()?;
        if column["type"] == "number" {
            factors.push(key.to_owned());
            continue;
        }
        let mut values = Vec::new();
        for row in rows {
            let value = &row[i];
            if (value.as_str().is_some_and(|s| cells.contains(&s)) || selected.contains(row))
                && !values.contains(value)
            {
                values.push(value.clone());
            }
        }
        if values.len() == 1 {
            filters.push(Filter {
                column: key.into(),
                equals: values.pop()?,
            });
        }
    }
    // A row proof binds the complete selection, not just its individual
    // values. Reject any missing matching row, duplicate or extra row.
    if !selected.is_empty() {
        if selected.len() == 1 && filters.len() != 1 {
            return None;
        }
        filters.retain(|filter| {
            let Some(i) = columns.iter().position(|c| c["name"] == filter.column) else {
                return false;
            };
            let mut remaining = selected.clone();
            for row in rows.iter().filter(|r| r[i] == filter.equals) {
                let Some(idx) = remaining.iter().position(|v| v == row) else {
                    return false;
                };
                remaining.swap_remove(idx);
            }
            remaining.is_empty()
        });
    }
    if factors.len() != 2 || filters.len() != 1 {
        return None;
    }
    if !selected.is_empty() {
        return sum(table, &factors, &filters, ru);
    }
    let label = columns
        .iter()
        .position(|c| c["name"] == filters[0].column)?;
    for row in rows.iter().filter(|r| r[label] == filters[0].equals) {
        for key in &factors {
            let i = columns.iter().position(|c| c["name"] == *key)?;
            let n = row[i].to_string();
            if !proofs
                .iter()
                .any(|p| p["citationId"] == table["citationId"] && p["quote"] == n)
            {
                return None;
            }
        }
    }
    sum(table, &factors, &filters, ru)
}

fn render(claim: Claim, records: &[Value], ru: bool) -> Option<String> {
    let lookup = |id: &str| records.iter().find(|r| r["citationId"] == id);
    match claim {
        Claim::Sourced { support } if (1..=8).contains(&support.len()) => {
            let mut lines = Vec::new();
            for Proof { id, quote } in support {
                let value = extract(lookup(&id)?, &quote, ru)?;
                let line = format!("{value} [source](#citation-{id})");
                if !lines.contains(&line) {
                    lines.push(line)
                }
            }
            Some(lines.join("\n\n"))
        }
        Claim::Sum {
            id,
            factors,
            filters,
        } => {
            let value = sum(lookup(&id)?, &factors, &filters, ru)?;
            Some(format!("{value} [source](#citation-{id})"))
        }
        _ => None,
    }
}

pub(super) fn limitation(ru: bool) -> &'static str {
    if ru {
        "Часть ответа не удалось подтвердить по доступным данным."
    } else {
        "Some of the answer could not be verified from the available evidence."
    }
}

// A rejected inference about a document must not suppress the user's
// data. Limit recovery to complete, short sections from this run. Never
// quote a proposed span, a filename, an old answer or an unread attachment.
fn document_excerpt(record: &Value, ru: bool) -> Option<String> {
    let body = record["text"].as_str()?;
    if record["section"].as_u64().is_none()
        || record["textOffset"] != 0
        || record["totalChars"] != body.encode_utf16().count()
        || body.len() > 4000
    {
        return None;
    }
    let id = record["citationId"].as_str()?;
    Some(format!(
        "{} [source](#citation-{id})",
        extract(record, body, ru)?
    ))
}

pub(super) fn selections(text: &str, e: &Evidence, ru: bool) -> Option<String> {
    // Normalize only an envelope around the entire response. Never
    // splice a JSON fragment out of arbitrary prose or trust its Markdown.
    let text = text.trim();
    let candidate = text
        .strip_prefix("```")
        .and_then(|s| s.split_once('\n'))
        .filter(|(label, _)| label.trim().is_empty() || label.trim().eq_ignore_ascii_case("json"))
        .and_then(|(_, body)| body.strip_suffix("```"))
        .unwrap_or(text)
        .trim();
    let data = super::structured_proof::unique_json(candidate);
    let Some(claims) = data
        .as_ref()
        .and_then(|v| v.get("blocks"))
        .and_then(Value::as_array)
    else {
        // A broken internal envelope must never reach the Markdown view.
        if candidate.starts_with('{') && candidate.contains("\"blocks\"") {
            return Some(excerpts(e, "", ru, true).unwrap_or_else(|| limitation(ru).into()));
        }
        return None;
    };
    let mut accepted = Vec::new();
    let mut missing = claims.is_empty() || claims.len() > 12;
    let mut calculated = false;
    for raw in claims.iter().take(12) {
        // KakDela's full sourced blocks can include draft Markdown and
        // layout. The direct read path renders only the support.
        let mut selection = raw.clone();
        if let Some(fields) = selection.as_object_mut() {
            fields.remove("markdown");
            fields.remove("layout");
        }
        let Some(line) = serde_json::from_value(selection)
            .ok()
            .and_then(|c| render(c, &e.records, ru))
        else {
            missing = true;
            continue;
        };
        calculated |= raw["kind"] == "sum";
        if !accepted.contains(&line) {
            if accepted.iter().map(String::len).sum::<usize>() + line.len() > 120000 {
                missing = true;
                break;
            }
            accepted.push(line)
        }
    }
    // A calculation can be correct even if synthesis omitted the
    // companion document altogether. Include only co-read evidence.
    if calculated && (missing || accepted.len() == 1) {
        for line in e
            .records
            .iter()
            .filter_map(|r| document_excerpt(r, ru))
            .take(3)
        {
            if !accepted.iter().any(|block| block.contains(&line)) {
                accepted.push(line)
            }
        }
    }
    if accepted.is_empty() {
        return excerpts(e, "", ru, true).or_else(|| Some(limitation(ru).into()));
    }
    if missing {
        accepted.push(limitation(ru).into())
    }
    Some(accepted.join("\n\n"))
}

// A mixed memory turn can emit a support-only transport envelope before its
// independent answer. Ignore that exact prefix and let the normal route
// handle the remaining text. The envelope never contributes evidence.
pub(super) fn without_memory_proof_prefix<'a>(text: &'a str, request: &str) -> &'a str {
    if request.contains("```")
        || request
            .split(|c: char| !c.is_alphanumeric())
            .any(|word| word.eq_ignore_ascii_case("json"))
    {
        return text;
    }
    let tail = (|| {
        let (fence, rest) = text.trim_start().split_once('\n')?;
        if !fence.trim_end().eq_ignore_ascii_case("```json") {
            return None;
        }
        let (candidate, closing) = rest.split_once("\n```")?;
        let (end, tail) = closing.split_once('\n')?;
        if !end.trim().is_empty()
            || !(tail.starts_with('\n') || tail.starts_with("\r\n"))
            || tail.trim().is_empty()
        {
            return None;
        }
        let envelope = super::structured_proof::unique_json(candidate)?;
        let fields = envelope.as_object()?;
        let blocks = fields.get("blocks")?.as_array()?;
        if fields.len() != 1 || !(1..=12).contains(&blocks.len()) {
            return None;
        }
        for block in blocks {
            let Claim::Sourced { support } = serde_json::from_value(block.clone()).ok()? else {
                return None;
            };
            if !(1..=8).contains(&support.len())
                || support.iter().any(|proof| {
                    proof.id.strip_prefix('c').is_none_or(|id| {
                        id.starts_with('0')
                            || id.is_empty()
                            || !id.bytes().all(|b| b.is_ascii_digit())
                    }) || !(3..=2400).contains(&proof.quote.chars().count())
                })
            {
                return None;
            }
        }
        Some(tail.trim_start())
    })();
    tail.unwrap_or(text)
}

// A citation in free prose selects the source, never certifies that prose.
// Without a selection, use only a relevant agreement or a document actually
// read for this turn. Never dump a recent-memory page or deletion handles.
pub(super) fn excerpts(e: &Evidence, draft: &str, ru: bool, fallback: bool) -> Option<String> {
    let (_, used) = web::cited(draft, &[], &[], &e.sources, true, false);
    let mut lines = Vec::new();
    for r in &e.records {
        let id = r["citationId"].as_str()?;
        let i = id
            .strip_prefix('c')?
            .parse::<usize>()
            .ok()?
            .checked_sub(33)?;
        let source = e.sources.get(i)?;
        let selected = used.contains(source);
        let relevant =
            match source["kind"].as_str() {
                Some("memory") => e.memory.candidates.iter().any(|f| {
                    f["frame"]["citationId"] == id && memory::score(f, &e.memory.request) > 0
                }),
                Some("document") => e.records.iter().any(|t| t["rows"].is_array()),
                _ => false,
            };
        if !(selected || fallback && relevant) {
            continue;
        }
        let Some(body) = r["text"].as_str().filter(|s| !s.trim().is_empty()) else {
            continue;
        };
        if let Some(excerpt) = extract(r, body.lines().find(|line| !line.trim().is_empty())?, ru) {
            lines.push(format!("{excerpt} [source](#citation-{id})"));
        }
        if lines.len() == 4 {
            break;
        }
    }
    if lines.is_empty() {
        return None;
    }
    if fallback {
        lines.push(limitation(ru).into())
    }
    Some(lines.join("\n\n"))
}

// Only original private research enters the general evidence review. A
// proposal needs an independent intent check. A paraphrase with no local
// proof has one bounded opportunity to bind its predicates to real data.
pub(super) enum Route {
    Local(String),
    Research,
    Authorization,
    BindProse,
}
impl Route {
    pub fn purpose(&self) -> &'static str {
        match self {
            Self::Research => "private_research",
            Self::Authorization => "action_authorization",
            Self::BindProse => "bind_unverified_prose",
            Self::Local(_) => unreachable!(),
        }
    }
}

pub(super) fn document_retelling(e: &Evidence, draft: &str) -> bool {
    let task = e.memory.request.trim().to_lowercase();
    let task = task
        .strip_prefix("please ")
        .or_else(|| task.strip_prefix("пожалуйста, "))
        .unwrap_or(&task);
    let explicit = [
        "summarize ",
        "summarise ",
        "retell ",
        "give me a summary of ",
        "give a summary of ",
        "перескажи ",
        "перескажите ",
        "кратко перескажи ",
        "кратко изложи ",
    ]
    .iter()
    .any(|prefix| task.starts_with(prefix));
    explicit
        && !draft.trim_start().starts_with(['{', '['])
        && !draft.trim_start().starts_with("```")
        && e.records.iter().any(|r| {
            r["section"].as_u64().is_some()
                && r["text"]
                    .as_str()
                    .is_some_and(|text| !text.trim().is_empty())
                && r["citationId"]
                    .as_str()
                    .and_then(|id| id.strip_prefix('c'))
                    .and_then(|id| id.parse::<usize>().ok())
                    .and_then(|id| id.checked_sub(33))
                    .and_then(|index| e.sources.get(index))
                    .is_some_and(|source| source["kind"] == "document")
        })
}

pub(super) fn route(
    e: &Evidence,
    text: &str,
    ru: bool,
    web_enabled: bool,
    clarification: bool,
) -> Route {
    if !e.prepared.plans.is_empty() {
        return Route::Authorization;
    }
    if clarification {
        return Route::Local(super::provider::unverified_answer(&e.memory.request, true).into());
    }
    if !web_enabled
        && !e.private()
        && e.records.is_empty()
        && e.media.is_empty()
        && e.memory.named_code_recall()
    {
        return Route::Local(
            if ru {
                "По доступным записям памяти не удалось подтвердить код этого проекта."
            } else {
                "I couldn’t confirm this project’s code from the available memory records."
            }
            .into(),
        );
    }
    if text.trim().is_empty() {
        return Route::Local(String::new());
    }
    if e.private() {
        if let Some(answer) = selections(text, e, ru) {
            return Route::Local(answer);
        }
    }
    if e.research_review(web_enabled) {
        return Route::Research;
    }
    if document_retelling(e, text) {
        return Route::BindProse;
    }
    if !web_enabled
        && e.media.is_empty()
        && e.reads.is_empty()
        && !e.records.iter().any(|r| r["rows"].is_array())
    {
        if let Some(answer) = excerpts(e, text, ru, false) {
            return Route::Local(answer);
        }
    }
    if !e.files.is_empty() || !e.reads.is_empty() || e.private() && e.memory.requires_support(text)
    {
        return Route::BindProse;
    }
    Route::Local(text.into())
}

#[test]
fn arithmetic_rejects_partial_untyped_or_ambiguous_evidence() {
    use serde_json::json;
    let table = json!({"citationId":"c33","complete":true,"truncated":false,"rowOffset":2,"columnOffset":1,"columns":[{"name":"Q"},{"name":"P"},{"name":"group"}],"rows":[[5,0.12,"blue"],[12,0.1,"blue"],[2,99,"grey"]],"missingFormulaCache":false,"totalRows":3,"totalColumns":3,"cellTypes":[["number","number","string"],["number","number","string"],["number","number","string"]]});
    let compute = |r: &Value| {
        sum(
            r,
            &["Q".into(), "P".into()],
            &[Filter {
                column: "group".into(),
                equals: json!("blue"),
            }],
            false,
        )
    };
    assert!(compute(&table).unwrap().ends_with("**1.8**"));
    for (path, value) in [
        ("/complete", json!(false)),
        ("/totalRows", json!(90)),
        ("/columns/2/name", json!("Q")),
        ("/cellTypes/1/1", json!("date")),
        ("/rows/1/1", json!("1")),
        ("/rows/0/1", json!(1e80)),
        ("/missingFormulaCache", json!(true)),
    ] {
        let mut changed = table.clone();
        *changed.pointer_mut(path).unwrap() = value;
        assert!(compute(&changed).is_none(), "{path}");
    }
}

#[test]
fn a_rejected_document_claim_does_not_hide_the_original_text_or_checked_sum() {
    use serde_json::json;
    let mut e = Evidence::default();
    let body = "Signed by Ada. [bad](#citation-c97)";
    e.records.extend([
        json!({"citationId":"c33","text":body,"section":1,"textOffset":0,"totalChars":body.len()}),
        json!({"citationId":"c34","columns":[{"name":"amount"}],"rows":[[8],[3]],"cellTypes":[["number"],["number"]],"rowOffset":2,"columnOffset":1,"totalRows":2,"totalColumns":1,"complete":true,"truncated":false}),
    ]);
    e.sources = vec![
        json!({"kind":"document","id":"brief"}),
        json!({"kind":"document","id":"amounts"}),
    ];
    let request = json!({"blocks":[
        {"kind":"sum","citationId":"c34","factors":["amount"],"filters":[]},
        {"kind":"sourced","markdown":"Signed by Max","support":[{"citationId":"c33","quote":"Max"}]}
    ]});
    let result = selections(&request.to_string(), &e, false).unwrap();
    let (rendered, sources) = web::cited(&result, &[], &[], &e.sources, true, false);
    assert!(
        rendered.contains("Signed by Ada") && !rendered.contains("Max") && rendered.contains("11")
    );
    assert_eq!(sources.len(), 2);
    e.records[0]["textOffset"] = json!(30);
    let partial = selections(&request.to_string(), &e, false).unwrap();
    assert!(!partial.contains("Ada"));
}

#[test]
fn reviewed_rows_must_equal_the_filter_even_if_all_operands_exist() {
    use serde_json::json;
    let table = json!({"citationId":"c34","complete":true,"truncated":false,"rowOffset":2,"columnOffset":1,
        "columns":[{"name":"material","type":"string"},{"name":"price","type":"number"},{"name":"sku","type":"string"},{"name":"qty","type":"number"}],
        "rows":[["birch",83,"a",7],["beech",150,"b",5],["birch",46,"c",3]],"totalRows":3,"totalColumns":4,
        "cellTypes":[["string","number","string","number"],["string","number","string","number"],["string","number","string","number"]]});
    let proof = |i: usize| json!({"citationId":"c34","quote":table["rows"][i].to_string()});
    let compute =
        |proofs: &[Value]| cell_proof_sum(&table, proofs, "7 × 83 + 3 × 46 = 9999", false);
    let value = compute(&[proof(2), proof(0)]).unwrap();
    assert!(value.contains("719") && !value.contains("9999") && !value.contains("beech"));
    for rows in [
        vec![proof(0)],
        vec![proof(2), proof(0), proof(0)],
        vec![proof(1), proof(2)],
    ] {
        assert!(compute(&rows).is_none());
    }
    assert!(cell_proof_sum(&table, &[proof(0), proof(2)], "How many items?", false).is_none());
}
