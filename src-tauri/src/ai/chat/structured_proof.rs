//! KakDela structured-proof.ts and the owned-record portion of claim-support.ts.
use pulldown_cmark::{Event, Parser};
use serde::de::{Deserialize, Deserializer, Error, MapAccess, SeqAccess, Visitor};
use serde_json::Value;

// Value alone silently overwrites duplicate members. Reject them before a
// provider's verdict, tool arguments or a nested support quote is interpreted.
struct Unique(Value);
impl<'de> Deserialize<'de> for Unique {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        deserializer.deserialize_any(JsonVisitor).map(Unique)
    }
}
struct JsonVisitor;
impl<'de> Visitor<'de> for JsonVisitor {
    type Value = Value;
    fn expecting(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("JSON with unique member names")
    }
    fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Value, A::Error> {
        let mut obj = serde_json::Map::new();
        while let Some(key) = map.next_key::<String>()? {
            if obj.contains_key(&key) {
                return Err(A::Error::custom("duplicate member"));
            }
            obj.insert(key, map.next_value::<Unique>()?.0);
        }
        Ok(Value::Object(obj))
    }
    fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<Value, A::Error> {
        let mut array = Vec::new();
        while let Some(item) = seq.next_element::<Unique>()? {
            array.push(item.0);
        }
        Ok(Value::Array(array))
    }
    fn visit_unit<E>(self) -> Result<Value, E> {
        Ok(Value::Null)
    }
    fn visit_str<E>(self, v: &str) -> Result<Value, E> {
        Ok(v.into())
    }
    fn visit_bool<E>(self, v: bool) -> Result<Value, E> {
        Ok(v.into())
    }
    fn visit_i64<E>(self, v: i64) -> Result<Value, E> {
        Ok(v.into())
    }
    fn visit_u64<E>(self, v: u64) -> Result<Value, E> {
        Ok(v.into())
    }
    fn visit_f64<E>(self, v: f64) -> Result<Value, E> {
        Ok(v.into())
    }
}
pub(super) fn unique_json(raw: &str) -> Option<Value> {
    serde_json::from_str::<Unique>(raw).ok().map(|u| u.0)
}

fn bounded(value: &Value, depth: usize, remaining: &mut usize) -> bool {
    if depth > 8 {
        return false;
    }
    let child = |v: &Value| {
        if *remaining == 0 {
            return false;
        }
        *remaining -= 1;
        bounded(v, depth + 1, remaining)
    };
    match value {
        Value::Array(a) => a.iter().all(child),
        Value::Object(o) => o.values().all(child),
        _ => true,
    }
}

fn conjunction(proof: &Value, actual: &Value, root: bool) -> bool {
    if !root && actual.get("citationId").is_some() {
        return false;
    }
    match (proof, actual) {
        (Value::Array(a), Value::Array(b)) => {
            a.len() == b.len() && a.iter().zip(b).all(|(p, v)| conjunction(p, v, false))
        }
        (Value::Object(a), Value::Object(b)) => a
            .iter()
            .all(|(k, p)| b.get(k).is_some_and(|v| conjunction(p, v, false))),
        _ => proof == actual,
    }
}

fn owned(proof: &Value, record: &Value, root: bool) -> bool {
    if !root && record.get("citationId").is_some() {
        return false;
    }
    match record {
        Value::Object(o) => {
            conjunction(proof, record, true) || o.values().any(|v| owned(proof, v, false))
        }
        Value::Array(a) => a.iter().any(|v| owned(proof, v, false)),
        _ => false,
    }
}

// Replace only soft breaks in prose. Preserve Markdown structure, code,
// explicit hard breaks, and JSON. Keep the original bytes for display.
fn fold(text: &str) -> std::borrow::Cow<'_, str> {
    if !text.contains('\n') || text.trim_start().starts_with(['{', '[']) {
        return text.into();
    }
    let mut result = String::new();
    let mut pos = 0;
    for (event, span) in Parser::new(text).into_offset_iter() {
        if matches!(event, Event::SoftBreak) {
            result.push_str(&text[pos..span.start]);
            result.push(' ');
            pos = text.len() - text[span.end..].trim_start_matches([' ', '\t']).len();
        }
    }
    result.push_str(&text[pos..]);
    result.into()
}

