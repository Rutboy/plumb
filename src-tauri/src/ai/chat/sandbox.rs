//! Fresh, import-free WebAssembly memory for one input. No WASI or host calls.
use std::{
    sync::OnceLock,
    time::{Duration, Instant},
};
use wasmi::{Config, Engine, Linker, Module, Store, TypedResumableCall};
const CODE: &[u8] = include_bytes!(concat!(
    env!("OUT_DIR"),
    "/wasm32-unknown-unknown/release/plumb_extractor.wasm"
));
const BAD: &str = "CORRUPT";
const FAILED: &str = "SANDBOX";
const SLICE: u64 = 5_000_000;
pub(super) fn parse(
    kind: u32,
    bytes: &[u8],
    active: impl Fn() -> bool,
) -> Result<String, &'static str> {
    static MODULE: OnceLock<Option<Module>> = OnceLock::new();
    let module = MODULE
        .get_or_init(|| {
            let engine = Engine::new(Config::default().consume_fuel(true));
            Module::new(&engine, CODE)
                .ok()
                .filter(|m| m.imports().next().is_none())
        })
        .as_ref()
        .ok_or(FAILED)?;
    if bytes.len() > 10485760 || !active() {
        return Err("LIMIT");
    }
    let engine = module.engine();
    let mut store = Store::new(engine, ());
    store.set_fuel(SLICE).map_err(|_| FAILED)?;
    let instance = Linker::new(engine)
        .instantiate_and_start(&mut store, module)
        .map_err(|_| FAILED)?;
    let memory = instance.get_memory(&store, "memory").ok_or(FAILED)?;
    let allocate = instance
        .get_typed_func::<u32, u32>(&store, "allocate")
        .map_err(|_| FAILED)?;
    let extract = instance
        .get_typed_func::<u32, u64>(&store, "extract")
        .map_err(|_| FAILED)?;
    let deadline = Instant::now() + Duration::from_secs(15);
    let ptr = allocate
        .call(&mut store, bytes.len() as u32)
        .map_err(|_| FAILED)?;
    memory
        .write(&mut store, ptr as usize, bytes)
        .map_err(|_| FAILED)?;
    let mut call = extract.call_resumable(&mut store, kind);
    for _ in 0..2000 {
        if Instant::now() >= deadline || !active() {
            return Err("TIMEOUT");
        }
        match call.map_err(|_| BAD)? {
            TypedResumableCall::Finished(result) => {
                let size = result as u32 as usize;
                if size > 2097152 {
                    return Err("LIMIT");
                }
                let mut output = vec![0; size];
                memory
                    .read(&store, (result >> 32) as usize, &mut output)
                    .map_err(|_| BAD)?;
                let text = String::from_utf8(output).map_err(|_| BAD)?;
                return match text.as_str() {
                    "ENCODING" => Err("ENCODING"),
                    "LIMIT" => Err("LIMIT"),
                    "ENCRYPTED" => Err("ENCRYPTED"),
                    "NO_TEXT" => Err("NO_TEXT"),
                    _ if text.starts_with('{') => Ok(text),
                    _ => Err(BAD),
                };
            }
            TypedResumableCall::OutOfFuel(pause) => {
                store.set_fuel(SLICE).map_err(|_| FAILED)?;
                call = pause.resume(&mut store)
            }
            _ => return Err(BAD),
        }
    }
    Err("TIMEOUT")
}

#[test]
fn isolated_formats() {
    let calls = std::cell::Cell::new(0);
    assert_eq!(
        parse(2, &b"line\n".repeat(150000), || {
            calls.set(calls.get() + 1);
            calls.get() < 3
        }),
        Err("TIMEOUT")
    );
    assert_eq!(parse(2, &vec![0; 10485761], || true), Err("LIMIT"));
    assert_eq!(parse(4, &b"x\n".repeat(10001), || true), Err("LIMIT"));
    assert_eq!(
        parse(2, b"a\r\nb", || true).unwrap(),
        r#"{"schemaVersion":1,"sections":[{"text":"a\r\nb"}]}"#
    );
    assert!(parse(2, &[255], || true).is_err());
    assert!(parse(4, b"\"unclosed", || true).is_err());
    assert!(parse(4, b"name;value\n\"a\nb\";true", || true)
        .unwrap()
        .contains("boolean"));
    assert!(parse(0, b"not PDF", || true).is_err());
    assert!(parse(5, b"PK\x03\x04", || true).is_err());
}

