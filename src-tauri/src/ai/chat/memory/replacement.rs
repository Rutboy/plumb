use super::{binding, has, norm, risky, string, whole};
use serde_json::Value;

enum Target<'a> {
    Named {
        label: String,
        previous: Option<&'a str>,
    },
    Family(Vec<String>),
}

pub(super) struct Replacement<'a> {
    target: Target<'a>,
    next: &'a str,
    bounded: bool,
    russian: bool,
}

// A literal correction is a USER command with an explicit field and next
// value. Recognize a single assignment and a verbatim replacement. If the
// wording leaves the target or the span uncertain, use the normal clarification
// path. Model output never supplies these parameters.
pub(super) fn parse(request: &str) -> Option<Replacement<'_>> {
    if request.chars().take(501).count() > 500
        || risky(request)
        || request.contains(['?', '？', '\0', '\n', '\r', '`'])
    {
        return None;
    }
    if let Some((replacement, tail)) = with_trailing_task(request) {
        return independent_task(tail).then_some(replacement);
    }
    parse_command(request)
}

fn with_trailing_task(request: &str) -> Option<(Replacement<'_>, &str)> {
    let separators = [". ", "; ", ", и ", ", and ", " и ", " and "];
    separators.iter().find_map(|sep| {
        let (head, tail) = request.split_once(sep)?;
        Some((parse_command(head)?, tail))
    })
}

const APOSTROPHES: [char; 7] = ['\'', '’', '‘', 'ʼ', 'ʻ', '＇', '′'];

// Preserve apostrophes inside words and require an explicit closing delimiter
// for every outer quotation before discarding its contents.
fn task_outside_quotes(tail: &str) -> Option<String> {
    let mut outside = String::new();
    let mut closing = None;
    let mut previous_is_word = false;
    let mut chars = tail
        .trim()
        .trim_end_matches(['.', '!', '?'])
        .chars()
        .peekable();
    while let Some(c) = chars.next() {
        let in_word = APOSTROPHES.contains(&c)
            && previous_is_word
            && chars.peek().is_some_and(|next| next.is_alphanumeric());
        previous_is_word = c.is_alphanumeric();
        if in_word {
            if closing.is_none() {
                outside.push(c);
            }
            continue;
        }
        if let Some(expected) = closing {
            if c == expected {
                closing = None;
            }
            continue;
        }
        closing = match c {
            '"' | '\'' | '＇' => Some(c),
            '‘' => Some('’'),
            '“' => Some('”'),
            '«' => Some('»'),
            '’' | '”' | '»' | 'ʼ' | 'ʻ' | '′' | '`' | '.' | '!' | '?' | ';' | ',' | ':' | '—'
            | '–' | '&' | '/' | '|' | '\r' | '\n' => return None,
            _ => {
                outside.push(c);
                continue;
            }
        };
        outside.push(' ');
    }
    closing.is_none().then_some(outside)
}

// Check the complete suffix before removing any quoted text. Once intent is
// clear, accept only one independent task after the memory correction.
fn contradicts(text: &str) -> bool {
    const CONFLICTS: &str = concat!(
        "not no never cancel disregard stop abort wait only just unless if or but except instead unchanged leave undo revert keep rather skip ",
        "не нет отмени отмените отмена отбой стоп стой подожди только лишь если или либо но кроме вместо оставь сохрани верни пропусти"
    );
    norm(text)
        .replace(APOSTROPHES, "'")
        .replace("n't", " not")
        .split(|c: char| !c.is_alphabetic())
        .any(|word| !word.is_empty() && CONFLICTS.split_whitespace().any(|marker| marker == word))
}

fn independent_task(tail: &str) -> bool {
    if tail.contains(['\n', '\r', '\0']) || contradicts(tail) {
        return false;
    }
    let tail = norm(tail);
    let Some(unquoted) = task_outside_quotes(&tail) else {
        return false;
    };
    let mut words = unquoted
        .split(|c: char| !c.is_alphabetic())
        .filter(|w| !w.is_empty());
    let verb = match words.next() {
        Some("then" | "also" | "затем" | "потом" | "также") => words.next(),
        first => first,
    };
    verb.is_some_and(super::independent_verb)
        && !words.any(|word| {
            matches!(
                word,
                "and" | "then" | "also" | "и" | "затем" | "потом" | "также"
            )
        })
}

pub(super) fn conflicting_tail(request: &str) -> bool {
    if let Some((_, tail)) = with_trailing_task(request) {
        return !independent_task(tail);
    }
    command_syntax(request).is_some_and(|syntax| {
        (syntax.names_memory || group_label(&syntax.head, syntax.russian).is_some())
            && (user_parameter(syntax.next).is_none()
                || syntax
                    .previous
                    .is_some_and(|previous| user_parameter(previous).is_none()))
    })
}

