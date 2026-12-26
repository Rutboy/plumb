use super::{
    context::Evidence,
    files::{self, Key},
    *,
};
const BAD: Error = Error::InvalidRequest;
pub(super) const NAMES: [&str; 4] = [
    "read_document",
    "analyze_table",
    "transcribe_media",
    "summarize_media",
];

pub(super) fn schema(name: &str) -> Value {
    let mut fields = json!({"attachmentId":{"type":"string"},"version":{"type":"string"}});
    let int =
        |min: usize, max: usize| json!({"type":["integer","null"],"minimum":min,"maximum":max});
    match name {
        "read_document" => {
            fields["pageRange"] = json!({"type":["object","null"],"properties":{"from":{"type":"integer"},"to":{"type":"integer"}},"required":["from","to"],"additionalProperties":false});
            fields["sectionOffset"] = int(0, 100000);
            fields["textOffset"] = int(0, 2097152);
        }
        "analyze_table" => {
            fields["sheet"] = json!({"type":["string","null"]});
            for (k, max) in [
                ("rowFrom", 10000),
                ("rowCount", 100),
                ("columnFrom", 128),
                ("columnCount", 32),
            ] {
                fields[k] = int(1, max)
            }
        }
        _ => {
            fields["download"] = json!({"type":["string","null"],"enum":["TXT","MD",null]});
            fields["textOffset"] = int(0, 750000);
        }
    }
    if matches!(name, "read_document" | "analyze_table") {
        fields["also"] = json!({"type":"array","maxItems":9,"description":"Other documents for the same range. Use [] for a single file.","items":{"type":"object","properties":{"attachmentId":{"type":"string"},"version":{"type":"string"}},"required":["attachmentId","version"],"additionalProperties":false}});
    }
    let required = fields.as_object().unwrap().keys().collect::<Vec<_>>();
    json!({"type":"function","name":name,"strict":true,"parameters":{"type":"object","properties":fields,"required":required,"additionalProperties":false}})
}
pub(super) fn validate(name: &str, args: &Value) -> Result<()> {
    let schema = schema(name);
    let allowed = &schema["parameters"]["properties"];
    for (field, v) in args.as_object().ok_or(BAD)? {
        let spec = allowed.get(field).ok_or(BAD)?;
        if v.is_null() {
            continue;
        }
        match field.as_str() {
            "attachmentId" | "version" => {
                v.as_str().ok_or(BAD)?;
            }
            "also" => {
                let items = v.as_array().filter(|v| v.len() <= 9).ok_or(BAD)?;
                for item in items {
                    if item.as_object().is_none_or(|o| o.len() != 2) {
                        return Err(BAD);
                    }
                    key(item)?;
                }
            }
            "sheet" => {
                v.as_str()
                    .filter(|s| !s.is_empty() && s.encode_utf16().count() <= 240)
                    .ok_or(BAD)?;
            }
            "download" if matches!(v.as_str(), Some("TXT" | "MD")) => {}
            "pageRange" => {
                if v.as_object().is_none_or(|o| o.len() != 2)
                    || v["from"].as_u64().is_none()
                    || v["to"].as_u64().is_none()
                {
                    return Err(BAD);
                }
            }
            _ => {
                let n = v.as_u64().ok_or(BAD)?;
                if n < spec["minimum"].as_u64().ok_or(BAD)?
                    || n > spec["maximum"].as_u64().ok_or(BAD)?
                {
                    return Err(BAD);
                }
            }
        }
    }
    key(args)?;
    Ok(())
}
pub(super) fn expand_versions(args: &mut Value, catalogue: &[Key]) -> Result<()> {
    let expand = |v: &mut Value| -> Result<()> {
        let k = key(v)?;
        let (i, stored) = catalogue
            .iter()
            .enumerate()
            .find(|(_, f)| f.id == k.id)
            .ok_or(Error::Changed)?;
        if k.version != stored.version && k.version != format!("v{}", i + 1) {
            return Err(Error::Changed);
        }
        v["version"] = json!(stored.version);
        Ok(())
    };
    if args.get("attachmentId").is_some() {
        expand(args)?;
    }
    for field in ["also", "attachments"] {
        if let Some(list) = args.get_mut(field).and_then(Value::as_array_mut) {
            for entry in list {
                expand(entry)?;
            }
        }
    }
    Ok(())
}
pub(super) fn key(args: &Value) -> Result<Key> {
    Ok(Key {
        id: args["attachmentId"]
            .as_str()
            .ok_or(BAD)?
            .parse()
            .map_err(|_| BAD)?,
        version: args["version"].as_str().ok_or(BAD)?.into(),
    })
}
pub(super) fn cite(e: &mut Evidence, row: &Value, label: String, record: &mut Value) -> Result<()> {
    if e.sources.len() >= 48 {
        return Err(Error::ContextLimit);
    }
    let title = format!(
        "{} · {} {}",
        row["name"].as_str().ok_or(BAD)?,
        row["format"].as_str().ok_or(BAD)?,
        label
    );
    record["citationId"] = json!(format!("c{}", 33 + e.sources.len()));
    e.sources
        .push(json!({"kind":"document","id":row["id"],"revision":row["version"],"title":title}));
    e.records.push(record.clone());
    Ok(())
}
pub(super) fn bounded(s: &str, start: usize, max: usize) -> Result<(&str, usize, usize)> {
    let mut units = 0;
    let mut from = None;
    let mut end = s.len();
    for (i, c) in s.char_indices() {
        if units == start {
            from = Some(i)
        }
        units += c.len_utf16();
        if units > start + max && end == s.len() {
            end = i
        }
    }
    let from = if start == units {
        s.len()
    } else {
        from.ok_or(BAD)?
    };
    let value = &s[from..end];
    Ok((value, start + value.encode_utf16().count(), units))
}
fn num(a: &Value, k: &str, default: usize, max: usize) -> Result<usize> {
    if a[k].is_null() {
        return Ok(default);
    }
    let n = a[k].as_u64().ok_or(BAD)? as usize;
    if n > max || n == 0 && default > 0 {
        return Err(BAD);
    }
    Ok(n)
}
fn table(data: &Value, a: &Value) -> Result<(Value, String)> {
    let sheets = data["sheets"].as_array().ok_or(BAD)?;
    let sheet = sheets
        .iter()
        .find(|s| a["sheet"].is_null() || s["name"] == a["sheet"])
        .ok_or(BAD)?;
    let start = num(a, "rowFrom", 2, 10000)?.saturating_sub(2);
    let col = num(a, "columnFrom", 1, 128)? - 1;
    let width = num(a, "columnCount", 32, 32)?;
    let count = num(a, "rowCount", 20, 100)?;
    let crop = |r: &Value| -> Result<Vec<Value>> {
        Ok(r.as_array()
            .ok_or(BAD)?
            .iter()
            .skip(col)
            .take(width)
            .cloned()
            .collect())
    };
    let columns = crop(&sheet["columns"])?;
    let total = sheet["rows"].as_array().ok_or(BAD)?.len();
    let n = sheet["columns"].as_array().ok_or(BAD)?.len();
    if start > total || (col >= n && (col > 0 || n > 0)) {
        return Err(BAD);
    }
    let mut rows = vec![];
    let mut types = vec![];
    let mut size = 0;
    for i in start..total.min(start + count) {
        let r = crop(&sheet["rows"][i])?;
        let t = crop(&sheet["cellTypes"][i])?;
        size += json!([r, t]).to_string().len();
        if size > 18000 {
            break;
        }
        rows.push(r);
        types.push(t)
    }
    let meta=sheets.iter().map(|s|json!({"name":s["name"],"totalRows":s["rows"].as_array().map(Vec::len),"totalColumns":s["columns"].as_array().map(Vec::len)})).collect::<Vec<_>>();
    let partial = start > 0 || start + rows.len() < total || col > 0 || col + columns.len() < n;
    let mut label = sheet["name"].as_str().ok_or(BAD)?.to_string();
    if !rows.is_empty() && !columns.is_empty() {
        label += &format!(
            " R{}C{}–R{}C{}",
            start + 2,
            col + 1,
            start + 1 + rows.len(),
            col + columns.len()
        )
    }
    Ok((
        json!({"sheets":meta,"sheet":sheet["name"],"columns":columns,"rows":rows,"cellTypes":types,"rowOffset":start+2,"columnOffset":col+1,"totalRows":total,"totalColumns":n,"truncated":partial,"complete":!partial,"missingFormulaCache":data["missingFormulaCache"]}),
        label,
    ))
}
pub(super) fn batch(
    db: &Connection,
    id: &str,
    name: &str,
    a: &Value,
    e: &mut Evidence,
    remaining: &mut usize,
) -> Result<Value> {
    let additional = a["also"].as_array().map_or(&[][..], Vec::as_slice);
    *remaining = remaining
        .checked_sub(1 + additional.len())
        .ok_or(Error::ContextLimit)?;
    if additional.is_empty() {
        return read(db, id, name, a, e);
    }
    let mut keys = std::collections::HashSet::new();
    let mut output = vec![];
    let mut pending = Evidence::default();
    pending.sources.clone_from(&e.sources);
    for input in std::iter::once(a).chain(additional) {
        let key = key(input)?;
        if !keys.insert(key.id) {
            return Err(BAD);
        }
        let mut selection = a.clone();
        selection["attachmentId"] = json!(key.id);
        selection["version"] = json!(key.version);
        output.push(read(db, id, name, &selection, &mut pending)?);
    }
    e.sources = pending.sources;
    e.records.extend(pending.records);
    e.files.extend(pending.files);
    Ok(json!({"documents":output}))
}

