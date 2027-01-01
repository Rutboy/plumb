use super::{
    binding, command, confirmation_marker, mixed, norm, project_qualifier, recall_verb,
    replacement, risky, string, terms, unquoted,
};
use serde_json::Value;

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
    link: Link,
}

type Roles<'a> = (&'a [String], &'a [String]);

impl Phrase {
    fn new(text: &str) -> Self {
        let mut words = Vec::new();
        let mut capitals = Vec::new();
        let mut link = Link::Plain;
        let mut determiner = false;
        for raw in binding::words(text) {
            let word = norm(raw);
            let order = match word.as_str() {
                "of" => Some(CompoundOrder::NameFirst),
                "у" | "для" => Some(CompoundOrder::FieldFirst),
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
            let linked_start = matches!(link, Link::Explicit { split, .. } if words.len() == split);
            if (words.is_empty() || linked_start) && !determiner {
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
        if matches!(link, Link::Explicit { split, .. } if split == words.len()) {
            link = Link::Ambiguous;
        }
        Self {
            words,
            capitals,
            link,
        }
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
        if require_boundary {
            // An unmarked stored compound needs independent evidence of
            // its name boundary. The spelling in the question is immaterial.
            let boundary = match order {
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
            };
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

fn question_body(question: &str) -> &str {
    let Some((head, tail)) = question.rsplit_once(char::is_whitespace) else {
        return question;
    };
    if !recall_verb(&norm(tail))
        || binding::words(&unquoted(head))
            .map(norm)
            .any(|word| recall_verb(&word))
    {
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
        let phrase = Phrase::new(question_body(question));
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
        binding::prefixes(&self.anchor)
    }

    pub(super) fn matches(&self, fact: &Value) -> bool {
        if matches!(self.phrase.link, Link::Ambiguous) {
            return false;
        }
        let text = string(fact, "text");
        let Some((label, _)) = replacement::split_assignment(text) else {
            // Prose facts use the ordinary search evidence, except we bind
            // all query words and never substitute a recent neighbor.
            return self
                .phrase
                .words
                .iter()
                .all(|query| binding::words(text).any(|word| binding::matches_word(word, query)));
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
