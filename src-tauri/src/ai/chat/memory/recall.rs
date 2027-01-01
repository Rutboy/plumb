use super::{
    binding, command, confirmation_marker, mixed, norm, project_qualifier, recall_verb,
    replacement, risky, string, terms, unquoted,
};
use serde_json::Value;

pub(super) struct Query {
    keys: Vec<String>,
    anchor: String,
}

fn framing(word: &str) -> bool {
    // Grammatical framing and recall verbs are not field evidence.
    recall_verb(word)
        || matches!(
            word,
            "can"
                | "could"
                | "would"
                | "please"
                | "which"
                | "about"
                | "какой"
                | "какая"
                | "какие"
                | "какое"
                | "какую"
                | "do"
                | "we"
                | "ты"
                | "мы"
                | "in"
                | "of"
                | "the"
        )
}

fn key(word: &str) -> Option<String> {
    let value = norm(word);
    (!framing(&value)
        && (!terms(&value).is_empty()
            || word.starts_with(char::is_uppercase) && word.chars().count() <= 2))
        .then_some(value)
}

fn confirmation_label(label: &str) -> String {
    let label = norm(label);
    // Canonical source spans retain their literal speaker framing.
    let subject = label
        .strip_prefix("we ")
        .or_else(|| label.strip_prefix("мы "));
    let rest = subject.unwrap_or(&label);
    if let Some((word, rest)) = rest.split_once(' ') {
        if (subject.is_some() || word.ends_with(':') || word == "согласовали")
            && confirmation_marker(word.trim_end_matches([',', ':']))
        {
            return rest
                .strip_prefix("that ")
                .or_else(|| rest.strip_prefix("что "))
                .unwrap_or(rest)
                .into();
        }
    }
    label
}

impl Query {
    pub(super) fn parse(text: &str) -> Option<Self> {
        let question = text.trim().trim_end_matches(['?', '.', '!']);
        if question.chars().take(501).count() > 500
            || question.contains(['\n', '\r', '?', '!', ';', '`'])
            || risky(text)
            || !command(text).is_empty()
            || mixed(question)
            || !binding::words(&unquoted(question))
                .map(norm)
                .any(|word| recall_verb(&word))
        {
            return None;
        }
        let mut keys = Vec::new();
        let mut anchor: Option<(bool, usize, String)> = None;
        for word in binding::words(question) {
            let Some(value) = key(word) else {
                continue;
            };
            let rank = (word.starts_with(char::is_uppercase), value.chars().count());
            if anchor
                .as_ref()
                .is_none_or(|(named, size, _)| rank > (*named, *size))
            {
                anchor = Some((rank.0, rank.1, value.clone()));
            }
            keys.push(value);
        }
        let (named, _, anchor) = anchor?;
        ((keys.len() >= 2 || named) && keys.len() < 24).then_some(Self { keys, anchor })
    }

    pub(super) fn prefixes(&self) -> Vec<String> {
        binding::prefixes(&self.anchor)
    }

    pub(super) fn matches(&self, fact: &Value) -> bool {
        let text = string(fact, "text");
        let Some((label, _)) = replacement::split_assignment(text) else {
            // Prose facts use the ordinary search evidence, except we bind
            // all query words and never substitute a recent neighbor.
            return self
                .keys
                .iter()
                .all(|query| binding::words(text).any(|word| binding::matches_word(word, query)));
        };
        let label = confirmation_label(label);
        let label = binding::words(&label)
            .filter_map(|word| {
                key(word).or_else(|| {
                    let named = norm(word);
                    self.keys.contains(&named).then_some(named)
                })
            })
            .collect::<Vec<_>>();
        let [first, middle @ .., last] = label.as_slice() else {
            return label == self.keys;
        };
        let [head, supplied @ .., tail] = self.keys.as_slice() else {
            return false;
        };
        if !binding::matches_word(first, head)
            || !binding::matches_word(last, tail)
            || middle.len() > supplied.len() + 1
        {
            return false;
        }
        // A label can contain a grammatical classifier between the name
        // and field. Preserve order and both edges, and leave uniqueness
        // to the scoped candidate check.
        let mut wanted = supplied.iter();
        let mut next = wanted.next();
        for word in middle {
            if next.is_some_and(|query| binding::matches_word(word, query)) {
                next = wanted.next();
            } else if !project_qualifier(word) {
                return false;
            }
        }
        next.is_none()
    }
}