pub(super) fn read(
    db: &Connection,
    id: &str,
    name: &str,
    a: &Value,
    e: &mut Evidence,
) -> Result<Value> {
    let k = key(a)?;
    let (row, data) = files::resolve(db, id, &k)?;
    if row["media"] == true {
        return Err(BAD);
    }
    let mut out = if name == "analyze_table" {
        let (mut value, label) = table(&data, a)?;
        cite(e, &row, label, &mut value)?;
        value
    } else {
        let mut offset = num(a, "textOffset", 0, 2097152)?;
        let start = num(a, "sectionOffset", 0, 100000)?;
        let mut from = start;
        let sections = data["sections"]
            .as_array()
            .map(Vec::as_slice)
            .unwrap_or_default();
        let mut end = sections.len();
        if !a["pageRange"].is_null() {
            let p = &a["pageRange"];
            let low = num(p, "from", 1, 200)?;
            let high = num(p, "to", low, 200)?;
            if low > high || high - low >= 20 || row["format"] != "PDF" || high > end {
                return Err(BAD);
            }
            from += low - 1;
            end = high;
        }
        if from > end {
            return Err(BAD);
        }
        if row["format"] == "PDF" {
            end = end.min(from + 20)
        }
        let mut items = vec![];
        let mut bytes = 0;
        let mut next = from;
        for (i, section) in sections.iter().enumerate().take(end).skip(from) {
            if e.sources.len() >= 48 {
                break;
            }
            let (text, after, total) = bounded(section["text"].as_str().ok_or(BAD)?, offset, 4000)?;
            let mut item = json!({"page":section["page"],"section":i+1,"headingPath":section["headingPath"],"text":text,"textOffset":offset,"totalChars":total});
            bytes += item.to_string().len() + 22;
            if bytes > 18000 {
                break;
            }
            let label = if let Some(page) = section["page"].as_u64() {
                format!("· {page}")
            } else {
                format!("§ {}", i + 1)
            };
            cite(e, &row, label, &mut item)?;
            items.push(item);
            if after < total {
                offset = after;
                break;
            }
            offset = 0;
            next = i + 1;
        }
        let partial =
            from > 0 || next < sections.len() || a["textOffset"].as_u64().unwrap_or(0) > 0;
        let sheets = data["sheets"]
            .as_array()
            .map(|v| v.iter().map(|s| &s["name"]).collect::<Vec<_>>());
        json!({"sections":items,"nextSectionOffset":next-(from-start),"nextTextOffset":offset,"totalSections":sections.len(),"sheets":sheets,"truncated":partial,"complete":!partial&&sheets.is_none()})
    };
    out["attachmentId"] = json!(k.id);
    out["version"] = json!(k.version);
    if out.to_string().len() > 24000 {
        return Err(Error::ContextLimit);
    }
    e.files.push(k);
    Ok(out)
}

