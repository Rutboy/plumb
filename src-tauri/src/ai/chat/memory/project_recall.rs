use super::{norm, replacement};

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

    pub(super) fn term(&self) -> &str {
        &self.name
    }

    pub(super) fn matches(&self, body: &str) -> bool {
        replacement::project_code_name(body).is_some_and(|name| {
            self.name == name || self.russian && russian_genitive(&name, &self.name)
        })
    }
}

fn russian_genitive(name: &str, user: &str) -> bool {
    let Some(last) = name.chars().last() else {
        return false;
    };
    if "бвгджзклмнпрстфхцчшщ".contains(last) {
        return user.strip_suffix('а') == Some(name) || user.strip_suffix('я') == Some(name);
    }
    let endings: &[char] = match last {
        'а' => &['ы', 'и'],
        'я' | 'ь' => &['и', 'я'],
        'й' => &['я'],
        _ => return false,
    };
    let root = &name[..name.len() - last.len_utf8()];
    !root.is_empty() && user.strip_suffix(endings).is_some_and(|stem| stem == root)
}
