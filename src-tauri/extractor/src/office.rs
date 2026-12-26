use super::*;
use roxmltree::{Document, Node};
use std::{
    collections::{BTreeMap, BTreeSet},
    io::{Cursor, Read},
};
type Parts = BTreeMap<String, String>;
fn attr<'a>(n: Node<'a, '_>, key: &str) -> Option<&'a str> {
    n.attributes().find(|a| a.name() == key).map(|a| a.value())
}
fn xml<'a>(files: &'a Parts, key: &str) -> Result<Document<'a>> {
    Document::parse(files.get(key).ok_or(BAD)?).map_err(|_| BAD)
}
pub fn extract(bytes: &[u8], xlsx: bool) -> Result<Value> {
    if !bytes.starts_with(b"PK\x03\x04") {
        return Err(BAD);
    }
    let end = bytes
        .windows(4)
        .rposition(|b| b == b"PK\x05\x06")
        .ok_or(BAD)?;
    let record = bytes.get(end..end + 22).ok_or(BAD)?;
    let count = u16::from_le_bytes([record[10], record[11]]) as usize;
    limit(count <= 1000)?;
    let mut zip = zip::ZipArchive::new(Cursor::new(bytes)).map_err(|_| BAD)?;
    limit(zip.len() == count)?;
    let mut files = Parts::new();
    let mut remaining = 32 * 1024 * 1024;
    for i in 0..zip.len() {
        let f = zip.by_index(i).map_err(|_| BAD)?;
        let name = f.name().map_err(|_| BAD)?.into_owned();
        let lower = name.to_ascii_lowercase();
        if f.enclosed_name().is_none()
            || !matches!(
                f.unix_mode().unwrap_or_default() & 0xf000,
                0 | 0x8000 | 0x4000
            )
            || f.is_symlink()
            || name.contains(['\\', ':', '\0'])
            || name.split('/').any(|s| s == ".." || s == ".")
            || [
                "vbaproject",
                "macrosheets/",
                "embeddings/",
                "activex/",
                "externallinks/",
            ]
            .iter()
            .any(|s| lower.contains(s))
            || [".bin", ".exe", ".dll", ".js", ".com", ".bat"]
                .iter()
                .any(|s| lower.ends_with(s))
        {
            return Err(BAD);
        }
        let size = f.size();
        limit(size <= remaining && size <= f.compressed_size().saturating_mul(100))?;
        remaining -= size;
        if !(lower.ends_with(".xml") || lower.ends_with(".rels")) {
            continue;
        }
        let mut data = Vec::new();
        f.take(size + 1).read_to_end(&mut data).map_err(|_| BAD)?;
        if data.len() as u64 != size {
            return Err(BAD);
        }
        let s = decode(&data)?;
        if s.contains("<!DOCTYPE")
            || s.contains("<!ENTITY")
            || s.to_ascii_lowercase().contains("macroenabled")
        {
            return Err(BAD);
        }
        if lower.ends_with(".rels") {
            Document::parse(&s).map_err(|_| BAD)?;
        }
        if files.insert(name, s).is_some() {
            return Err(BAD);
        }
    }
    let (part, kind) = if xlsx {
        ("/xl/workbook.xml", "spreadsheetml.sheet")
    } else {
        ("/word/document.xml", "wordprocessingml.document")
    };
    let mime = format!("application/vnd.openxmlformats-officedocument.{kind}.main+xml");
    if !xml(&files, "[Content_Types].xml")?
        .descendants()
        .any(|n| attr(n, "PartName") == Some(part) && attr(n, "ContentType") == Some(&mime))
    {
        return Err(BAD);
    }
    if xlsx {
        workbook(&files)
    } else {
        docx(&files)
    }
}
fn content(node: Node) -> String {
    node.descendants()
        .filter_map(|n| match n.tag_name().name() {
            "t" => n.text(),
            "br" | "cr" => Some("\n"),
            "tab" => Some("\t"),
            _ => None,
        })
        .collect()
}
fn docx(files: &Parts) -> Result<Value> {
    let doc = xml(files, "word/document.xml")?;
    let body = doc
        .root_element()
        .children()
        .find(|n| n.has_tag_name("body"))
        .ok_or(BAD)?;
    let mut sections = vec![];
    let mut headings = Vec::<String>::new();
    for n in body.children() {
        if n.has_tag_name("p") {
            let mut text = content(n);
            if text.is_empty() {
                continue;
            }
            if let Some(level) = n
                .descendants()
                .find(|t| t.has_tag_name("pStyle"))
                .and_then(|t| attr(t, "val"))
                .and_then(|s| {
                    s.to_lowercase()
                        .strip_prefix("heading")?
                        .parse::<usize>()
                        .ok()
                })
                .filter(|n| (1..=6).contains(n))
            {
                headings.resize(level, String::new());
                headings[level - 1] = text.clone();
            }
            if n.descendants().any(|t| t.has_tag_name("numPr")) {
                text.insert_str(0, "• ")
            }
            sections.push(json!({"headingPath":headings,"text":text}))
        } else if n.has_tag_name("tbl") {
            for tr in n.children().filter(|t| t.has_tag_name("tr")) {
                let cells = tr
                    .children()
                    .filter(|t| t.has_tag_name("tc"))
                    .map(|c| {
                        c.children()
                            .filter(|t| t.has_tag_name("p"))
                            .map(content)
                            .collect::<Vec<_>>()
                            .join("\n")
                    })
                    .collect::<Vec<_>>();
                sections.push(json!({"headingPath":headings,"text":cells.join("\t")}))
            }
        }
        limit(sections.len() <= 100000)?;
    }
    if sections.is_empty() {
        return Err("NO_TEXT");
    }
    Ok(json!({"sections":sections}))
}
fn days(y: i32, m: usize) -> usize {
    match m {
        2 => 28 + usize::from(y % 4 == 0 && (y % 100 != 0 || y % 400 == 0)),
        4 | 6 | 9 | 11 => 30,
        1..=12 => 31,
        _ => 0,
    }
}
pub fn date(s: &str) -> bool {
    if !s.is_ascii()
        || s.len() < 10
        || &s[4..5] != "-"
        || &s[7..8] != "-"
        || s.len() > 10 && (!s[10..].starts_with('T') || !s.ends_with('Z'))
    {
        return false;
    }
    if !s[..4].bytes().all(|c| c.is_ascii_digit()) {
        return false;
    }
    if s.len() > 10 {
        if s.len() < 20
            || &s[13..14] != ":"
            || &s[16..17] != ":"
            || s[11..13].parse::<u8>().unwrap_or(99) > 23
            || s[14..16].parse::<u8>().unwrap_or(99) > 59
            || s[17..19].parse::<u8>().unwrap_or(99) > 59
        {
            return false;
        }
        if s.len() > 20
            && (!s[19..].starts_with('.')
                || s.len() == 21
                || !s[20..s.len() - 1].bytes().all(|c| c.is_ascii_digit()))
        {
            return false;
        }
    }
    let day = s[8..10].parse::<usize>().unwrap_or(0);
    day > 0 && day <= days(s[..4].parse().unwrap_or(0), s[5..7].parse().unwrap_or(0))
}
fn serial(v: f64, modern: bool) -> Result<Cell> {
    if !modern && (60.0..61.0).contains(&v) {
        return Ok((
            json!(format!("Excel serial date {v} (1900-02-29 does not exist)")),
            "string",
        ));
    }
    if !(-600000.0..2957000.0).contains(&v) {
        return Err(BAD);
    }
    let mut y = if modern { 1904 } else { 1900 };
    let ms = (v * 86400000.).round() as i64;
    let t = ms.rem_euclid(86400000);
    let mut d = ms.div_euclid(86400000)
        + if modern {
            0
        } else if v < 60. {
            -1
        } else {
            -2
        };
    while d < 0 {
        y -= 1;
        d += 337 + days(y, 2) as i64
    }
    while d >= 337 + days(y, 2) as i64 {
        d -= 337 + days(y, 2) as i64;
        y += 1
    }
    let mut m = 1;
    while d >= days(y, m) as i64 {
        d -= days(y, m) as i64;
        m += 1
    }
    Ok((
        json!(format!(
            "{y:04}-{m:02}-{:02}T{:02}:{:02}:{:02}.{:03}Z",
            d + 1,
            t / 3600000,
            t / 60000 % 60,
            t / 1000 % 60,
            t % 1000
        )),
        "date",
    ))
}
fn workbook(files: &Parts) -> Result<Value> {
    let book = xml(files, "xl/workbook.xml")?;
    let modern = book
        .descendants()
        .any(|n| n.has_tag_name("workbookPr") && matches!(attr(n, "date1904"), Some("1" | "true")));
    let rel = xml(files, "xl/_rels/workbook.xml.rels")?;
    let mut shared = vec![];
    let mut styles = vec![];
    if files.contains_key("xl/sharedStrings.xml") {
        shared = xml(files, "xl/sharedStrings.xml")?
            .descendants()
            .filter(|n| n.has_tag_name("si"))
            .map(content)
            .collect()
    }
    if files.contains_key("xl/styles.xml") {
        let doc = xml(files, "xl/styles.xml")?;
        let custom = doc
            .descendants()
            .filter(|n| {
                n.has_tag_name("numFmt")
                    && attr(*n, "formatCode").is_some_and(|s| {
                        s.split('"').step_by(2).any(|s| {
                            s.split(']')
                                .next_back()
                                .unwrap_or_default()
                                .contains(['y', 'd', 'Y', 'D'])
                        })
                    })
            })
            .filter_map(|n| attr(n, "numFmtId"))
            .collect::<BTreeSet<_>>();
        for xf in doc.descendants().filter(|n| {
            n.has_tag_name("xf") && n.parent().is_some_and(|n| n.has_tag_name("cellXfs"))
        }) {
            let id = attr(xf, "numFmtId").unwrap_or("");
            styles.push(matches!(id.parse::<usize>(), Ok(14..=22 | 45..=47)) || custom.contains(id))
        }
    }
    let mut remaining = 100000;
    let mut sheets = vec![];
    let mut warning = false;
    for sh in book.descendants().filter(|n| n.has_tag_name("sheet")) {
        limit(sheets.len() < 8)?;
        let id = attr(sh, "id").ok_or(BAD)?;
        let link = rel
            .descendants()
            .find(|n| attr(*n, "Id") == Some(id) && attr(*n, "TargetMode") != Some("External"))
            .and_then(|n| attr(n, "Target"))
            .ok_or(BAD)?;
        let path = if let Some(s) = link.strip_prefix('/') {
            s.to_owned()
        } else {
            format!("xl/{link}")
        };
        if !path.starts_with("xl/worksheets/")
            || !path.ends_with(".xml")
            || path.matches('/').count() != 2
        {
            return Err(BAD);
        }
        let doc = xml(files, &path)?;
        if !doc.root_element().has_tag_name("worksheet") {
            return Err(BAD);
        }
        let mut rows = vec![];
        let mut width = 0;
        for r in doc.descendants().filter(|n| n.has_tag_name("row")) {
            let index = attr(r, "r").ok_or(BAD)?.parse::<usize>().map_err(|_| BAD)?;
            limit(index > rows.len() && index <= 10000)?;
            rows.resize(index, Vec::new());
            let row = &mut rows[index - 1];
            let mut seen = BTreeSet::new();
            for c in r.children().filter(|n| n.has_tag_name("c")) {
                let pos = attr(c, "r").ok_or(BAD)?;
                let k = pos.bytes().take_while(u8::is_ascii_uppercase).count();
                if !(1..=3).contains(&k) || pos[k..] != index.to_string() {
                    return Err(BAD);
                }
                let col = pos[..k]
                    .bytes()
                    .fold(0usize, |x, b| x * 26 + (b - 64) as usize);
                width = width.max(col);
                limit(width <= 128 && index * width <= remaining && seen.insert(col))?;
                row.resize(row.len().max(col), (Value::Null, "empty"));
                let cached = c.children().find(|n| n.has_tag_name("v"));
                let v = cached.and_then(|n| n.text()).unwrap_or_default();
                let cell = if cached.is_none() && c.children().any(|n| n.has_tag_name("f")) {
                    warning = true;
                    (Value::Null, "empty")
                } else {
                    match attr(c, "t").unwrap_or("n") {
                        "s" => (
                            json!(shared
                                .get(v.parse::<usize>().map_err(|_| BAD)?)
                                .ok_or(BAD)?),
                            "string",
                        ),
                        "inlineStr" => (json!(content(c)), "string"),
                        "str" | "e" => (json!(v), "string"),
                        "b" if matches!(v, "0" | "1") => (json!(v == "1"), "boolean"),
                        "d" if date(v) => (json!(v), "date"),
                        "n" if v.is_empty() => (Value::Null, "empty"),
                        "n" => {
                            let n = v.parse::<f64>().map_err(|_| BAD)?;
                            if !n.is_finite() {
                                return Err(BAD);
                            }
                            if styles.get(
                                attr(c, "s")
                                    .unwrap_or("0")
                                    .parse::<usize>()
                                    .map_err(|_| BAD)?,
                            ) == Some(&true)
                            {
                                serial(n, modern)?
                            } else {
                                (json!(n), "number")
                            }
                        }
                        _ => return Err(BAD),
                    }
                };
                row[col - 1] = cell;
            }
        }
        sheets.push(sheet(attr(sh, "name").ok_or(BAD)?, rows, &mut remaining)?)
    }
    if sheets.is_empty() {
        return Err(BAD);
    }
    Ok(json!({"sheets":sheets,"missingFormulaCache":warning}))
}