pub(super) fn selection(args: &Value) -> Result<Vec<Key>> {
    let mut obj = args.as_object().ok_or(BAD)?.clone();
    obj.remove("requestedChanges");
    let Some(selected) = obj.remove("attachments") else {
        return if obj.is_empty() { Ok(vec![]) } else { Err(BAD) };
    };
    if selected.is_null() && obj.is_empty() {
        return Ok(vec![]);
    }
    let values = selected.as_array().ok_or(BAD)?;
    if !obj.is_empty() || values.len() > 10 {
        return Err(BAD);
    }
    let mut seen = std::collections::HashSet::new();
    values
        .iter()
        .map(|v| {
            if v.as_object().is_none_or(|o| o.len() != 2) {
                return Err(BAD);
            }
            let k = key(v)?;
            if !seen.insert(k.id) {
                return Err(BAD);
            }
            Ok(k)
        })
        .collect()
}
// Keep the projection constructible only after resolving an adopted user file.
// Unlike the main catalog this type cannot carry an id, a version or a tool log.
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct ChatExplicitAttachmentText {
    r#type: &'static str,
    name: String,
    media_type: &'static str,
    text: String,
}
pub(super) fn search(
    db: &Connection,
    id: &str,
    p: Provider,
    args: &Value,
    e: &mut Evidence,
) -> Result<Value> {
    let keys = selection(args)?;
    if keys.is_empty() {
        return web::search_with_files(db, id, p, &[]);
    }
    if keys.len() > 8 {
        return Err(Error::WebLimit);
    }
    let catalog = files::catalogue(db, id)?;
    for k in &keys {
        if !catalog.iter().any(|r| {
            r["attachmentId"] == k.id.to_string()
                && r["version"] == k.version
                && r["media"] == false
        }) {
            return Err(BAD);
        }
    }
    let mut materials = vec![];
    for k in keys {
        let (row, data) = files::resolve(db, id, &k)?;
        let text = if data["sheets"].is_array() {
            data["sheets"].to_string()
        } else {
            data["sections"]
                .as_array()
                .ok_or(BAD)?
                .iter()
                .filter_map(|s| s["text"].as_str())
                .collect::<Vec<_>>()
                .join("\n")
        };
        if text.len() > 6000 {
            return Err(Error::WebLimit);
        }
        if text.trim().is_empty() || text.contains('\0') {
            return Err(Error::WebLimit);
        }
        let media_type = match row["format"].as_str() {
            Some("PDF") => "application/pdf",
            Some("MD") => "text/markdown",
            Some("TXT") => "text/plain",
            Some("CSV") => "text/csv",
            Some("DOCX") => {
                "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
            }
            Some("XLSX") => "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            _ => return Err(BAD),
        };
        materials.push(ChatExplicitAttachmentText {
            r#type: "user_attachment",
            name: row["name"].as_str().ok_or(BAD)?.to_owned(),
            media_type,
            text,
        });
        e.files.push(k);
    }
    web::search_with_files(db, id, p, &materials)
}
