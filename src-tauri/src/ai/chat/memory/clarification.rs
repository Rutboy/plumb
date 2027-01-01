//! Selection can narrow an authorized question. It never grants a new action.
use super::*;

struct Selection {
    positive: String,
    kept: Vec<String>,
}

fn identity(s: &str) -> String {
    let clean = norm(&s.replace(',', " "));
    let mut s = clean.trim_matches([' ', ',', ':']);
    for _ in 0..6 {
        let Some(prefix) = [
            "я имею в виду ",
            "имею в виду ",
            "только ",
            "именно ",
            "где речь идет ",
            "где речь ",
            "ту ",
            "тот ",
            "та ",
            "это ",
            "этот ",
            "эту ",
            "который ",
            "которая ",
            "которую ",
            "которого ",
            "про ",
            "о ",
            "об ",
            "по ",
            "насчет ",
            "the one about ",
            "only ",
            "about ",
        ]
        .into_iter()
        .find(|p| s.starts_with(p)) else {
            break;
        };
        s = s[prefix.len()..].trim_start_matches([' ', ',', ':']);
    }
    s.split(|c: char| !c.is_alphanumeric())
        .filter(|w| {
            !matches!(
                *w,
                "" | "который" | "которая" | "которую" | "которого" | "которой" | "которые"
            )
        })
        .collect::<Vec<_>>()
        .join(" ")
}

fn selection(reply: &str) -> Option<Selection> {
    if reply.chars().count() > 500 || reply.contains(['?', '？', '\0', '\r', '\n']) {
        return None;
    }
    let normalized = norm(reply).replace(" а ", ";").replace(" но ", ";");
    let mut positive = None;
    let mut kept = vec![];
    for clause in normalized
        .split(['.', '!', ';'])
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        let mut part = clause.to_string();
        let mut keep = false;
        for directive in [
            "не удаляй",
            "не трогай",
            "не стирай",
            "не забывай",
            "оставь",
            "сохрани",
            "keep",
            "do not delete",
            "don't delete",
        ] {
            if whole(&part, directive) {
                part = part.replace(directive, " ").replace("из памяти", " ");
                keep = true;
            }
        }
        let name = identity(&part);
        if name.is_empty()
            || name.split_whitespace().any(|w| {
                matches!(
                    w,
                    "не" | "без"
                        | "кроме"
                        | "исключая"
                        | "исключением"
                        | "not"
                        | "except"
                        | "without"
                        | "нет"
                        | "no"
                        | "cancel"
                        | "отмена"
                        | "удали"
                        | "забудь"
                        | "сотри"
                        | "создай"
                        | "запомни"
                        | "очисти"
                        | "обнови"
                        | "покажи"
                        | "найди"
                        | "сколько"
                        | "как"
                        | "какой"
                        | "где"
                        | "кто"
                        | "что"
                        | "когда"
                        | "почему"
                        | "зачем"
                        | "можешь"
                        | "можно"
                        | "расскажи"
                        | "delete"
                        | "forget"
                        | "remember"
                        | "create"
                        | "what"
                        | "who"
                        | "where"
                        | "when"
                        | "why"
                        | "how"
                        | "find"
                )
            })
        {
            return None;
        }
        if keep {
            kept.push(name)
        } else if positive.replace(name).is_some() {
            return None;
        }
    }
    Some(Selection {
        positive: positive?,
        kept,
    })
}

fn ordinal(s: &str) -> Option<usize> {
    let s = s
        .strip_prefix("вариант ")
        .or_else(|| s.strip_prefix("номер "))
        .unwrap_or(s);
    let s = s
        .strip_suffix(" вариант")
        .or_else(|| s.strip_suffix(" договоренность"))
        .or_else(|| s.strip_suffix(" запись"))
        .unwrap_or(s);
    if let Ok(n) = s.parse::<usize>() {
        return n.checked_sub(1);
    }
    [
        "первый первая первую первое первого first",
        "второй вторая вторую второе второго second",
        "третий третья третью третье третьего third",
        "четвертый четвертая четвертую fourth",
        "пятый пятая пятую fifth",
        "шестой шестая шестую sixth",
        "седьмой седьмая седьмую seventh",
        "восьмой восьмая восьмую eighth",
        "девятый девятая девятую ninth",
        "десятый десятая десятую tenth",
        "одиннадцатый одиннадцатая одиннадцатую eleventh",
        "двенадцатый двенадцатая двенадцатую twelfth",
    ]
    .iter()
    .position(|forms| forms.split_whitespace().any(|w| w == s))
}

fn matches_name(f: &Value, name: &str) -> bool {
    let keys = terms(name);
    if keys.len() >= 24 {
        return false;
    }
    let text = norm(&format!("{} {}", string(f, "text"), string(f, "space")));
    let short = name
        .split_whitespace()
        .filter(|w| {
            w.chars().count() < 3
                && !matches!(*w, "в" | "с" | "о" | "из" | "по" | "на" | "и" | "за" | "об")
        })
        .collect::<Vec<_>>();
    (!keys.is_empty() || !short.is_empty())
        && short.iter().all(|w| whole(&text, w))
        && keys.iter().all(|k| {
            text.split(|c: char| !c.is_alphanumeric())
                .any(|x| x.starts_with(k))
        })
}

