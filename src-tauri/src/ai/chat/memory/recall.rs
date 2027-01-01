use super::{
    binding, command, confirmation_marker, mixed, norm, project_qualifier, recall_verb,
    replacement, risky, string, terms, unquoted,
};
use serde_json::Value;
use std::ops::Range;

pub(super) struct Query {
    anchor: String,
    phrase: Phrase,
}

#[derive(Clone, Copy)]
enum CompoundOrder {
    NameFirst,
    FieldFirst,
}

enum Link {
    Plain,
    Explicit { split: usize, order: CompoundOrder },
    Ambiguous,
}

struct Phrase {
    words: Vec<String>,
    capitals: Vec<bool>,
    literals: Vec<Range<usize>>,
    link: Link,
}

type Roles<'a> = (&'a [String], &'a [String]);

// Keep quote boundaries until role parsing has finished. The ordinary
// word tokenizer deliberately discards punctuation and cannot do this.
fn quote_parts(text: &str) -> Option<Vec<(bool, &str)>> {
    let mut parts = Vec::new();
    let mut chars = text.char_indices().peekable();
    let mut previous = None;
    let mut closing = None;
    let mut start = 0;
    let is_word = |c: char| c.is_alphanumeric() || matches!(c, '-' | '_');
    while let Some((index, c)) = chars.next() {
        let next = chars.peek().map(|(_, next)| *next);
        let apostrophe =
            matches!(c, '\'' | '’') && previous.is_some_and(is_word) && next.is_some_and(is_word);
        let opener = match c {
            '«' => Some('»'),
            '“' => Some('”'),
            '‘' => Some('’'),
            '"' | '\'' | '`' => Some(c),
            _ => None,
        };
        if !apostrophe && (opener.is_some() || matches!(c, '»' | '”' | '’')) {
            if previous == Some('\\') {
                return None;
            }
            if let Some(expected) = closing {
                if c != expected || next.is_some_and(is_word) {
                    return None;
                }
                parts.push((true, &text[start..index]));
                closing = None;
            } else {
                if previous.is_some_and(is_word) {
                    return None;
                }
                closing = Some(opener?);
                parts.push((false, &text[start..index]));
            }
            start = index + c.len_utf8();
        }
        previous = Some(c);
    }
    if closing.is_some() {
        return None;
    }
    parts.push((false, &text[start..]));
    Some(parts)
}

impl Phrase {
    fn new(text: &str) -> Self {
        let Some(parts) = quote_parts(text) else {
            return Self {
                words: vec![],
                capitals: vec![],
                literals: vec![],
                link: Link::Ambiguous,
            };
        };
        let mut words = Vec::new();
        let mut capitals = Vec::new();
        let mut literals = Vec::new();
        let mut link = Link::Plain;
        let mut determiner = false;
        for (literal, part) in parts {
            let start = words.len();
            for raw in binding::words(part) {
                let word = norm(raw);
                let order = match (literal, word.as_str()) {
                    (false, "of") => Some(CompoundOrder::NameFirst),
                    (false, "у" | "для") => Some(CompoundOrder::FieldFirst),
                    _ => None,
                };
                if let Some(order) = order {
                    // A leading preposition performs no role inversion.
                    if !words.is_empty() {
                        link = if matches!(link, Link::Plain) {
                            Link::Explicit {
                                split: words.len(),
                                order,
                            }
                        } else {
                            Link::Ambiguous
                        };
                        determiner = false;
                    }
                    continue;
                }
                let linked_start =
                    matches!(link, Link::Explicit { split, .. } if words.len() == split);
                if !literal && (words.is_empty() || linked_start) && !determiner {
                    if matches!(word.as_str(), "the" | "a" | "an") {
                        determiner = true;
                        continue;
                    }
                    if words.is_empty()
                        && (framing(&word)
                            || matches!(word.as_str(), "о" | "в" | "к" | "с")
                            || word.chars().count() > 2 && terms(&word).is_empty())
                    {
                        continue;
                    }
                }
                capitals.push(raw.starts_with(char::is_uppercase));
                words.push(word);
            }
            if literal {
                if start == words.len() {
                    link = Link::Ambiguous;
                }
                literals.push(start..words.len());
            }
        }
        if matches!(link, Link::Explicit { split, .. } if split == words.len()) {
            link = Link::Ambiguous;
        }
        Self {
            words,
            capitals,
            literals,
            link,
        }
    }

