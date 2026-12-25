//! One invocation per instance. No WASI, clocks, randomness or host imports.
use serde_json::{json, Value};
mod office;
type Result<T> = std::result::Result<T, &'static str>;
const BAD: &str = "CORRUPT";
const LIMIT: &str = "LIMIT";
const MAX: usize = 2 * 1024 * 1024;
fn limit(ok: bool) -> Result<()> {
    if ok {
        Ok(())
    } else {
        Err(LIMIT)
    }
}

fn decode(bytes: &[u8]) -> Result<String> {
    let bad = "ENCODING";
    let s = if bytes.starts_with(&[255, 254]) || bytes.starts_with(&[254, 255]) {
        if !bytes.len().is_multiple_of(2) {
            return Err(bad);
        }
        let mut u = vec![];
        for b in bytes[2..].as_chunks::<2>().0 {
            u.push(if bytes[0] == 255 {
                u16::from_le_bytes([b[0], b[1]])
            } else {
                u16::from_be_bytes([b[0], b[1]])
            });
        }
        String::from_utf16(&u).map_err(|_| bad)?
    } else {
        std::str::from_utf8(bytes)
            .map_err(|_| bad)?
            .trim_start_matches('\u{feff}')
            .to_owned()
    };
    if s.contains('\0') {
        return Err(bad);
    }
    Ok(s)
}
type Cell = (Value, &'static str);
fn scalar(s: &str) -> Cell {
    if s.is_empty() {
        return (Value::Null, "empty");
    }
    if let Ok(v) = serde_json::from_str::<Value>(s) {
        if v.is_boolean() {
            return (v, "boolean");
        }
        if v.is_number() && s.trim() == s {
            return (v, "number");
        }
    }
    (json!(s), if office::date(s) { "date" } else { "string" })
}
fn sheet(name: &str, mut rows: Vec<Vec<Cell>>, remaining: &mut usize) -> Result<Value> {
    let width = rows.iter().map(Vec::len).max().unwrap_or_default();
    limit(
        name.encode_utf16().count() <= 240
            && rows.len() <= 10000
            && width <= 128
            && width * rows.len() <= *remaining,
    )?;
    *remaining -= width * rows.len();
    for row in &mut rows {
        row.resize(width, (Value::Null, "empty"))
    }
    let columns = (0..width)
        .map(|i| {
            let header = &rows[0][i].0;
            let name = if header.is_null() {
                format!("Column {}", i + 1)
            } else if let Some(s) = header.as_str() {
                s.to_owned()
            } else {
                header.to_string()
            };
            let mut types = rows
                .iter()
                .skip(1)
                .map(|r| r[i].1)
                .filter(|s| *s != "empty");
            let first = types.next().unwrap_or("mixed");
            json!({"name":name,"type":if types.all(|t|t==first){first}else{"mixed"}})
        })
        .collect::<Vec<_>>();
    let (values, types): (Vec<Vec<_>>, Vec<Vec<_>>) = rows
        .into_iter()
        .skip(1)
        .map(|r| r.into_iter().unzip())
        .unzip();
    Ok(json!({"name":name,"columns":columns,"rows":values,"cellTypes":types}))
}
fn csv(s: &str) -> Result<Value> {
    let mut quote = false;
    let mut counts = [0; 3];
    let separators = [',', ';', '\t'];
    for c in s.chars() {
        if c == '"' {
            quote = !quote
        } else if !quote {
            if matches!(c, '\n' | '\r') {
                break;
            }
            if let Some(i) = separators.iter().position(|v| *v == c) {
                counts[i] += 1
            }
        }
    }
    let delim = separators[(0..3).rev().max_by_key(|i| counts[*i]).unwrap()];
    let (mut rows, mut row, mut field) = (vec![], vec![], String::new());
    let (mut quoted, mut ended, mut cells) = (false, false, 0);
    let mut it = s.chars().peekable();
    loop {
        let next = it.next();
        if quoted {
            match next {
                None => return Err(BAD),
                Some('"') if it.peek() == Some(&'"') => {
                    it.next();
                    field.push('"')
                }
                Some('"') => {
                    quoted = false;
                    ended = true
                }
                Some(c) => field.push(c),
            }
        } else if next.is_none() || next == Some(delim) || matches!(next, Some('\r' | '\n')) {
            if next.is_none() && row.is_empty() && field.is_empty() && !ended {
                break;
            }
            cells += 1;
            limit(cells <= 100000 && field.encode_utf16().count() <= 32768 && row.len() < 128)?;
            row.push(scalar(&field));
            field.clear();
            ended = false;
            if next != Some(delim) {
                if next == Some('\r') && it.peek() == Some(&'\n') {
                    it.next();
                }
                rows.push(std::mem::take(&mut row));
                limit(rows.len() <= 10000)?;
            }
            if next.is_none() {
                break;
            }
        } else if ended {
            return Err(BAD);
        } else if next == Some('"') {
            if !field.is_empty() {
                return Err(BAD);
            }
            quoted = true
        } else {
            field.push(next.unwrap())
        }
        limit(field.len() <= 131072)?;
    }
    if rows.is_empty() {
        return Err(BAD);
    }
    Ok(json!({"sheets":[sheet("CSV",rows,&mut 100000)?]}))
}
fn pdf(bytes: &[u8]) -> Result<Value> {
    if !bytes.starts_with(b"%PDF-") {
        return Err(BAD);
    }
    let doc = lopdf::Document::load_mem(bytes).map_err(|_| BAD)?;
    if doc.is_encrypted() || doc.trailer.has(b"Encrypt") {
        return Err("ENCRYPTED");
    }
    let pages = doc.get_pages();
    limit(pages.len() <= 200)?;
    let mut sections = vec![];
    let mut total = 0;
    let mut readable = false;
    for page in pages.keys() {
        let text = doc.extract_text(&[*page]).map_err(|_| BAD)?;
        readable |= !text.trim().is_empty();
        total += text.len();
        limit(total <= MAX)?;
        sections.push(json!({"page":page,"text":text}));
    }
    if !readable {
        return Err("NO_TEXT");
    }
    Ok(json!({"sections":sections}))
}
fn parse(bytes: &[u8], kind: u32) -> Result<Vec<u8>> {
    limit(!bytes.is_empty() && bytes.len() <= 10 * 1024 * 1024)?;
    let mut value = match kind {
        0 => pdf(bytes)?,
        1 | 5 => office::extract(bytes, kind == 5)?,
        2 | 3 => {
            let text = decode(bytes)?;
            limit(
                text.len() <= MAX
                    && text
                        .split(['\n', '\r'])
                        .all(|l| l.encode_utf16().count() <= 32768),
            )?;
            json!({"sections":[{"text":text}]})
        }
        4 => csv(&decode(bytes)?)?,
        _ => return Err(BAD),
    };
    value["schemaVersion"] = json!(1);
    let output = serde_json::to_vec(&value).map_err(|_| BAD)?;
    limit(output.len() <= MAX)?;
    Ok(output)
}

// The guest owns both buffers until the host drops the whole instance.
thread_local! {static INPUT:std::cell::RefCell<Vec<u8>>=const{std::cell::RefCell::new(Vec::new())};}
#[no_mangle]
pub extern "C" fn allocate(size: usize) -> usize {
    INPUT.with_borrow_mut(|b| {
        b.resize(size, 0);
        b.as_ptr() as usize
    })
}
#[no_mangle]
pub extern "C" fn extract(kind: u32) -> u64 {
    let out = INPUT
        .with_borrow(|b| parse(b, kind))
        .unwrap_or_else(|e| e.as_bytes().to_vec())
        .leak();
    ((out.as_ptr() as u64) << 32) | out.len() as u64
}
