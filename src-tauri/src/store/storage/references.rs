use crate::model::{Error, Result};
use percent_encoding::percent_decode_str;
use pulldown_cmark::{Event, Options, Parser, Tag};
use rusqlite::{types::ValueRef, Connection};
use std::collections::{HashMap, HashSet};
use uuid::Uuid;

#[derive(Default)]
pub(super) struct Use {
    pub spaces: HashSet<String>,
    pub unassigned: bool,
}

pub(super) fn scan(
    db: &Connection,
    ids: impl IntoIterator<Item = Uuid>,
) -> Result<HashMap<Uuid, Use>> {
    let ids: HashSet<_> = ids.into_iter().collect();
    let mut found = HashMap::<Uuid, Use>::new();
    if ids.is_empty() {
        return Ok(found);
    }
    let all_spaces: HashSet<String> = db
        .prepare("SELECT id FROM workspaces")?
        .query_map([], |row| row.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    let note_spaces: HashMap<String, String> = db
        .prepare("SELECT id,workspace_id FROM notes")?
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?
        .collect::<rusqlite::Result<_>>()?;
    let mut calendar_spaces = HashMap::<String, Vec<String>>::new();
    let mut calendars = db.prepare("SELECT calendar_id,workspace_id FROM calendar_spaces")?;
    for membership in calendars.query_map([], |row| Ok((row.get(0)?, row.get(1)?)))? {
        let (calendar, space) = membership?;
        calendar_spaces.entry(calendar).or_default().push(space);
    }
    let mut schema = db.prepare(
        "SELECT name FROM pragma_table_list WHERE schema='main' AND type='table'
         AND name NOT GLOB 'sqlite_*' AND name<>'attachments'",
    )?;
    for name in schema.query_map([], |row| row.get::<_, String>(0))? {
        // Use the physical tables, including archived and deleted content. An
        // index or a single editor's current Markdown is not an authority.
        let name = name?.replace('"', "\"\"");
        let mut table = db.prepare(&format!("SELECT * FROM main.\"{name}\""))?;
        let columns = table.column_count();
        let space_column = table
            .column_index("workspace_id")
            .ok()
            .or_else(|| table.column_index("space").ok());
        let note_column = table.column_index("note_id").ok();
        let calendar_column = table.column_index("calendar_id").ok().or_else(|| {
            (name == "calendars")
                .then(|| table.column_index("id").ok())
                .flatten()
        });
        let mut rows = table.query([])?;
        while let Some(row) = rows.next()? {
            let space = space_column
                .and_then(|i| row.get_ref(i).ok()?.as_str().ok())
                .filter(|s| all_spaces.contains(*s))
                .or_else(|| {
                    let note = row.get_ref(note_column?).ok()?.as_str().ok()?;
                    note_spaces.get(note).map(String::as_str)
                });
            let calendar = calendar_column
                .and_then(|i| row.get_ref(i).ok()?.as_str().ok())
                .and_then(|id| calendar_spaces.get(id));
            let mut retain = |id| {
                if ids.contains(&id) {
                    let use_ = found.entry(id).or_default();
                    if let Some(space) = space {
                        use_.spaces.insert(space.to_owned());
                    }
                    if let Some(calendar) = calendar {
                        use_.spaces.extend(calendar.iter().cloned());
                    }
                    if space.is_none() && calendar.is_none() {
                        use_.unassigned = true;
                    }
                }
            };
            for i in 0..columns {
                match row.get_ref(i)? {
                    ValueRef::Text(bytes) => {
                        let value = std::str::from_utf8(bytes).map_err(|_| Error::Database)?;
                        scan_text(value, &mut retain)?;
                    }
                    ValueRef::Blob(bytes) => scan_uuids(bytes, &mut retain),
                    _ => {}
                }
            }
        }
    }
    Ok(found)
}

fn scan_uuids(bytes: &[u8], retain: &mut impl FnMut(Uuid)) {
    if bytes.len() < 36 {
        return;
    }
    for (offset, _) in bytes[8..bytes.len() - 27]
        .iter()
        .enumerate()
        .filter(|(_, b)| **b == b'-')
    {
        let candidate = &bytes[offset..offset + 36];
        if candidate[13] == b'-' && candidate[18] == b'-' && candidate[23] == b'-' {
            if let Ok(id) = Uuid::try_parse_ascii(candidate) {
                retain(id);
            }
        }
    }
}

fn scan_text(value: &str, retain: &mut impl FnMut(Uuid)) -> Result<()> {
    scan_forms(value, retain)?;
    if value.contains('\\') {
        scan_json(value, 0, retain)?;
    }
    Ok(())
}

fn scan_json(text: &str, depth: usize, retain: &mut impl FnMut(Uuid)) -> Result<()> {
    let Ok(data) = serde_json::from_str::<serde_json::Value>(text) else {
        return Ok(());
    };
    if depth >= 8 {
        return Err(Error::Database);
    }
    let mut stack = vec![&data];
    while let Some(value) = stack.pop() {
        match value {
            serde_json::Value::Object(fields) => {
                for (key, value) in fields {
                    scan_forms(key, retain)?;
                    stack.push(value);
                }
            }
            serde_json::Value::Array(items) => stack.extend(items),
            serde_json::Value::String(text) => {
                scan_forms(text, retain)?;
                if text.contains('\\') {
                    scan_json(text, depth + 1, retain)?;
                }
            }
            _ => {}
        }
    }
    Ok(())
}

fn scan_forms(value: &str, retain: &mut impl FnMut(Uuid)) -> Result<()> {
    use std::borrow::Cow;
    let mut current = Cow::Borrowed(value);
    for _ in 0..8 {
        let bytes = current.as_bytes();
        scan_uuids(bytes, retain);
        if !bytes.iter().any(|b| matches!(b, b'%' | b'&' | b'\\')) {
            return Ok(());
        }
        let decoded = percent_decode_str(&current).decode_utf8_lossy();
        let mut normalized = String::with_capacity(decoded.len());
        let mut cursor = decoded.as_ref();
        while let Some((index, symbol)) =
            cursor.find(['&', '\\']).map(|i| (i, cursor.as_bytes()[i]))
        {
            normalized.push_str(&cursor[..index]);
            cursor = &cursor[index + 1..];
            if symbol == b'\\'
                && cursor
                    .as_bytes()
                    .first()
                    .is_some_and(u8::is_ascii_punctuation)
            {
                continue;
            }
            if symbol == b'&' {
                if let Some((character, tail)) = decode_entity(cursor) {
                    normalized.push(character);
                    cursor = tail;
                    continue;
                }
            }
            normalized.push(char::from(symbol));
        }
        normalized.push_str(cursor);
        if normalized.contains('&') {
            for event in Parser::new_ext(&normalized, Options::empty()) {
                match event {
                    Event::Start(Tag::Link { dest_url, .. } | Tag::Image { dest_url, .. }) => {
                        let decoded = percent_decode_str(&dest_url).decode_utf8_lossy();
                        scan_uuids(decoded.as_bytes(), retain);
                    }
                    Event::Text(text) => scan_uuids(text.as_bytes(), retain),
                    _ => {}
                }
            }
        }
        if normalized == current {
            return Ok(());
        }
        current = Cow::Owned(normalized);
    }
    Err(Error::Database)
}

fn decode_entity(tail: &str) -> Option<(char, &str)> {
    for (name, character) in [
        ("amp;", '&'),
        ("bsol;", '\\'),
        ("percnt;", '%'),
        ("sol;", '/'),
    ] {
        if let Some(rest) = tail.strip_prefix(name) {
            return Some((character, rest));
        }
    }
    let entity = tail.strip_prefix('#')?;
    let end = entity.as_bytes().iter().take(10).position(|b| *b == b';')?;
    let value = &entity[..end];
    let character = if let Some(hex) = value.strip_prefix(['x', 'X']) {
        u32::from_str_radix(hex, 16).ok()?
    } else {
        value.parse().ok()?
    };
    Some((char::from_u32(character)?, &entity[end + 1..]))
}