#[cfg(test)]
pub(super) mod tests {
    use super::*;
    use serde_json::Value;
    use std::io::{Cursor, Write};
    pub(crate) fn office(xlsx: bool, extra: &[(&str, &str)]) -> Vec<u8> {
        let mut writer = zip::ZipWriter::new(Cursor::new(vec![]));
        let mut parts = if xlsx {
            vec![
                (
                    "[Content_Types].xml",
                    r#"<Types><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/></Types>"#,
                ),
                (
                    "xl/workbook.xml",
                    r#"<workbook xmlns:r="urn:relationships"><sheets><sheet name="Sales" r:id="r1"/></sheets></workbook>"#,
                ),
                (
                    "xl/_rels/workbook.xml.rels",
                    r#"<Relationships><Relationship Id="r1" Target="worksheets/sheet1.xml"/></Relationships>"#,
                ),
                (
                    "xl/worksheets/sheet1.xml",
                    r#"<worksheet><sheetData><row r="2"><c r="A2" t="inlineStr"><is><t>2026-03-01</t></is></c><c r="C2" t="d"><v>2026-03-01</v></c><c r="D2"><f>6*7</f><v>42</v></c><c r="E2"><f>1</f></c></row></sheetData></worksheet>"#,
                ),
            ]
        } else {
            vec![
                (
                    "[Content_Types].xml",
                    r#"<Types><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>"#,
                ),
                (
                    "word/document.xml",
                    r#"<w:document xmlns:w="urn:test"><w:body><w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Heading</w:t></w:r></w:p><w:p><w:pPr><w:numPr/></w:pPr><w:r><w:t>Item</w:t></w:r></w:p></w:body></w:document>"#,
                ),
            ]
        };
        parts.extend_from_slice(extra);
        for (path, data) in parts {
            writer
                .start_file(path, zip::write::SimpleFileOptions::default())
                .unwrap();
            writer.write_all(data.as_bytes()).unwrap();
        }
        writer.finish().unwrap().into_inner()
    }
    #[test]
    fn office_and_hostile_zip() {
        let parsed = |kind, bytes: &[u8]| {
            serde_json::from_str::<Value>(&parse(kind, bytes, || true).unwrap()).unwrap()
        };
        let doc = parsed(1, &office(false, &[]));
        assert_eq!(doc["sections"][1]["text"], "• Item");
        assert_eq!(doc["sections"][1]["headingPath"][0], "Heading");
        let book = parsed(5, &office(true, &[]));
        assert_eq!(
            book["sheets"][0]["cellTypes"][0],
            serde_json::json!(["string", "empty", "date", "number", "empty"])
        );
        assert_eq!(book["missingFormulaCache"], true);
        for extra in [
            ("../escape", "bad"),
            ("word/vbaProject.bin", "bad"),
            ("x.xml", "<!DOCTYPE x><x/>"),
            ("x.xml", "a".repeat(100000).leak() as &str),
        ] {
            assert!(parse(1, &office(false, &[extra]), || true).is_err())
        }
    }
    pub(crate) fn pdf(pages: usize, content: &str, encrypted: bool) -> Vec<u8> {
        let kids = (0..pages)
            .map(|i| format!("{} 0 R", 4 + i * 2))
            .collect::<Vec<_>>()
            .join(" ");
        let mut objects = vec![
            "<< /Type /Catalog /Pages 2 0 R >>".to_string(),
            format!("<< /Type /Pages /Kids [{kids}] /Count {pages} >>"),
            "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>".to_string(),
        ];
        for i in 0..pages {
            let body = if content.is_empty() {
                String::new()
            } else {
                format!("BT /F1 12 Tf 20 100 Td ({content} {i}) Tj ET")
            };
            objects.push(format!("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Resources << /Font << /F1 3 0 R >> >> /Contents {} 0 R >>",5+2*i));
            objects.push(format!(
                "<< /Length {} >>\nstream\n{body}\nendstream",
                body.len()
            ));
        }
        let mut value = "%PDF-1.4\n".to_string();
        let n = objects.len() + 1;
        let mut xref = format!("xref\n0 {n}\n0000000000 65535 f \n");
        for (i, obj) in objects.iter().enumerate() {
            xref += &format!("{:010} 00000 n \n", value.len());
            value += &format!("{} 0 obj\n{obj}\nendobj\n", i + 1)
        }
        let encryption = if encrypted {
            " /Encrypt << /Filter /Standard /V 1 /R 2 /P -4 >>"
        } else {
            ""
        };
        value += &format!(
            "{xref}trailer\n<< /Size {n} /Root 1 0 R{encryption} >>\nstartxref\n{}\n%%EOF",
            value.len()
        );
        value.into_bytes()
    }
    #[test]
    fn ordered_pages_and_limits() {
        let doc = parse(0, &pdf(2, "value", false), || true).unwrap();
        assert!(doc.contains("value 0") && doc.contains("value 1"));
        assert!(parse(0, &pdf(1, "", false), || true).is_err());
        assert!(parse(0, &pdf(1, "test", true), || true).is_err());
        assert_eq!(parse(0, &pdf(201, "value", false), || true), Err("LIMIT"));
        assert_eq!(
            parse(3, &[255, 254, 65, 0], || true).unwrap(),
            r#"{"schemaVersion":1,"sections":[{"text":"A"}]}"#
        );
        assert!(parse(2, &vec![65; 32769], || true).is_err());
    }
}
