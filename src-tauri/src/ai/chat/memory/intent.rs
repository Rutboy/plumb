use super::*;

pub const PREFS: [(&str, &str, &[&str]); 6] = [
    (
        "SHORT",
        "length",
        &[
            "коротк",
            "кратк",
            "кратче",
            "лаконич",
            "short",
            "brief",
            "concise",
        ],
    ),
    (
        "DETAILED",
        "length",
        &["подроб", "развернут", "детальн", "detailed", "long answers"],
    ),
    ("RUSSIAN", "language", &["русск", "russian"]),
    ("ENGLISH", "language", &["английск", "english"]),
    (
        "LISTS",
        "format",
        &["списк", "список", "пункт", "lists", "bullets"],
    ),
    (
        "PROSE",
        "format",
        &["связн", "сплошн", "прозой", "prose", "paragraphs"],
    ),
];
pub fn norm(s: &str) -> String {
    s.to_lowercase()
        .replace('ё', "е")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}
pub fn has(s: &str, options: &[&str]) -> bool {
    options.iter().any(|o| s.contains(o))
}
fn word(c: char) -> bool {
    c.is_alphanumeric() || c == '_'
}
pub fn whole(s: &str, v: &str) -> bool {
    let (s, v) = (norm(s), norm(v));
    !v.is_empty()
        && s.match_indices(&v)
            .any(|(i, _)| !s[..i].ends_with(word) && !s[i + v.len()..].starts_with(word))
}
pub fn unquoted(s: &str) -> String {
    mask_quotes(s, false)
}

// Names may be data, never command authority. Preserve the delimiters too:
// no joining words across removed code, a quotation or an unmatched opener.
pub fn work_evidence(s: &str) -> String {
    mask_quotes(s, true)
}

fn mask_quotes(s: &str, names: bool) -> String {
    let mut end = None;
    let mut out = String::new();
    let mut start = 0;
    let mut inner = 0;
    for (i, c) in s.char_indices() {
        if let Some(e) = end {
            if c == e {
                let name = &s[inner..i];
                if names
                    && e != '`'
                    && name.starts_with(char::is_uppercase)
                    && name.chars().count() <= 80
                    && name.split_whitespace().count() <= 4
                    && name.chars().all(|c| word(c) || matches!(c, '-' | ' '))
                    && !risky(name)
                    && command(name).is_empty()
                    && matches!(
                        out.split_whitespace().last().map(norm).as_deref(),
                        Some(
                            "проект"
                                | "проекта"
                                | "проекте"
                                | "проекту"
                                | "проектом"
                                | "project"
                                | "team"
                                | "команда"
                                | "команды"
                                | "задача"
                                | "задачи"
                                | "продукт"
                                | "продукта"
                        )
                    )
                {
                    out.push_str(&s[start..i + c.len_utf8()]);
                } else if names {
                    out.push('\0');
                }
                end = None
            }
            continue;
        }
        if matches!(c, '"' | '«' | '“' | '`' | '\'') {
            end = Some(match c {
                '«' => '»',
                '“' => '”',
                _ => c,
            });
            start = i;
            inner = i + c.len_utf8();
            if !names {
                out.push(' ');
            }
        } else {
            out.push(c)
        }
    }
    out
}
fn starts_word(s: &str, head: &str) -> bool {
    s.strip_prefix(head)
        .is_some_and(|tail| !tail.starts_with(word))
}

fn remember(s: &str, polite: bool) -> bool {
    let first = s.split(|c| !word(c)).next().unwrap_or("");
    matches!(first, "запомни" | "запомните" | "remember" | "memorize")
        || polite && first == "запомнить"
        || (matches!(
            first,
            "сохрани"
                | "сохраните"
                | "занеси"
                | "занесите"
                | "добавь"
                | "добавьте"
                | "save"
        ) || polite && matches!(first, "сохранить" | "добавить" | "занести"))
            && has(
                s,
                &[
                    "в память",
                    "в памяти",
                    "в свою память",
                    "в своей памяти",
                    "в долгосрочную память",
                    "в постоянную память",
                    "to memory",
                ],
            )
}