fn candidate(record: &Value, quote: &str) -> bool {
    if quote.trim().chars().count() < 3 {
        return false;
    }
    let fields = ["title", "text", "description", "location", "heading"];
    if fields
        .iter()
        .any(|k| record[*k].as_str().is_some_and(|s| s.contains(quote)))
    {
        return true;
    }
    let raw = quote.trim();
    if raw.starts_with(['{', '"']) {
        let json = if raw.starts_with('{') {
            raw.to_owned()
        } else {
            format!("{{{raw}}}")
        };
        if let Some(proof) = unique_json(&json) {
            return proof
                .as_object()
                .is_some_and(|o| o.keys().any(|k| k != "citationId"))
                && bounded(&proof, 0, &mut 64)
                && owned(&proof, record, true);
        }
        if raw.starts_with('{') || raw.contains("\":") {
            return false;
        }
    }
    let folded = fold(quote);
    fields.iter().any(|k| {
        record[*k]
            .as_str()
            .is_some_and(|s| fold(s).contains(folded.as_ref()))
    })
}

pub(super) fn matches(record: &Value, quote: &str) -> bool {
    candidate(record, quote)
        || (quote.contains('\\')
            && serde_json::from_str::<String>(&format!("\"{quote}\""))
                .is_ok_and(|decoded| decoded != quote && candidate(record, &decoded)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn one_owned_record_and_exact_fields() {
        let record = json!({"citationId":"c1","tasks":[{"text":"A","status":"OPEN"},{"text":"B","status":"DONE"}],"child":{"citationId":"c2","text":"A","status":"DONE"},"userLocalTime":{"start":"12:00","end":"12:30"},"reasons":["JOURNAL_CATALOG"]});
        for ok in [
            r#""text":"A","status":"OPEN""#,
            r#"\"status\":\"OPEN\",\"text\":\"A\""#,
            r#"{"userLocalTime":{"start":"12:00"}}"#,
            r#""reasons":["JOURNAL_CATALOG"]"#,
        ] {
            assert!(matches(&record, ok), "{ok}");
        }
        for bad in [
            r#""status":"DONE","status":"OPEN""#,
            r#""status":"DONE","\u0073tatus":"OPEN""#,
            r#""text":"A","status":"DONE""#,
            r#""child":{"text":"A"}"#,
            r#""child":null"#,
            r#""reasons":[]"#,
            r#""citationId":"c1""#,
            r#""userLocalTime":{"start":12}"#,
        ] {
            assert!(!matches(&record, bad), "{bad}");
        }
        assert!(!bounded(&json!({"items":vec![1;64]}), 0, &mut 64));
        assert!(!bounded(&json!([[[[[[[[[1]]]]]]]]]), 0, &mut 64));
        assert!(unique_json(r#"{"exactUserRequest":false,"exactUserRequest":true}"#).is_none());
    }
    #[test]
    fn only_prose_wraps() {
        let literal = r#"{"owner":"Alex"}"#;
        assert!(matches(&json!({"text":literal}), literal));
        let record =
            json!({"text":"Agreement is recorded. Completion is unknown.\n- [ ] Check contrast"});
        for ok in [
            "Agreement is recorded.\nCompletion is unknown.\n- [ ] Check contrast",
            r"Agreement is recorded.\nCompletion is unknown.\n- [ ] Check contrast",
        ] {
            assert!(matches(&record, ok))
        }
        for (text, quote) in [
            ("- [ ] First\n- [x] Second", "- [ ] First - [x] Second"),
            ("~~~text\nFirst\nSecond\n~~~", "First Second"),
            ("Code \x60First\nSecond\x60", "Code \x60First Second\x60"),
            ("First  \nSecond", "First Second"),
            (
                "{\"first\":1,\n\"second\":2}",
                "{\"first\":1, \"second\":2}",
            ),
        ] {
            assert!(!matches(&json!({"text":text}), quote))
        }
    }
}
