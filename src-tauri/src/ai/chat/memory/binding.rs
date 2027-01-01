use super::norm;

pub(super) fn words(text: &str) -> impl Iterator<Item = &str> {
    text.split(|c: char| !c.is_alphanumeric() && !matches!(c, '-' | '_'))
        .filter(|word| !word.is_empty())
}

// Use a small inflection check only after identifying the complete field or
// name. A shared prefix is never proof of identity.
const CASE_FORMS: &[(&str, &[&str])] = &[
    ("ый", &["ого", "ому", "ым", "ом"]),
    ("ий", &["его", "ему", "им", "ем"]),
    ("ие", &["ия", "ии", "ию", "ием"]),
    ("а", &["ы", "и", "е", "у", "ой"]),
    ("я", &["и", "е", "ю", "ей"]),
    ("ь", &["я", "и", "е", "ю", "ем"]),
    ("й", &["я", "е", "ю", "ем"]),
    ("о", &["а", "е", "у", "ом"]),
];
const CONSONANTS: &str = "бвгджзклмнпрстфхцчшщ";
const CONSONANT_ENDINGS: &[&str] = &["а", "я", "е", "у", "ом"];

pub(super) fn matches_word(label: &str, user: &str) -> bool {
    let label = norm(label);
    let user = norm(user);
    label == user
        || CASE_FORMS.iter().any(|(suffix, alternatives)| {
            label
                .strip_suffix(suffix)
                .filter(|root| !root.is_empty())
                .and_then(|root| user.strip_prefix(root))
                .is_some_and(|ending| alternatives.contains(&ending))
        })
        || label.ends_with(|c| CONSONANTS.contains(c))
            && user
                .strip_prefix(&label)
                .is_some_and(|ending| CONSONANT_ENDINGS.contains(&ending))
}

pub(super) fn previous_genitive(label: &str, user: &str) -> bool {
    if ![label, user].iter().all(|value| {
        value
            .chars()
            .all(|c| c.is_alphabetic() || c.is_whitespace())
    }) {
        return false;
    }
    let mut supplied = user.split_whitespace();
    label.split_whitespace().all(|stored| {
        supplied.next().is_some_and(|said| {
            said == stored
                || stored.ends_with(|c| CONSONANTS.contains(c))
                    && said.strip_suffix('а') == Some(stored)
                || stored
                    .strip_suffix("ый")
                    .zip(said.strip_suffix("ого"))
                    .is_some_and(|(a, b)| a == b)
        })
    }) && supplied.next().is_none()
}

/// A broad lexical prefix may fetch extra rows but must not exclude a
/// row accepted by matches_word. The held label is checked after lookup.
pub(super) fn prefixes(user: &str) -> Vec<String> {
    let token = words(user)
        .max_by_key(|token| token.chars().count())
        .unwrap_or(user);
    let possible_stem = CASE_FORMS
        .iter()
        .flat_map(|(_, endings)| endings.iter())
        .chain(CONSONANT_ENDINGS)
        .filter_map(|ending| token.strip_suffix(ending))
        .filter(|stem| !stem.is_empty())
        .min_by_key(|stem| stem.len())
        .unwrap_or(token);
    let token = possible_stem
        .match_indices('е')
        .nth(1)
        .map_or(possible_stem, |(i, _)| &possible_stem[..i]);
    let alternate = token.replacen('е', "ё", 1);
    let mut prefixes = vec![token.to_owned()];
    if alternate != token {
        prefixes.push(alternate);
    }
    prefixes
}

// These are the established typed fields and their common USER labels.
pub(super) fn typed_field(label: &str) -> Option<&'static str> {
    let mut fields = words(label).filter_map(|word| match word {
        "actor"
        | "owner"
        | "assignee"
        | "исполнитель"
        | "исполнителя"
        | "ответственный"
        | "ответственного" => Some("actor"),
        "deadline" | "due" | "срок" | "дедлайн" => Some("deadline"),
        "status" | "статус" => Some("status"),
        "subject" | "предмет" => Some("subject"),
        _ => None,
    });
    let field = fields.next()?;
    fields.all(|other| other == field).then_some(field)
}
