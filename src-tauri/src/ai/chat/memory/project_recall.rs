use super::{norm, replacement};

const GENITIVE_ENDINGS: [char; 4] = ['а', 'я', 'ы', 'и'];

pub(super) struct Query {
    name: String,
    russian: bool,
}

impl Query {
    /// Constrain a standalone lookup for a specific project's code. Other
    /// recall and mixed requests still use the ordinary search path.
    pub(super) fn parse(text: &str) -> Option<Self> {
        let text = norm(text);
        let text = text.trim_end_matches(['?', '!', '.']).trim_end();
        let russian_start = [
            "что ты помнишь о коде ",
            "что ты помнишь про код ",
            "напомни код ",
        ];
        let (russian, name) =
            if let Some(name) = russian_start.iter().find_map(|p| text.strip_prefix(p)) {
                (true, name.strip_prefix("проекта ").unwrap_or(name))
            } else if let Some(name) = text
                .strip_prefix("какой код ")
                .and_then(|q| q.strip_suffix(" ты помнишь"))
            {
                (true, name.strip_prefix("проекта ").unwrap_or(name))
            } else {
                let name = [
                    "what do you remember about ",
                    "what do you recall about ",
                    "remind me of ",
                ]
                .iter()
                .find_map(|p| text.strip_prefix(p))?;
                let name = name.strip_prefix("the ").unwrap_or(name);
                let name = name.strip_suffix(" code")?;
                (false, name.strip_suffix(" project").unwrap_or(name))
            };
        let literal_name = name.starts_with(['«', '“', '"']);
        let name = name
            .strip_prefix('«')
            .and_then(|value| value.strip_suffix('»'))
            .or_else(|| {
                name.strip_prefix('“')
                    .and_then(|value| value.strip_suffix('”'))
            })
            .or_else(|| {
                name.strip_prefix('"')
                    .and_then(|value| value.strip_suffix('"'))
            })
            .unwrap_or(name);
        if name.is_empty()
            || name.chars().count() > 80
            || !name.starts_with(char::is_alphanumeric)
            || !name.ends_with(char::is_alphanumeric)
            || !name
                .chars()
                .all(|c| c.is_alphanumeric() || matches!(c, '-' | '_'))
            || matches!(name, "project" | "проекта" | "проект" | "name")
        {
            return None;
        }
        Some(Self {
            name: name.into(),
            russian: russian && !literal_name,
        })
    }

    pub(super) fn prefixes(&self) -> Vec<String> {
        let stem = if self.russian {
            genitive_stem(&self.name).unwrap_or(&self.name)
        } else {
            &self.name
        };
        // The FTS tokenizer sees hyphens and underscores as separators.
        // A shared name token is enough for candidate discovery; the
        // stricter identity check still uses the entire declared name.
        let Some(token) = stem
            .split(|c: char| !c.is_alphanumeric())
            .filter(|s| !s.is_empty())
            .max_by_key(|s| s.chars().count())
        else {
            return vec![];
        };
        // norm() equates е and ё; the index contains the original spelling.
        // Stop before a second variable letter so both prefixes cover all
        // spellings without a combinatorial expansion.
        let token = token
            .match_indices('е')
            .nth(1)
            .map_or(token, |(i, _)| &token[..i]);
        let alternate = token.replacen('е', "ё", 1);
        let mut prefixes = vec![token.to_owned()];
        if alternate != token {
            prefixes.push(alternate);
        }
        prefixes
    }

    pub(super) fn matches(&self, body: &str) -> bool {
        replacement::project_code_name(body).is_some_and(|name| {
            self.name == name || self.russian && russian_genitive(&name, &self.name)
        })
    }
}

fn genitive_stem(name: &str) -> Option<&str> {
    name.strip_suffix(GENITIVE_ENDINGS)
        .filter(|stem| stem.ends_with(char::is_alphanumeric))
}

fn russian_genitive(name: &str, user: &str) -> bool {
    let Some(last) = name.chars().last() else {
        return false;
    };
    let Some(stem) = genitive_stem(user) else {
        return false;
    };
    let ending = &user[stem.len()..];
    if "бвгджзклмнпрстфхцчшщ".contains(last) {
        return stem == name && matches!(ending, "а" | "я");
    }
    stem == &name[..name.len() - last.len_utf8()]
        && matches!(
            (last, ending),
            ('а', "ы" | "и") | ('я' | 'ь', "и" | "я") | ('й', "я")
        )
}