fn parameter(s: &str) -> Option<&str> {
    let s = s.trim();
    let quoted = [('«', '»'), ('“', '”'), ('"', '"'), ('\'', '\'')]
        .into_iter()
        .find_map(|(open, close)| s.strip_prefix(open)?.strip_suffix(close));
    let value = quoted.unwrap_or(s);
    if value.is_empty() || value.chars().count() > 300 || value.contains(['\n', '\r', '\0', '`']) {
        return None;
    }
    if quoted.is_none()
        && (!value.starts_with(char::is_alphanumeric)
            || !value.ends_with(char::is_alphanumeric)
            || !value.chars().all(|c| {
                c.is_alphanumeric()
                    || c.is_whitespace()
                    || c == '-'
                    || c == '_'
                    || APOSTROPHES.contains(&c)
            }))
    {
        return None;
    }
    Some(value)
}

fn user_parameter(s: &str) -> Option<&str> {
    let value = parameter(s)?;
    if value == s.trim() {
        // A bare parameter cannot absorb a second choice, a new operation
        // or a command delimiter. Quoting a literal value disambiguates it.
        if contradicts(value)
            || split_assignment(value).is_some()
            || binding::words(value).map(norm).any(|word| {
                matches!(
                    word.as_str(),
                    "and" | "or" | "to" | "from" | "и" | "или" | "на" | "с"
                )
            })
        {
            return None;
        }
    } else if value.contains(['"', '\'', '«', '»', '“', '”', '‘', '’']) {
        // A second quote boundary must not turn a command back into data.
        return None;
    }
    Some(value)
}

fn memory_label(s: &str) -> &str {
    s.strip_prefix("the ").unwrap_or(s)
}

fn group_label(label: &str, russian: bool) -> Option<Vec<String>> {
    let label = if russian {
        label.strip_prefix("один из ")?
    } else {
        memory_label(label.strip_prefix("one of ")?)
    };
    let first = label.split_whitespace().next()?;
    // The quantity is grammatical framing, not evidence about the records.
    let count = first.parse::<usize>().is_ok()
        || matches!(
            first,
            "two" | "three" | "двух" | "трех" | "several" | "нескольких"
        );
    let terms = super::terms(if count {
        label[first.len()..].trim_start()
    } else {
        label
    });
    (!terms.is_empty()).then_some(terms)
}

struct Syntax<'a> {
    head: String,
    previous: Option<&'a str>,
    next: &'a str,
    russian: bool,
    names_memory: bool,
}

// Compare delimiters as words. Preserve the byte ranges and original
// spelling of the user's operands even when case folding changes length.
fn split_word<'a>(input: &'a str, separator: &str) -> Option<(&'a str, &'a str)> {
    let mut rest = input;
    while let Some((word, tail)) = rest.split_once(char::is_whitespace) {
        if norm(word) == separator {
            return Some((
                input[..input.len() - rest.len()].trim_end(),
                tail.trim_start(),
            ));
        }
        rest = tail.trim_start();
    }
    None
}

fn command_syntax(clause: &str) -> Option<Syntax<'_>> {
    let clause = clause.trim().trim_end_matches(['.', '!']);
    if clause.chars().take(501).count() > 500 {
        return None;
    }
    let raw = clause.split_whitespace().next()?;
    let clause = if matches!(norm(raw).trim_end_matches(','), "пожалуйста" | "please") {
        clause[raw.len()..].trim_start()
    } else {
        clause
    };
    let verb = clause.split_whitespace().next()?;
    let russian = match norm(verb).as_str() {
        "обнови" | "измени" | "замени" => true,
        "update" | "change" | "replace" => false,
        _ => return None,
    };
    let clause = clause[verb.len()..].trim_start();
    let (leading, trailing, from, to) = if russian {
        ("в памяти ", " в памяти", "с", "на")
    } else {
        ("in memory ", " in memory", "from", "to")
    };
    let (head, next, previous) = if let Some((head, tail)) = split_word(clause, from) {
        let (previous, next) = split_word(tail, to)?;
        (head, next, Some(previous))
    } else {
        let (head, next) = split_word(clause, to)?;
        (head, next, None)
    };
    let head = norm(head);
    let names_memory = head.starts_with(leading) || head.ends_with(trailing);
    let head = head
        .strip_prefix(leading)
        .or_else(|| head.strip_suffix(trailing))
        .unwrap_or(&head);
    Some(Syntax {
        head: head.into(),
        previous,
        next,
        russian,
        names_memory,
    })
}

