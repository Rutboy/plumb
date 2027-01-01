use super::{has, norm, risky, string, whole};
use serde_json::Value;

enum Target {
    Named {
        label: String,
        previous: Option<String>,
    },
    ProjectCodeChoice,
}

pub(super) struct Replacement<'a> {
    target: Target,
    next: &'a str,
    russian: bool,
}

fn label(words: &[&str]) -> String {
    words.strip_prefix(&["the"]).unwrap_or(words).join(" ")
}

fn value_token(text: &str) -> bool {
    text.chars().count() <= 80
        && text.starts_with(char::is_alphanumeric)
        && text.ends_with(char::is_alphanumeric)
        && text
            .chars()
            .all(|c| c.is_alphanumeric() || matches!(c, '-' | '_'))
}

// A literal correction is a USER command with an explicit field and next
// value. Recognize a single assignment and one replacement token. If the
// wording leaves the target or the span uncertain, use the normal clarification
// path. Model output never supplies these parameters.
pub(super) fn parse(request: &str) -> Option<Replacement<'_>> {
    if request.chars().take(501).count() > 500
        || risky(request)
        || request.contains(['?', '？', '\0', '\n', '\r', '`'])
    {
        return None;
    }
    let mut clause = request.trim().trim_end_matches(['.', '!']);
    let separators = [". ", "; ", ", и ", ", and ", " и ", " and "];
    if let Some((head, _)) = separators.iter().find_map(|sep| {
        let (head, tail) = clause.split_once(sep)?;
        super::mixed(tail).then_some((head, tail))
    }) {
        clause = head;
    }
    let normalized = norm(clause);
    let words = normalized.split_whitespace().collect::<Vec<_>>();
    if words.len() > 24 {
        return None;
    }
    let words = match words.as_slice() {
        ["пожалуйста" | "пожалуйста," | "please" | "please,", rest @ ..] => {
            rest
        }
        all => all,
    };
    let (russian, tail) = match words {
        ["обнови" | "измени" | "замени", tail @ ..] => (true, tail),
        ["update" | "change" | "replace", tail @ ..] => (false, tail),
        _ => return None,
    };
    let (memory, from, to) = if russian {
        (&["в", "памяти"][..], "с", "на")
    } else {
        (&["in", "memory"][..], "from", "to")
    };
    let [base @ .., delimiter, _] = tail else {
        return None;
    };
    let next = clause.split_whitespace().next_back()?;
    if *delimiter != to || !value_token(next) {
        return None;
    }
    let names_memory = base.starts_with(memory);
    let base = base.strip_prefix(memory).unwrap_or(base);
    let (selector, previous) = match base {
        [selector @ .., before, previous] if *before == from && value_token(previous) => {
            (selector, Some(previous.to_string()))
        }
        selector => (selector, None),
    };
    let names_memory = names_memory || selector.ends_with(memory);
    let selector = selector.strip_suffix(memory).unwrap_or(selector);
    if selector.len() < 2
        || selector.iter().any(|w| {
            matches!(
                *w,
                "не" | "not" | "never" | "or" | "или" | "and" | "и" | "except" | "кроме"
            ) || !value_token(w)
        })
    {
        return None;
    }
    let target = match (russian, selector) {
        (
            true,
            ["один", "из", "кодов", "проектов"]
            | ["один", "из", "двух" | "трех" | "нескольких", "кодов", "проектов"],
        )
        | (
            false,
            ["one", "of", "the", "project", "codes"]
            | ["one", "of", "the", "two" | "three", "project", "codes"],
        ) if previous.is_none() => Target::ProjectCodeChoice,
        _ if names_memory
            && !selector.iter().any(|w| {
                matches!(
                    *w,
                    "actor"
                        | "owner"
                        | "assignee"
                        | "deadline"
                        | "due"
                        | "status"
                        | "subject"
                        | "срок"
                        | "дедлайн"
                        | "статус"
                        | "исполнитель"
                        | "исполнителя"
                        | "ответственный"
                        | "ответственного"
                        | "предмет"
                )
            }) =>
        {
            Target::Named {
                label: label(selector),
                previous,
            }
        }
        _ => return None,
    };
    Some(Replacement {
        target,
        next,
        russian,
    })
}

fn assignment(text: &str) -> Option<(&str, &str)> {
    if text.contains(['\n', '\r', '\0', '?', '？', '`']) {
        return None;
    }
    for separator in [" — ", " – ", " is ", " = "] {
        if let Some((subject, tail)) = text.split_once(separator) {
            let value = tail.trim_end_matches(['.', '!']);
            if value_token(value) {
                return Some((subject, value));
            }
        }
    }
    None
}

impl Replacement<'_> {
    pub(super) fn requires_choice(&self) -> bool {
        matches!(&self.target, Target::ProjectCodeChoice)
    }

    pub(super) fn matches(&self, fact: &Value) -> bool {
        if !fact["preference"].is_null() {
            return false;
        }
        self.matches_body(string(fact, "text"))
    }

    pub(super) fn matches_body(&self, body: &str) -> bool {
        let Some((subject, _)) = assignment(body) else {
            return false;
        };
        let subject = norm(subject);
        match &self.target {
            Target::Named { label, .. } => {
                subject.strip_prefix("the ").unwrap_or(&subject) == label
            }
            Target::ProjectCodeChoice => {
                if self.russian {
                    subject
                        .strip_prefix("код проекта ")
                        .is_some_and(value_token)
                } else {
                    subject
                        .strip_suffix(" project code")
                        .is_some_and(|name| value_token(name.strip_prefix("the ").unwrap_or(name)))
                }
            }
        }
    }

    pub(super) fn apply(&self, fact: &Value, args: &Value) -> Option<String> {
        let body = string(fact, "text");
        let (subject, old) = assignment(body)?;
        let supplied = string(args, "quote");
        if !self.matches(fact)
            || whole(subject, old)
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
        let old_normal = norm(old);
        if let Target::Named {
            previous: Some(previous),
            ..
        } = &self.target
        {
            // Russian codes may be declined after «с». Avoid fuzzy matching
            // the label, and accept a genitive form only for a project code.
            if previous != &old_normal
                && !(self.russian
                    && norm(subject).starts_with("код проекта ")
                    && old_normal.ends_with(|c| "бвгджзклмнпрстфхцчшщ".contains(c))
                    && previous.strip_suffix('а') == Some(old_normal.as_str()))
            {
                return None;
            }
        }
        // A stored field that covers the literal value must use the typed
        // patch path so the text and structured attributes agree.
        if fact["attributes"].as_object().is_none_or(|fields| {
            fields.iter().any(|(field, attr)| {
                attr.as_str().is_none_or(|value| {
                    whole(value, old)
                        || whole(old, value)
                        || field == "deadline"
                            && super::date_forms(value).iter().any(|v| whole(v, old))
                })
            })
        }) || has(subject, &[" и ", " and ", ";", ". "])
        {
            return None;
        }
        let end = body.trim_end_matches(['.', '!']).len();
        let mut updated = body.to_owned();
        updated.replace_range(end - old.len()..end, self.next);
        (updated.chars().count() <= 2000).then_some(updated)
    }
}