    // A quoted name must occur as a unit. Each term needs its own
    // occurrence, including repetitions, even in otherwise unordered prose.
    fn matches_prose(&self, text: &str) -> bool {
        let words = binding::words(text).collect::<Vec<_>>();
        let mut used = vec![false; words.len()];
        let singles = (0..self.words.len())
            .filter(|i| !self.literals.iter().any(|span| span.contains(i)))
            .map(|i| i..i + 1);
        for span in self.literals.iter().cloned().chain(singles) {
            let terms = &self.words[span];
            let Some(start) = words
                .windows(terms.len())
                .enumerate()
                .find_map(|(i, part)| {
                    (!used[i..i + part.len()].contains(&true)
                        && part
                            .iter()
                            .zip(terms)
                            .all(|(stored, asked)| binding::matches_word(stored, asked)))
                    .then_some(i)
                })
            else {
                return false;
            };
            used[start..start + terms.len()].fill(true);
        }
        true
    }

    fn explicit(&self) -> Option<(Roles<'_>, CompoundOrder)> {
        let Link::Explicit { split, order } = self.link else {
            return None;
        };
        let (field, name) = self.words.split_at(split);
        Some(((field, name), order))
    }

    fn compound(
        &self,
        expected: Roles<'_>,
        order: CompoundOrder,
        require_boundary: bool,
    ) -> Option<Roles<'_>> {
        let (field, name) = expected;
        if self.words.len() != field.len() + name.len() {
            return None;
        }
        let split = match order {
            CompoundOrder::NameFirst => name.len(),
            CompoundOrder::FieldFirst => field.len(),
        };
        if self
            .literals
            .iter()
            .any(|span| span.start < split && split < span.end)
        {
            return None;
        }
        if require_boundary {
            // An unmarked stored compound needs independent evidence of
            // its name boundary. The spelling in the question is immaterial.
            let quoted_boundary = match order {
                CompoundOrder::NameFirst => self
                    .literals
                    .iter()
                    .find(|span| span.start == 0)
                    .map(|span| span.end),
                CompoundOrder::FieldFirst => self
                    .literals
                    .iter()
                    .find(|span| span.end == self.words.len())
                    .map(|span| span.start),
            };
            let boundary = quoted_boundary.unwrap_or_else(|| match order {
                CompoundOrder::NameFirst => {
                    self.capitals.iter().take_while(|&&upper| upper).count()
                }
                CompoundOrder::FieldFirst => self
                    .capitals
                    .iter()
                    .enumerate()
                    .skip(1)
                    .find_map(|(i, &upper)| upper.then_some(i))
                    .unwrap_or(0),
            });
            if boundary != split {
                return None;
            }
        }
        let (first, last) = self.words.split_at(split);
        Some(match order {
            CompoundOrder::NameFirst => (last, first),
            CompoundOrder::FieldFirst => (first, last),
        })
    }
}

fn same_role(stored: &[String], asked: &[String]) -> bool {
    stored.len() == asked.len()
        && stored
            .iter()
            .zip(asked)
            .all(|(stored, asked)| binding::matches_word(stored, asked))
}