fn parse_command(clause: &str) -> Option<Replacement<'_>> {
    let Syntax {
        head,
        previous,
        next,
        russian,
        names_memory,
    } = command_syntax(clause)?;
    let previous = match previous {
        Some(previous) => Some(user_parameter(previous)?),
        None => None,
    };
    let raw_next = next.trim();
    let next = user_parameter(raw_next)?;
    // The host cannot infer where a free-text value ends and another
    // instruction begins. Only USER delimiters establish that boundary.
    let bounded = next != raw_next || !next.contains(char::is_whitespace);
    let target = if let Some(fields) = group_label(&head, russian).filter(|_| previous.is_none()) {
        Target::Family(fields)
    } else {
        if !names_memory || parameter(&head).is_none() || contradicts(&head) {
            return None;
        }
        let label = memory_label(&head);
        // Keep explicit structured updates on the established tool path.
        if binding::typed_field(label).is_some() {
            return None;
        }
        Target::Named {
            label: label.to_owned(),
            previous,
        }
    };
    Some(Replacement {
        target,
        bounded,
        next,
        russian,
    })
}

pub(super) fn split_assignment(text: &str) -> Option<(&str, &str)> {
    [" — ", " – ", " is ", " = "]
        .into_iter()
        .find_map(|separator| text.split_once(separator))
}

fn assignment(text: &str) -> Option<(&str, &str)> {
    let (label, tail) = split_assignment(text)?;
    let value = user_parameter(tail.trim_end_matches(['.', '!']))?;
    if label.contains(['\n', '\r', '\0', '?', '？', '`', ';']) || label.trim().is_empty() {
        return None;
    }
    Some((label, value))
}

// A stated previous value constrains an existing field even when the
// model omits or changes "previous". Only an exact, single assignment can
// supply a missing stored attribute. Never append over an occupied slot.
pub(super) fn typed_base(request: &str, fact: &Value, args: &Value) -> Option<Value> {
    let mut base = fact.clone();
    let syntax = command_syntax(request);
    let explicit = syntax.as_ref().and_then(|s| s.previous);
    let text = string(fact, "text");
    let slot = split_assignment(text).and_then(|(label, _)| binding::typed_field(&norm(label)));
    let fields = args["attributes"].as_object();
    if syntax.as_ref().is_some_and(|s| {
        binding::words(s.next)
            .map(norm)
            .any(|word| super::independent_verb(&word))
    }) {
        return None;
    }
    // An unrecognized command cannot turn an explicit pair of operands
    // into an unconditional edit through the ordinary attribute path.
    if explicit.is_none()
        && [("from", "to"), ("с", "на")].into_iter().any(|(from, to)| {
            let mut words = binding::words(request).map(norm);
            words.any(|w| w == from) && words.any(|w| w == to)
        })
    {
        return None;
    }
    if explicit.is_none() {
        if slot.is_some_and(|field| {
            fact["attributes"][field].is_null() && fields.is_some_and(|f| f.contains_key(field))
        }) {
            return None;
        }
        return Some(base);
    }
    let syntax = syntax?;
    let fields = fields?;
    if risky(request) || fields.len() != 1 {
        return None;
    }
    let (field, proposed) = fields.iter().next()?;
    let label = memory_label(&syntax.head);
    if binding::typed_field(label).is_some_and(|named| named != field) {
        return None;
    }
    let previous = syntax.previous?.trim();
    let next = syntax.next.trim();
    let matches = |value: &str, supplied: &str| {
        value == supplied
            || field == "deadline" && super::date_forms(value).iter().any(|date| date == supplied)
    };
    if !matches(proposed.as_str()?, next) {
        return None;
    }
    if let Some(stored) = fact["attributes"][field].as_str() {
        return matches(stored, previous).then_some(base);
    }

    let mut parts = binding::words(label);
    let position = if syntax.russian {
        parts.next()?
    } else {
        parts.last()?
    };
    let (stored_label, old) = assignment(text)?;
    if !syntax.names_memory
        || binding::typed_field(position)? != field
        || memory_label(&norm(stored_label)) != label
        || whole(stored_label, old)
        || !matches(old, previous)
        || next == old
        || args["previous"].as_object()?.len() != 1
        || args["previous"][field].as_str() != Some(old)
        || fact["attributes"].as_object()?.values().any(|other| {
            other
                .as_str()
                .is_none_or(|value| whole(value, old) || whole(old, value))
        })
    {
        return None;
    }
    base["attributes"][field] = Value::from(old);
    Some(base)
}