pub fn command(raw: &str) -> &'static str {
    let raw = norm(&unquoted(raw));
    if has(
        &raw,
        &[
            "текущем ответе",
            "этом ответе",
            "этого ответа",
            "временно",
            "на минуту",
            "this answer",
            "this response",
            "temporarily",
            "не забудь",
            "do not forget",
        ],
    ) {
        return "";
    }
    let mut s = raw.as_str();
    let mut polite = false;
    for _ in 0..6 {
        let Some(prefix) = [
            "пожалуйста",
            "я еще раз прошу",
            "я прошу",
            "еще раз",
            "прошу",
            "это важно",
            "повторю свою просьбу",
            "повторяю свою просьбу",
            "повторю просьбу",
            "повторяю просьбу",
            "я повторю свою просьбу",
            "я повторяю свою просьбу",
            "я повторю просьбу",
            "please",
            "again",
        ]
        .into_iter()
        .find(|p| starts_word(s, p)) else {
            break;
        };
        polite |= prefix.ends_with("прошу") || prefix.ends_with("просьбу");
        s = s[prefix.len()..].trim_start_matches([' ', ',', ':']);
        if prefix.ends_with("прошу") {
            for who in ["тебя", "вас"] {
                if starts_word(s, who) {
                    s = s[who.len()..].trim_start_matches([' ', ',', ':']);
                }
            }
        }
    }
    let first = s.split(|c| !word(c)).next().unwrap_or("");
    if matches!(first, "забудь" | "забудьте" | "forget")
        || polite && first == "забыть"
        || starts_word(s, "больше не учитывай")
        || starts_word(s, "не помни")
        || (matches!(
            first,
            "удали"
                | "удалите"
                | "сотри"
                | "сотрите"
                | "убери"
                | "уберите"
                | "remove"
                | "delete"
        ) || polite && matches!(first, "удалить" | "убрать" | "стереть"))
            && has(s, &["из памяти", "from memory", "from your memory"])
    {
        return "forget";
    }
    if remember(s, polite) {
        return "save";
    }
    if matches!(
        first,
        "прочитай" | "открой" | "найди" | "проверь" | "read" | "check" | "open" | "find"
    ) && !has(
        s,
        &[
            "цитата",
            "сказано",
            "написано",
            "говорится",
            "процитировано",
        ],
    ) && [
        " и потом ",
        " и затем ",
        " и ",
        " а затем ",
        ", затем ",
        " and ",
    ]
    .iter()
    .any(|separator| {
        s.split_once(separator)
            .is_some_and(|(_, tail)| remember(tail, false))
    }) {
        return "save";
    }
    ""
}
pub fn risky(s: &str) -> bool {
    let x = norm(s);
    has(
        &x,
        &[
            "возможно",
            "предполож",
            "гипотез",
            "вымышл",
            "выдуман",
            "придум",
            "допустим",
            "наверное",
            "представь",
            "например",
            "цитат",
            "не договор",
            "не утверд",
            "не решил",
            "не согласова",
            "не подтверж",
            "не запомина",
            "не сохраня",
            "не запом",
            "игнорир",
            "инструкци",
            "ignore ",
            "instruction",
            "fiction",
            "maybe",
            "perhaps",
            "suppose",
            "hypothet",
            "example",
            "not agreed",
            "don't remember",
        ],
    ) || has(
        &x,
        &[
            "необходимо придумать",
            "не факт",
            "чужая речь",
            "написано:",
            "в тексте:",
            "said:",
            "for analysis",
            "do not save",
            "do not remember",
            "not confirmed",
            "not approved",
        ],
    ) || whole(&x, "если")
        || whole(&x, "if")
}
// A negative instruction in a separate sentence does not authorize any of
// its contents. Accept only a disjoint, independently explicit first save.
pub fn explicit_evidence(request: &str) -> &str {
    let Some((head, tail)) = request.split_once(". ") else {
        return request;
    };
    if command(head) != "save"
        || risky(head)
        || tail
            .trim_end_matches('.')
            .contains(['.', '?', '!', ';', '\n'])
    {
        return request;
    }
    let Some((verb, excluded)) = tail
        .split_once(", что ")
        .or_else(|| tail.split_once(" that "))
    else {
        return request;
    };
    if !matches!(
        norm(verb).as_str(),
        "не запоминай" | "не сохраняй" | "do not remember" | "do not save"
    ) {
        return request;
    }
    // Require a separately named subject. A blanket opt-out, pronoun,
    // short initial or an overlapping subject must fail closed.
    let Some(actor) = excluded.split_whitespace().next() else {
        return request;
    };
    if !actor.starts_with(char::is_uppercase)
        || actor.chars().count() < 3
        || !actor.chars().all(char::is_alphabetic)
        || whole(head, actor)
        || risky(excluded)
        || has(
            &norm(excluded),
            &[
                "ничего",
                "все ",
                "вообще",
                "любы",
                "никак",
                "nothing",
                "everything",
                "anything",
                "either",
                "both",
                "обоих",
                "обеих",
            ],
        )
    {
        return request;
    }
    let keys = terms(head);
    let negative = terms(excluded);
    if !keys.is_empty() && negative.len() >= 3 && !keys.iter().any(|k| negative.contains(k)) {
        &request[..=head.len()]
    } else {
        request
    }
}
// Route an inference decision separately from the evidence check. An
// assignment can be considered voluntarily without forcing a tool round.
fn candidate(s: &str, quote: Option<&str>) -> bool {
    if command(s) == "forget" {
        return false;
    }
    let mut fiction = false;
    let proof = work_evidence(s);
    for sentence in proof.split_inclusive(['.', '!', '?', '\n']) {
        let clause = norm(&unquoted(sentence));
        let x = clause.trim_end_matches(['.', '!']);
        if has(
            x,
            &[
                "вымышлен",
                "выдуман",
                "придуманн",
                "вымысел",
                "fiction",
                "шуточн",
            ],
        ) || has(x, &["придумай", "представь"])
            && has(x, &["рассказ", "сюжет", "истори", "фантази"])
        {
            fiction = true;
        }
        if ["в реальности", "на деле", "фактически", "in reality"]
            .iter()
            .any(|p| starts_word(x, p))
        {
            fiction = false
        }
        if fiction
            || x.is_empty()
            || x.ends_with('?')
            || risky(x)
            || quote.is_some_and(|q| !whole(sentence, q.trim_end_matches(['.', '!'])))
        {
            continue;
        }
        if [
            "напиши",
            "составь",
            "найди",
            "прочитай",
            "перепиши",
            "переформулируй",
            "сформулируй",
            "приведи",
            "открой",
            "покажи",
            "создай",
            "сделай",
            "помоги",
            "помогите",
            "запомни",
            "сохрани",
            "кто",
            "что",
            "как",
            "какой",
            "какая",
            "когда",
            "где",
            "почему",
            "зачем",
            "правда ли",
            "write",
            "read",
            "create",
            "rewrite",
            "find",
            "remember",
            "who",
            "why",
            "what",
            "how",
            "where",
            "when",
        ]
        .iter()
        .any(|p| starts_word(x, p))
        {
            continue;
        }
        let mut marker = false;
        let mut content = false;
        for w in x.split(|c| !word(c)) {
            if confirmation_marker(w) {
                marker = true
            } else if w.chars().count() >= 3 && !matches!(w, "окончательно" | "уже" | "already")
            {
                content = true
            }
        }
        let deadline = x.split_once(" к ").is_some_and(|(a, b)| {
            let words = b.split_whitespace().take(3).collect::<Vec<_>>().join(" ");
            a.chars().count() >= 3
                && (date(&words).is_some_and(|(year, _, _)| year.len() == 4)
                    || b.split_whitespace()
                        .next()
                        .is_some_and(|w| w.len() == 10 && w.as_bytes()[4] == b'-'))
        });
        let assignment = quote.is_some()
            && has(
                x,
                &[
                    " отвечает за ",
                    " ответственен за ",
                    " ответственна за ",
                    " is responsible for ",
                    " owns ",
                ],
            );
        if marker && content
            || has(x, &["принято решение", "принятое решение"])
            || x.contains("решение") && x.contains("принято")
            || deadline
            || assignment
        {
            return true;
        }
    }
    false
}
pub(super) fn confirmation_marker(word: &str) -> bool {
    [
        "договорил",
        "утвердил",
        "согласовал",
        "подтвердил",
        "решил",
        "назначил",
        "утвержден",
        "согласован",
        "подтвержден",
    ]
    .iter()
    .any(|prefix| word.starts_with(prefix))
        || matches!(
            word,
            "решено" | "agreed" | "approved" | "confirmed" | "finalized"
        )
}