pub(super) struct Bound {
    pub prompt: String,
    pub target: Value,
    pub date: Option<String>,
}
pub(super) fn resolve(db: &Connection, run: &str, reply: &str) -> Result<Option<Bound>> {
    if risky(reply) || reply.len() > 2000 || reply.contains(['?', '？', '\n', '\r']) {
        return Ok(None);
    }
    let previous: Option<(String, String, String)> = db
        .query_row(
            "SELECT t.prompt,m.choices,old.answer
         FROM chat_runs now JOIN chat_turns n ON n.id=now.turn
         JOIN chat_turns t ON t.conversation=n.conversation AND t.seq=n.seq-1
         JOIN chat_runs old ON old.turn=t.id AND old.status='completed'
         JOIN memory_runs m ON m.run=old.id JOIN memory_state USING(library,generation)
         JOIN chat_context a ON a.run=old.id
         JOIN chat_context b ON b.run=now.id AND a.revision=b.revision AND a.spaces=b.spaces
         WHERE now.id=? AND m.choices IS NOT NULL AND m.writable=1",
            [run],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()?;
    let Some((prompt, raw, answer)) = previous else {
        return Ok(None);
    };
    if !answer.contains('?') && !answer.contains("Уточните, какую") {
        return Ok(None);
    }
    let refs: Vec<Value> = serde_json::from_str(&raw).map_err(|_| Error::Changed)?;
    if refs.is_empty() || refs.len() > 12 || validate(db, run, &refs).is_err() {
        return Ok(None);
    }
    let literal = replacement::parse(&prompt);
    if literal.is_some() {
        let stamp: String = db.query_row("SELECT stamp FROM memory_state", [], |r| r.get(0))?;
        if refs
            .iter()
            .any(|reference| reference["choiceStamp"] != stamp)
        {
            return Ok(None);
        }
    }
    if let Some(replacement) = literal.filter(|request| request.requires_choice()) {
        // The value and workspace name never identify a project. Require
        // exactly one live assignment with the requested name on its left.
        if ordinal(&norm(reply.trim().trim_end_matches(['.', '!']))).is_some() {
            return Ok(None);
        }
        let spaces = context::load(db, run)?.spaces;
        let mut selected = None;
        for item in &refs {
            let Some(candidate) = fact(db, string(item, "id"), &spaces)? else {
                return Ok(None);
            };
            if replacement.matches_project_reply(&candidate, reply)
                && selected.replace(candidate).is_some()
            {
                return Ok(None);
            }
        }
        return Ok(selected.map(|target| Bound {
            prompt,
            target,
            date: None,
        }));
    }
    // As in loadMemoryClarification, bind a parameter reply to the
    // preceding intent. Keep the date literal for independent patch proof.
    let mut selector = reply;
    let mut new_date = None;
    if update_request(&prompt) && command(&prompt) != "forget" {
        let reply = reply.trim_end_matches(['.', ' ']);
        for (start, _) in reply
            .char_indices()
            .filter(|(i, _)| *i == 0 || reply[..*i].ends_with(' '))
        {
            let suffix = &reply[start..];
            if date(suffix).is_some() && deadline(db, suffix, suffix, "").is_some() {
                selector = reply[..start].trim_end_matches([' ', ',', '—', '-']);
                new_date = Some(suffix.to_owned());
                break;
            }
        }
    }
    let spaces = context::load(db, run)?.spaces;
    let mut candidates = Vec::new();
    for item in &refs {
        let Some(mut f) = fact(db, string(item, "id"), &spaces)? else {
            return Ok(None);
        };
        if let Some(id) = f["spaceId"].as_str() {
            f["space"] = json!(db.query_row(
                "SELECT name FROM workspaces WHERE id=?",
                [id],
                |r| r.get::<_, String>(0)
            )?);
        }
        candidates.push(f);
    }
    if selector.is_empty() && new_date.is_some() && refs.len() == 1 && refs[0]["identified"] == true
    {
        return Ok(Some(Bound {
            prompt,
            target: candidates.pop().unwrap(),
            date: new_date,
        }));
    }
    let Some(choice) = selection(selector) else {
        return Ok(None);
    };
    // Never use FTS rank as the order displayed to the user. For an
    // ordinal we require a matching enumerated line in the actual answer.
    let mut name = choice.positive;
    if let Some(slot) = ordinal(&name) {
        if slot >= candidates.len() {
            return Ok(None);
        }
        let prefix = format!("{}", slot + 1);
        let Some(line) = answer.lines().find_map(|s| {
            s.trim()
                .strip_prefix(&prefix)
                .and_then(|s| s.strip_prefix(". ").or_else(|| s.strip_prefix(") ")))
        }) else {
            return Ok(None);
        };
        name = identity(&norm(&web::without_citations(line)));
    }
    let mut matched = candidates.into_iter().filter(|f| {
        matches_name(f, &name) && !choice.kept.iter().any(|keep| matches_name(f, keep))
    });
    let Some(found) = matched.next() else {
        return Ok(None);
    };
    Ok(matched.next().is_none().then_some(Bound {
        prompt,
        target: found,
        date: new_date,
    }))
}

#[test]
fn keep_clauses_never_grant_a_second_selection() {
    let x=selection("Я имею в виду только договор по документам, который ведёт Марк. Договор по оборудованию сохрани.").unwrap();
    assert!(matches_name(
        &json!({"text":"Договор по документам ведёт Марк"}),
        &x.positive
    ));
    assert!(matches_name(
        &json!({"text":"Договор по оборудованию"}),
        &x.kept[0]
    ));
    for selector in [
        "Ту, где речь про мост",
        "Я имею в виду ту, где речь про мост",
        "Тот, который про мост",
    ] {
        assert_eq!(selection(selector).unwrap().positive, "мост");
    }
    for selector in [
        "Договор по оборудованию сохрани.",
        "Не удаляй договор по документам.",
        "Про документы. Про оборудование.",
        "Про документы. Удали и оборудование.",
        "Не документы",
        "Только не документы",
        "Все кроме документов",
        "Без документов",
        "Про документы, не оборудование",
        "Ту, которая не про мост",
        "Except documents",
        "Without documents",
    ] {
        assert!(selection(selector).is_none(), "{selector}");
    }
}