// A family is described by the request's field words. Its remaining label
// identifies the individual fact. The field words must each match once.
fn family_identity(label: &str, fields: &[String]) -> Option<String> {
    let label = norm(label);
    let words = memory_label(&label).split_whitespace().collect::<Vec<_>>();
    let mut used = vec![false; words.len()];
    for field in fields {
        let mut matches = words
            .iter()
            .enumerate()
            .filter(|(index, word)| !used[*index] && super::terms(word) == [field.as_str()]);
        let (index, _) = matches.next()?;
        if matches.next().is_some() {
            return None;
        }
        used[index] = true;
    }
    let identity = words
        .into_iter()
        .zip(used)
        .filter_map(|(word, used)| (!used).then_some(word))
        .collect::<Vec<_>>()
        .join(" ");
    (!identity.is_empty()).then_some(identity)
}

impl Replacement<'_> {
    pub(super) fn requires_choice(&self) -> bool {
        matches!(&self.target, Target::Family(_))
    }

    pub(super) fn matches(&self, fact: &Value) -> bool {
        fact["preference"].is_null() && self.matches_body(string(fact, "text"))
    }

    pub(super) fn matches_body(&self, body: &str) -> bool {
        let Some((label, _)) = assignment(body) else {
            return false;
        };
        match &self.target {
            Target::Named { label: named, .. } => memory_label(&norm(label)) == named,
            Target::Family(fields) => family_identity(label, fields).is_some(),
        }
    }

    pub(super) fn matches_reply(&self, fact: &Value, reply: &str) -> bool {
        let Target::Family(fields) = &self.target else {
            return false;
        };
        let Some((label, _)) = assignment(string(fact, "text")) else {
            return false;
        };
        let Some(identity) = family_identity(label, fields) else {
            return false;
        };
        let reply = norm(reply.trim().trim_end_matches(['.', '!']));
        let reply = ["for ", "about ", "у ", "для ", "про "]
            .iter()
            .find_map(|prefix| reply.strip_prefix(prefix))
            .unwrap_or(&reply);
        if matches!(
            reply,
            "no" | "not" | "cancel" | "stop" | "нет" | "не" | "отмена" | "отмени" | "стоп"
        ) {
            return false;
        }
        let reply = memory_label(reply);
        let selector = reply
            .split_whitespace()
            .filter(|word| {
                !fields
                    .iter()
                    .any(|field| super::terms(word) == [field.as_str()])
            })
            .collect::<Vec<_>>()
            .join(" ");
        // A whole name is required. A value or workspace name supplies no alias.
        reply == identity || selector == identity
    }

    pub(super) fn apply(&self, fact: &Value, args: &Value) -> Option<String> {
        let body = string(fact, "text");
        let (label, old) = assignment(body)?;
        let supplied = string(args, "quote");
        if !self.bounded
            || !self.matches(fact)
            || whole(label, old)
            || !args["sourceCitation"].is_null()
            || ["attributes", "previous"].iter().any(|field| {
                !args[*field].is_null()
                    && !args[*field]
                        .as_object()
                        .is_some_and(|fields| fields.is_empty())
            })
            || !args["quote"].is_null() && (supplied.is_empty() || !whole(supplied, self.next))
        {
            return None;
        }
        if let Target::Named {
            previous: Some(previous),
            ..
        } = &self.target
        {
            if *previous != old && !(self.russian && binding::previous_genitive(old, previous)) {
                return None;
            }
        } else if old.contains(char::is_whitespace)
            && split_assignment(body)?
                .1
                .trim()
                .trim_end_matches(['.', '!'])
                == old
        {
            // A name resolves identity, never the end of a stored value.
            // Preserve any trailing conditions unless the full old span was
            // specified by USER or delimited in the original assignment.
            return None;
        }
        if fact["attributes"].as_object().is_none_or(|fields| {
            fields.iter().any(|(field, attr)| {
                attr.as_str().is_none_or(|value| {
                    whole(value, old)
                        || whole(old, value)
                        || field == "deadline"
                            && super::date_forms(value).iter().any(|v| whole(v, old))
                })
            })
        }) || has(label, &[" и ", " and ", ";", ". "])
        {
            return None;
        }
        // assignment() returned a literal slice of this body.
        let start = old.as_ptr() as usize - body.as_ptr() as usize;
        let mut updated = body.to_owned();
        updated.replace_range(start..start + old.len(), self.next);
        (updated.chars().count() <= 2000).then_some(updated)
    }
}