fn same_roles(stored: Roles<'_>, asked: Roles<'_>) -> bool {
    same_role(stored.0, asked.0) && same_role(stored.1, asked.1)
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

fn recall_outside_quotes(text: &str) -> bool {
    let has_verb = |part: &str| {
        binding::words(part)
            .map(norm)
            .any(|word| recall_verb(&word))
    };
    quote_parts(text).map_or_else(
        || has_verb(&unquoted(text)),
        |parts| {
            parts
                .into_iter()
                .any(|(literal, part)| !literal && has_verb(part))
        },
    )
}

fn question_body(question: &str) -> &str {
    let Some((head, tail)) = question.rsplit_once(char::is_whitespace) else {
        return question;
    };
    if !recall_verb(&norm(tail)) || recall_outside_quotes(head) {
        return question;
    }
    // A final recall verb can frame a question (e.g. «… ты помнишь?»).
    // With an earlier recall verb, a final word belongs to the field/name.
    let head = head.trim_end();
    if let Some((head, pronoun)) = head.rsplit_once(char::is_whitespace) {
        if matches!(norm(pronoun).as_str(), "ты" | "вы" | "you") {
            return head.trim_end();
        }
    }
    head
}

fn confirmation_label(label: &str) -> &str {
    let label = label.trim();
    // Canonical source spans retain their literal speaker framing.
    let Some((first, rest)) = label.split_once(char::is_whitespace) else {
        return label;
    };
    let speaker = matches!(norm(first).as_str(), "we" | "мы");
    let phrase = if speaker { rest.trim_start() } else { label };
    if let Some((word, rest)) = phrase.split_once(char::is_whitespace) {
        let marker = norm(word.trim_end_matches([',', ':']));
        if (speaker || word.ends_with(':') || marker == "согласовали")
            && confirmation_marker(&marker)
        {
            let rest = rest.trim_start();
            if let Some((word, tail)) = rest.split_once(char::is_whitespace) {
                if matches!(norm(word).as_str(), "that" | "что") {
                    return tail.trim_start();
                }
            }
            return rest;
        }
    }
    label
}

impl Query {
    pub(super) fn parse(text: &str) -> Option<Self> {
        let question = text.trim().trim_end_matches(['?', '.', '!']).trim_end();
        if question.chars().take(501).count() > 500
            || question.contains(['\n', '\r', '?', '!', ';'])
            || risky(text)
            || !command(text).is_empty()
            || mixed(question)
            || !recall_outside_quotes(question)
        {
            return None;
        }
        let phrase = Phrase::new(question_body(question));
        if matches!(phrase.link, Link::Ambiguous) {
            // Decline malformed roles/quotes as scoped requests instead
            // of falling back to an ordinary (potentially wider) lookup.
            return Some(Self {
                anchor: String::new(),
                phrase,
            });
        }
        let linked = !matches!(phrase.link, Link::Plain);
        let (anchor, named) = phrase
            .explicit()
            .and_then(|((_, name), _)| {
                name.iter()
                    .max_by_key(|word| word.chars().count())
                    .map(|word| (word, true))
            })
            .or_else(|| {
                phrase
                    .words
                    .iter()
                    .zip(&phrase.capitals)
                    .max_by_key(|(word, capital)| (**capital, word.chars().count()))
                    .map(|(word, capital)| (word, *capital))
            })?;
        ((phrase.words.len() >= 2 || named || linked) && phrase.words.len() < 24).then_some(Self {
            anchor: anchor.clone(),
            phrase,
        })
    }

    pub(super) fn prefixes(&self) -> Vec<String> {
        if self.anchor.is_empty() {
            vec![]
        } else {
            binding::prefixes(&self.anchor)
        }
    }

    pub(super) fn matches(&self, fact: &Value) -> bool {
        if matches!(self.phrase.link, Link::Ambiguous) {
            return false;
        }
        let text = string(fact, "text");
        let Some((label, _)) = replacement::split_assignment(text) else {
            return self.phrase.matches_prose(text);
        };
        self.matches_label(label, true)
    }

    pub(super) fn competes(&self, fact: &Value) -> bool {
        replacement::split_assignment(string(fact, "text"))
            .is_some_and(|(label, _)| self.matches_label(label, false))
    }

    fn matches_label(&self, label: &str, require_boundary: bool) -> bool {
        if matches!(self.phrase.link, Link::Ambiguous) {
            return false;
        }
        let label = confirmation_label(label);
        let stored = Phrase::new(label);
        if matches!(stored.link, Link::Ambiguous) {
            return false;
        }
        match (stored.explicit(), self.phrase.explicit()) {
            (Some((held, _)), Some((asked, _))) => return same_roles(held, asked),
            (Some((held, order)), None) => {
                return self
                    .phrase
                    .compound(held, order, false)
                    .is_some_and(|asked| same_roles(held, asked));
            }
            (None, Some((asked, order))) => {
                return stored
                    .compound(asked, order, require_boundary)
                    .is_some_and(|held| same_roles(held, asked));
            }
            (None, None) => {}
        }
        let [first, middle @ .., last] = stored.words.as_slice() else {
            return stored.words == self.phrase.words;
        };
        let [head, supplied @ .., tail] = self.phrase.words.as_slice() else {
            return false;
        };
        if !binding::matches_word(first, head)
            || !binding::matches_word(last, tail)
            || middle.len() > supplied.len() + 1
        {
            return false;
        }
        // Existing unmarked project labels permit their classifier to be
        // omitted. This compatibility rule never changes the role split.
        let mut wanted = supplied.iter();
        let mut next = wanted.next();
        for (index, word) in middle.iter().enumerate() {
            if next.is_some_and(|query| binding::matches_word(word, query)) {
                next = wanted.next();
            } else if !project_qualifier(word)
                || stored
                    .literals
                    .iter()
                    .any(|span| span.contains(&(index + 1)))
            {
                return false;
            }
        }
        next.is_none()
    }
}