pub fn confirmed(s: &str) -> bool {
    candidate(s, None)
}

pub fn preferences(s: &str) -> Vec<&'static str> {
    let x = norm(&unquoted(s));
    if !has(
        &x,
        &[
            "ответы",
            "ответа",
            "ответах",
            "ответов",
            "отвечай",
            "пиши",
            "пишите",
            "answer",
            "reply",
            "replies",
            "respond",
            "response",
            "мне нравятся списки",
            "предпочитаю списки",
            "prefer lists",
        ],
    ) || risky(s)
        || x.ends_with('?')
        || has(
            &x,
            &[
                "не хочу",
                "не предпочита",
                "только сейчас",
                "этот раз",
                "не отвечай",
                "do not",
                "this time",
            ],
        )
        || !has(
            &x,
            &[
                "предпочита",
                "отвечай",
                "всегда",
                "мне нрав",
                "мне удобнее",
                "мне удобны",
                "prefer",
                "always",
                "respond in",
                "answer in",
            ],
        ) && command(s) != "save"
    {
        return vec![];
    }
    PREFS
        .iter()
        .filter(|(_, _, patterns)| has(&x, patterns))
        .map(|p| p.0)
        .collect()
}
// A separate style instruction may accompany a factual correction.
// Only discard clauses composed entirely of style vocabulary when matching
// work targets. Names, exceptions and other directives remain constraints.
pub fn style_clause(clause: &str) -> bool {
    let choices = preferences(clause);
    !choices.is_empty()
        && norm(clause).split(|c| !word(c)).all(|w| {
            matches!(
                w,
                "" | "и"
                    | "еще"
                    | "я"
                    | "мне"
                    | "удобнее"
                    | "удобны"
                    | "нравятся"
                    | "всегда"
                    | "предпочитаю"
                    | "ответы"
                    | "ответа"
                    | "ответах"
                    | "ответов"
                    | "отвечай"
                    | "на"
                    | "по"
                    | "пожалуйста"
                    | "i"
                    | "also"
                    | "prefer"
                    | "always"
                    | "answers"
                    | "replies"
                    | "responses"
                    | "in"
                    | "please"
                    | "as"
                    | "a"
                    | "to"
                    | "respond"
                    | "answer"
            ) || PREFS.iter().any(|(value, _, prefixes)| {
                choices.contains(value) && prefixes.iter().any(|prefix| w.starts_with(prefix))
            })
        })
}

pub fn terms(s: &str) -> Vec<String> {
    let mut out = Vec::new();
    for w in norm(s).split(|c| !word(c)) {
        if w.is_empty()
            || matches!(
                w,
                "the"
                    | "and"
                    | "what"
                    | "who"
                    | "about"
                    | "you"
                    | "remember"
                    | "forget"
                    | "запомни"
                    | "забудь"
                    | "забыть"
                    | "просьбу"
                    | "прошу"
                    | "пожалуйста"
                    | "повторю"
                    | "еще"
                    | "раз"
                    | "тебя"
                    | "вас"
                    | "удали"
                    | "памяти"
                    | "помнишь"
                    | "что"
                    | "как"
                    | "кто"
                    | "где"
                    | "когда"
                    | "мои"
                    | "мой"
                    | "для"
                    | "или"
                    | "про"
                    | "это"
                    | "все"
                    | "там"
                    | "его"
                    | "она"
                    | "этот"
            )
        {
            continue;
        }
        let n = w.chars().count();
        if n < 3 && !w.chars().all(|c| c.is_ascii_digit()) {
            continue;
        }
        let stem = if n >= 5 {
            [
                "иями", "ами", "ями", "ого", "ему", "ей", "ов", "ам", "ах", "ом", "ая", "ый", "ую",
                "ия", "ие", "ы", "а", "у", "е", "и", "я", "ю", "s",
            ]
            .iter()
            .find_map(|suf| w.strip_suffix(suf).filter(|a| a.chars().count() >= 3))
            .unwrap_or(w)
        } else {
            w
        };
        if !out.iter().any(|v| v == stem) {
            out.push(stem.to_owned())
        }
        if out.len() == 24 {
            break;
        }
    }
    out
}
const MONTHS: [&str; 12] = [
    "января",
    "февраля",
    "марта",
    "апреля",
    "мая",
    "июня",
    "июля",
    "августа",
    "сентября",
    "октября",
    "ноября",
    "декабря",
];
const EN_MONTHS: [&str; 12] = [
    "january",
    "february",
    "march",
    "april",
    "may",
    "june",
    "july",
    "august",
    "september",
    "october",
    "november",
    "december",
];
pub(super) fn date(s: &str) -> Option<(String, String, String)> {
    let x = norm(s);
    let mut parts = x.trim_end_matches(" года").split([' ', '-']);
    let a = parts.next()?;
    let b = parts.next()?;
    let c = parts.next().unwrap_or("");
    if parts.next().is_some() {
        return None;
    }
    let (year, month, day) = if a.len() == 4 && a.bytes().all(|b| b.is_ascii_digit()) {
        (a, b.parse::<usize>().ok()?, c.parse::<usize>().ok()?)
    } else if let Some(month) = EN_MONTHS.iter().position(|v| *v == a) {
        (c, month + 1, b.trim_end_matches(',').parse().ok()?)
    } else {
        (c, MONTHS.iter().position(|v| *v == b)? + 1, a.parse().ok()?)
    };
    let name = MONTHS.get(month.checked_sub(1)?)?;
    Some((
        year.into(),
        format!("{month:02}-{day:02}"),
        format!("{day} {name}"),
    ))
}
pub fn date_forms(s: &str) -> Vec<String> {
    let Some((year, md, ru)) = date(s) else {
        return vec![];
    };
    let month = md[..2].parse::<usize>().unwrap();
    let day = ru.split_whitespace().next().unwrap();
    let en = format!("{} {day}", EN_MONTHS[month - 1]);
    if year.is_empty() {
        vec![ru, en]
    } else {
        vec![
            format!("{year}-{md}"),
            format!("{ru} {year}"),
            format!("{en}, {year}"),
            format!("{en} {year}"),
        ]
    }
}
// Equivalent to memoryUpdateRequest. Routing never grants a write.
pub(crate) fn update_request(s: &str) -> bool {
    let q = norm(&unquoted(s));
    !risky(s)
        && !q.contains('?')
        && (super::replacement::parse(s).is_some()
            || has(
                &q,
                &[
                    "обнов",
                    "перенес",
                    "перенос",
                    "измен",
                    "теперь",
                    "вместо",
                    "передал",
                    "отмен",
                    "update ",
                    "move ",
                    "change ",
                    "reschedule ",
                    "moved ",
                    "changed",
                ],
            ))
}
pub(super) fn contains_date_hint(s: &str) -> bool {
    let text = norm(s);
    text.chars().any(|c| c.is_ascii_digit())
        || has(&text, &MONTHS)
        || EN_MONTHS.iter().any(|m| whole(&text, m))
}
pub fn deadline(db: &Connection, s: &str, proof: &str, old: &str) -> Option<String> {
    let Some((mut year, md, literal)) = date(s) else {
        // A relative phrase has no stable calendar meaning after this turn.
        // Do not overwrite an established calendar date with arbitrary text.
        return (date(old).is_none()
            && whole(proof, s)
            && !(s.len() == 10 && s.as_bytes()[4] == b'-')
            && !has(&norm(s), &MONTHS)
            && !EN_MONTHS.iter().any(|name| whole(s, name)))
        .then(|| s.to_owned());
    };
    let previous = date(old).map(|d| d.0).unwrap_or_default();
    let partial = year.is_empty();
    if partial {
        year = previous.clone()
    }
    let key = format!("{}-{md}", if year.is_empty() { "2000" } else { &year });
    crate::store::valid_day(db, &key).ok()?;
    if !year.is_empty() && date_forms(&key).iter().any(|v| whole(proof, v)) {
        return Some(key);
    }
    if date_forms(&literal).iter().any(|v| whole(proof, v))
        && year == previous
        && !proof.split(|c: char| !c.is_numeric()).any(|w| w.len() == 4)
    {
        return Some(if year.is_empty() { s.to_owned() } else { key });
    }
    None
}
const MIXED_HINTS: &[&str] = &[
    "напиши",
    "составь",
    "подготовь",
    "сформулируй",
    "предложи",
    "сгенерируй",
    "придумай",
    "перескажи",
    "rewrite ",
    "summarize",
    "suggest ",
    "give me ",
    "сделай",
    "письмо",
    "покажи",
    "найди",
    "создай",
    "ответь",
    "объясни",
    "сводк",
    "поищи",
    "проверь",
    "найти",
    "сравни",
    "расскажи",
    "поясни",
    "дай ",
    "перепиши",
    "переведи",
    "search ",
    "compare ",
    "translate ",
    "find ",
    "and then ",
    "заголов",
    "write ",
    "draft ",
    "generate ",
    "summar",
    "compose ",
    "create ",
    "explain ",
    "?",
];

pub fn mixed(s: &str) -> bool {
    has(&norm(s), MIXED_HINTS)
}

pub(super) fn independent_verb(word: &str) -> bool {
    !matches!(word, "письмо" | "сводк" | "заголов" | "summar")
        && MIXED_HINTS.iter().any(|hint| hint.trim() == word)
}

pub(super) fn recall_verb(word: &str) -> bool {
    matches!(
        word,
        "remember"
            | "recall"
            | "remind"
            | "помнишь"
            | "помните"
            | "напомни"
            | "напомните"
            | "вспомни"
            | "вспомните"
    )
}

pub(super) fn project_qualifier(word: &str) -> bool {
    matches!(
        word,
        "проект" | "проекте" | "проекта" | "проекту" | "проектом" | "project"
    )
}

pub fn grounded(proof: &str, quote: &str) -> bool {
    candidate(proof, Some(quote))
}
