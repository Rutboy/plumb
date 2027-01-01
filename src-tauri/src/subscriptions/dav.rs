//! Same-origin DAV discovery and authoritative calendar-query responses.
use super::transport::{self, Failure, Read, INVALID};
use crate::ai::jobs::digest;
use crate::store::ics_engine::Engine;
use reqwest::Url;
use roxmltree::{Document, Node};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap, HashSet};

const D: &str = "DAV:";
const C: &str = "urn:ietf:params:xml:ns:caldav";
const UNSAFE: Failure = ("unsafe", 0);
type Result<T> = std::result::Result<T, Failure>;

fn decoded(raw: &str) -> Result<String> {
    if raw.is_empty()
        || raw.len() > 4096
        || raw.contains(['?', '#', '\\'])
        || raw.chars().any(|c| c.is_control() || c.is_whitespace())
    {
        return Err(UNSAFE);
    }
    for (i, b) in raw.bytes().enumerate() {
        if b == b'%'
            && !raw
                .as_bytes()
                .get(i + 1..i + 3)
                .is_some_and(|p| p.iter().all(u8::is_ascii_hexdigit))
        {
            return Err(UNSAFE);
        }
    }
    raw.split('/')
        .map(|s| {
            let v = percent_encoding::percent_decode_str(s)
                .decode_utf8()
                .map_err(|_| UNSAFE)?;
            if matches!(&*v, "." | "..")
                || v.contains(['/', '\\', '%', '?', '#'])
                || v.chars().any(|c| c.is_control() || c.is_whitespace())
            {
                return Err(UNSAFE);
            }
            Ok(v)
        })
        .collect::<Result<Vec<_>>>()
        .map(|v| v.join("/"))
}
pub(super) fn server(raw: &str) -> Result<Url> {
    if raw.len() > 2048
        || !raw
            .get(..8)
            .is_some_and(|s| s.eq_ignore_ascii_case("https://"))
    {
        return Err(UNSAFE);
    }
    decoded(raw)?;
    transport::normalize(raw).ok_or(UNSAFE)
}
fn resolve(raw: &str, base: &Url) -> Result<Url> {
    decoded(raw)?;
    if raw.starts_with("//")
        || raw
            .split_once("://")
            .is_some_and(|(_, r)| r.split('/').next().unwrap_or("").contains('@'))
    {
        return Err(UNSAFE);
    }
    let url = base.join(raw).map_err(|_| UNSAFE)?;
    if url.origin() != base.origin() || transport::normalize(url.as_str()).is_none() {
        return Err(UNSAFE);
    }
    Ok(url)
}
fn path(url: &Url) -> Result<String> {
    let path = decoded(url.path())?;
    Ok(path.strip_suffix('/').unwrap_or(&path).to_owned())
}
pub(super) fn identity(url: &Url) -> Result<String> {
    Ok(digest(format!(
        "{}{}",
        url.origin().ascii_serialization(),
        path(url)?
    )))
}
fn scalar(n: Node) -> Result<String> {
    if n.children().any(|c| !c.is_text()) {
        return Err(INVALID);
    }
    Ok(n.children().filter_map(|c| c.text()).collect())
}
fn only<'a>(n: Node<'a, 'a>, name: &str) -> Result<Node<'a, 'a>> {
    let mut v = n.children().filter(|c| c.has_tag_name((D, name)));
    let item = v.next().ok_or(INVALID)?;
    if v.next().is_some() {
        return Err(INVALID);
    }
    Ok(item)
}
fn status(n: Node) -> Result<u16> {
    let raw = scalar(n)?;
    let mut words = raw.split_ascii_whitespace();
    if !matches!(words.next(), Some("HTTP/1.1" | "HTTP/1.0" | "HTTP/2")) {
        return Err(INVALID);
    }
    words.next().ok_or(INVALID)?.parse().map_err(|_| INVALID)
}
type Props<'a> = HashMap<(&'a str, &'a str), Node<'a, 'a>>;
fn document(xml: &str) -> Result<Document<'_>> {
    if xml.contains("<!DOCTYPE") {
        return Err(INVALID);
    }
    let doc = Document::parse_with_options(
        xml,
        roxmltree::ParsingOptions {
            allow_dtd: false,
            nodes_limit: 200_000,
            entity_resolver: None,
        },
    )
    .map_err(|_| INVALID)?;
    let root = doc.root_element();
    if !root.has_tag_name((D, "multistatus"))
        || root
            .descendants()
            .any(|n| n.ancestors().take(33).count() > 32 || n.has_tag_name((D, "error")))
    {
        return Err(INVALID);
    }
    Ok(doc)
}

// Only a single, unambiguous resource status is evidence. A failed
// property, a child resource or an unrelated response is not a denial.
fn denial(response: Node) -> Option<Failure> {
    if response.children().any(|n| {
        !(n.is_comment()
            || n.is_text() && n.text().unwrap_or("").trim().is_empty()
            || ["href", "status", "responsedescription"]
                .iter()
                .any(|name| n.has_tag_name((D, *name))))
    }) {
        return None;
    }
    let mut descriptions = response
        .children()
        .filter(|n| n.has_tag_name((D, "responsedescription")));
    if let Some(description) = descriptions.next() {
        scalar(description).ok()?;
        if descriptions.next().is_some() {
            return None;
        }
    }
    let raw = scalar(only(response, "status").ok()?).ok()?;
    let mut parts = raw.split_ascii_whitespace();
    if raw.contains(['\r', '\n'])
        || !matches!(parts.next(), Some("HTTP/1.1" | "HTTP/1.0" | "HTTP/2"))
    {
        return None;
    }
    match parts.next()? {
        "401" => Some(("unauthorized", 0)),
        "403" => Some(("access", 0)),
        "404" | "410" => Some(("missing", 0)),
        _ => None,
    }
}
fn target_denial(root: Node, url: &Url) -> Option<Failure> {
    let response = only(root, "response").ok()?;
    if root.children().any(|n| {
        !(n == response
            || n.is_comment()
            || n.is_text() && n.text().unwrap_or("").trim().is_empty())
    }) {
        return None;
    }
    let error = denial(response)?;
    let href = scalar(only(response, "href").ok()?).ok()?;
    if identity(&resolve(&href, url).ok()?).ok()? != identity(url).ok()? {
        return None;
    }
    Some(error)
}

fn multi(
    xml: &str,
    report: bool,
    target: Option<&Url>,
    mut visit: impl FnMut(&str, Props, bool) -> Result<()>,
) -> Result<()> {
    let doc = document(xml)?;
    let root = doc.root_element();
    if let Some(error) = target.and_then(|url| target_denial(root, url)) {
        return Err(error);
    }
    let mut count = 0;
    for response in root.children() {
        if response.is_comment()
            || (response.is_text() && response.text().unwrap_or("").trim().is_empty())
        {
            continue;
        }
        if !response.has_tag_name((D, "response")) {
            return Err(INVALID);
        }
        count += 1;
        if count > 10_000 {
            return Err(INVALID);
        }
        if response
            .children()
            .any(|n| n.is_text() && !n.text().unwrap_or("").trim().is_empty())
        {
            return Err(INVALID);
        }
        let href = scalar(only(response, "href")?)?;
        let mut props = HashMap::new();
        if target.is_none() && denial(response).is_some() {
            visit(&href, props, true)?;
            continue;
        }
        for stat in response.children().filter(Node::is_element) {
            if stat.has_tag_name((D, "href")) || stat.has_tag_name((D, "responsedescription")) {
                continue;
            }
            if stat.has_tag_name((D, "status")) && status(stat)? == 200 {
                continue;
            }
            if !stat.has_tag_name((D, "propstat")) {
                return Err(INVALID);
            }
            if stat.children().any(|n| {
                n.is_element()
                    && !["status", "prop", "responsedescription"]
                        .iter()
                        .any(|name| n.has_tag_name((D, *name)))
            }) {
                return Err(INVALID);
            }
            let code = status(only(stat, "status")?)?;
            let prop = only(stat, "prop")?;
            if !prop.children().any(|n| n.is_element()) {
                return Err(INVALID);
            }
            for p in prop.children().filter(Node::is_element) {
                let tag = p.tag_name();
                let key = (tag.namespace().unwrap_or(""), tag.name());
                if code != 200 {
                    // A missing optional property cannot negate valid calendar-data.
                    if report && key == (D, "getetag") {
                        continue;
                    }
                    if !report
                        && matches!(
                            key,
                            (C, "calendar-timezone" | "supported-calendar-component-set")
                                | (D, "current-user-privilege-set")
                        )
                        && matches!(code, 403 | 404)
                    {
                        continue;
                    }
                    if !report && code == 404 {
                        continue;
                    }
                    return Err(INVALID);
                }
                if props.insert(key, p).is_some() {
                    return Err(INVALID);
                }
            }
        }
        visit(&href, props, false)?;
    }
    Ok(())
}

// Only the discovery layer can construct a mutation target.
pub(super) struct Object(Url);
impl Object {
    pub(super) fn url(&self) -> &Url {
        &self.0
    }
    pub(super) fn child(collection: &Collection, href: &str) -> Result<Self> {
        let mut dir = collection.url.clone();
        if !dir.path().ends_with('/') {
            dir.set_path(&format!("{}/", dir.path()));
        }
        let url = resolve(href, &dir)?;
        if url.path().ends_with('/')
            || !path(&url)?
                .strip_prefix(&format!("{}/", path(&dir)?))
                .is_some_and(|s| !s.is_empty() && !s.contains('/'))
        {
            return Err(UNSAFE);
        }
        Ok(Self(url))
    }
    pub(super) fn new(collection: &Collection, id: uuid::Uuid) -> Result<Self> {
        Self::child(collection, &format!("{id}.ics"))
    }
}
pub(super) struct Resource {
    pub(super) href: String,
    pub(super) etag: Option<String>,
    pub(super) text: String,
}
pub(super) fn resources(xml: &str, base: &Url) -> Result<Vec<Resource>> {
    let parent = format!("{}/", path(base)?);
    let mut dir = base.clone();
    if !dir.path().ends_with('/') {
        dir.set_path(&format!("{}/", dir.path()))
    }
    let mut objects = BTreeMap::<String, Resource>::new();
    multi(xml, true, Some(base), |raw, p, _| {
        let url = resolve(raw, &dir)?;
        if !path(&url)?
            .strip_prefix(&parent)
            .is_some_and(|v| !v.is_empty() && !v.contains('/'))
        {
            return Err(UNSAFE);
        }
        let href = identity(&url)?;
        let text = scalar(*p.get(&(C, "calendar-data")).ok_or(INVALID)?)?;
        let etag = p.get(&(D, "getetag")).map(|n| scalar(*n)).transpose()?;
        if text.is_empty()
            || text.len() > 5_000_000
            || etag
                .as_ref()
                .is_some_and(|s| s.len() > 1024 || s.chars().any(char::is_control))
        {
            return Err(INVALID);
        }
        if let Some(old) = objects.get(&href) {
            if text != old.text || etag != old.etag {
                return Err(INVALID);
            }
        } else {
            objects.insert(href.clone(), Resource { href, etag, text });
        }
        Ok(())
    })?;
    Ok(objects.into_values().collect())
}

pub(super) struct Collection {
    pub(super) url: Url,
    pub(super) id: String,
    pub(super) name: String,
    pub(super) capabilities: Value,
    pub(super) timezone: Option<String>,
}
pub(super) struct Discovery {
    pub(super) complete: bool,
    pub(super) denied: Option<String>,
    pub(super) probes: Vec<Url>,
    pub(super) source: String,
    pub(super) calendars: Vec<Collection>,
}
struct Entry {
    denied: bool,
    url: Url,
    principal: Option<Url>,
    home: Option<Url>,
    calendar: Option<Collection>,
}
fn entries(xml: &str, base: &Url, list: bool) -> Result<Vec<Entry>> {
    let mut entries = Vec::new();
    let mut seen = HashSet::new();
    let mut home_verified = false;
    multi(xml, false, (!list).then_some(base), |raw, p, denied| {
        let url = resolve(raw, base)?;
        let id = identity(&url)?;
        if !seen.insert(id.clone()) {
            return Err(INVALID);
        }
        let link = |key| {
            p.get(&key)
                .map(|n| resolve(&scalar(only(*n, "href")?)?, base))
                .transpose()
        };
        let principal = link((D, "current-user-principal"))?;
        let home = link((C, "calendar-home-set"))?;
        let kind = p.get(&(D, "resourcetype"));
        if list {
            if !denied && kind.is_none() {
                return Err(INVALID);
            }
            let home = path(base)?;
            let entry = path(&url)?;
            if entry == home {
                if !kind
                    .ok_or(INVALID)?
                    .children()
                    .any(|n| n.has_tag_name((D, "collection")))
                {
                    return Err(INVALID);
                }
                home_verified = true;
            } else if !entry
                .strip_prefix(&format!("{home}/"))
                .is_some_and(|s| !s.is_empty() && !s.contains('/'))
            {
                return Err(INVALID);
            }
        }
        let component = p.get(&(C, "supported-calendar-component-set"));
        if let Some(set) = component {
            let mut types = set.children().filter(Node::is_element).peekable();
            if types.peek().is_none()
                || types.any(|n| {
                    !n.has_tag_name((C, "comp"))
                        || n.attribute("name").is_none_or(|s| s.trim().is_empty())
                })
            {
                return Err(INVALID);
            }
        }
        let vevent = component.is_some_and(|v| {
            v.children()
                .any(|n| n.has_tag_name((C, "comp")) && n.attribute("name") == Some("VEVENT"))
        });
        let calendar = if kind
            .is_some_and(|v| v.children().any(|n| n.has_tag_name((C, "calendar"))))
            && (component.is_none() || vevent)
        {
            let privileges = p.get(&(D, "current-user-privilege-set"));
            let has = |names: &[&str]| {
                privileges.is_some_and(|v| {
                    v.children()
                        .filter(|n| n.has_tag_name((D, "privilege")))
                        .any(|n| {
                            n.children()
                                .any(|c| names.iter().any(|s| c.has_tag_name((D, *s))))
                        })
                })
            };
            let known = vevent
                && privileges
                    .is_some_and(|v| v.children().any(|n| n.has_tag_name((D, "privilege"))));
            let capabilities = json!({"known":known,"vevent":vevent,"read":has(&["read","all"]),"create":known&&has(&["all","write","bind"]),"update":known&&has(&["all","write","write-content"]),"delete":known&&has(&["all","write","unbind"])});
            let name = p
                .get(&(D, "displayname"))
                .map(|n| scalar(*n))
                .transpose()?
                .unwrap_or_default();
            let name = name.trim();
            if name.encode_utf16().count() > 200 || name.chars().any(char::is_control) {
                return Err(INVALID);
            }
            Some(Collection {
                id,
                url: url.clone(),
                name: if name.is_empty() {
                    "Без названия"
                } else {
                    name
                }
                .to_owned(),
                capabilities,
                timezone: p
                    .get(&(C, "calendar-timezone"))
                    .and_then(|n| scalar(*n).ok())
                    .filter(|s| s.len() <= 65_536 && !s.trim().is_empty()),
            })
        } else {
            None
        };
        entries.push(Entry {
            denied,
            url,
            principal,
            home,
            calendar,
        });
        Ok(())
    })?;
    // A bare 207 is insufficient for discovery. A positively identified
    // calendar home with no VEVENT members is an authoritative empty catalog.
    if entries.is_empty()
        || (list && !home_verified && entries.iter().all(|e| e.calendar.is_none()))
    {
        return Err(INVALID);
    }
    Ok(entries)
}
pub(super) struct Session<'a> {
    pub(super) base: &'a Url,
    pub(super) auth: &'a str,
    pub(super) login: &'a str,
    pub(super) current: &'a (dyn Fn() -> bool + Sync),
}
fn uid_query(uid: &str, property: &str) -> Result<String> {
    if uid.is_empty() || uid.len() > 1024 || uid.chars().any(char::is_control) {
        return Err(INVALID);
    }
    let text = uid
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;");
    Ok(format!(
        r#"<c:calendar-query xmlns:d="DAV:" xmlns:c="{C}"><d:prop>{property}</d:prop><c:filter><c:comp-filter name="VCALENDAR"><c:comp-filter name="VEVENT"><c:prop-filter name="UID"><c:text-match collation="i;octet">{text}</c:text-match></c:prop-filter></c:comp-filter></c:comp-filter></c:filter></c:calendar-query>"#
    ))
}

// Both resources have already passed the strict calendar parser. Only a
// canonical UTC DTSTAMP on the sole, unnested VEVENT may vary on each read.
fn simple_stamp_line(body: &str) -> Option<usize> {
    let mut stamp_line = None;
    let mut seen_event = false;
    let mut in_event = false;
    for (index, line) in body.lines().enumerate() {
        if line.eq_ignore_ascii_case("BEGIN:VEVENT") {
            if seen_event {
                return None;
            }
            seen_event = true;
            in_event = true;
        } else if line.eq_ignore_ascii_case("END:VEVENT") {
            in_event = false;
        } else if in_event {
            if line
                .get(..6)
                .is_some_and(|s| s.eq_ignore_ascii_case("BEGIN:"))
                || (stamp_line.is_some_and(|last| last + 1 == index)
                    && line.starts_with([' ', '\t']))
            {
                return None;
            }
            let name = line.split([':', ';']).next().unwrap_or_default();
            if name.eq_ignore_ascii_case("DTSTAMP") {
                let stamp = line.strip_prefix("DTSTAMP:")?;
                let b = stamp.as_bytes();
                if b.len() != 16
                    || b[8] != b'T'
                    || b[15] != b'Z'
                    || !b[..8].iter().chain(&b[9..15]).all(u8::is_ascii_digit)
                    || b[13] > b'5'
                    || jiff::civil::DateTime::strptime("%Y%m%dT%H%M%SZ", stamp).is_err()
                    || stamp_line.replace(index).is_some()
                {
                    return None;
                }
            }
        }
    }
    stamp_line
}

fn same_yandex_readback(get: &str, report: &str) -> bool {
    let Some(stamp) = simple_stamp_line(get) else {
        return false;
    };
    if simple_stamp_line(report) != Some(stamp) {
        return false;
    }
    let unstamped = |(index, _): &(usize, &str)| *index != stamp;
    get.lines()
        .enumerate()
        .filter(unstamped)
        .eq(report.lines().enumerate().filter(unstamped))
}

impl Session<'_> {
    // A 401 on a child cannot establish account-wide revocation. Check the
    // service separately and preserve a transient failure (including Retry-After).
    async fn check_account(&self) -> Result<()> {
        let root = self.base.join("/").map_err(|_| UNSAFE)?;
        match self.one(&root).await {
            Err(("unauthorized", _)) => Err(("revoked", 0)),
            Err(e) => Err(e),
            Ok(_) => Ok(()),
        }
    }
    async fn checked_report<T>(&self, url: &Url, result: Result<T>) -> Result<T> {
        match result {
            Err(error @ ("access" | "missing" | "unauthorized", _)) => {
                if error.0 == "unauthorized" {
                    self.check_account().await?;
                }
                if self.confirm_denial(url).await? {
                    Err(("denied", 0))
                } else {
                    Err(error)
                }
            }
            other => other,
        }
    }
    async fn write_properties(&self, url: &Url, read: Read<'_>) -> Result<String> {
        match transport::send(url, read, self.current).await {
            Err(("unauthorized", _)) if self.revoked().await => Err(("revoked", 0)),
            result => result?.body.ok_or(INVALID),
        }
    }
    pub(super) async fn locate(
        &self,
        cal: &Collection,
        uid: &str,
        hash: &str,
    ) -> Result<Option<Object>> {
        let body = uid_query(uid, "<d:getetag/>")?;
        let result = transport::send(&cal.url, Read::Report(self.auth, body), self.current)
            .await
            .and_then(|response| {
                let xml = response.body.ok_or(INVALID)?;
                let mut found = None;
                multi(&xml, true, Some(&cal.url), |raw, p, _| {
                    let object = Object::child(cal, raw)?;
                    if found.is_some()
                        || !p.contains_key(&(D, "getetag"))
                        || identity(object.url())? != hash
                    {
                        return Err(("conflict", 0));
                    }
                    found = Some(object);
                    Ok(())
                })?;
                Ok(found)
            });
        self.checked_report(&cal.url, result).await
    }

    pub(super) async fn confirm_created(
        &self,
        cal: &Collection,
        uid: &str,
        href_hash: &str,
        get_body: &str,
        numeric_tag: Option<&str>,
    ) -> Result<()> {
        let query = uid_query(
            uid,
            if numeric_tag.is_some() {
                "<d:getetag/><c:calendar-data/>"
            } else {
                "<c:calendar-data/>"
            },
        )?;
        let result = transport::send(&cal.url, Read::Report(self.auth, query), self.current)
            .await
            .and_then(|response| {
                let xml = response.body.ok_or(INVALID)?;
                let yandex = numeric_tag
                    .map(|tag| Engine::new().map(|engine| (engine, tag)))
                    .transpose()
                    .map_err(|_| INVALID)?;
                if let Some((engine, _)) = &yandex {
                    if engine.dav_resource_uid(get_body).map_err(|_| INVALID)? != uid {
                        return Err(("conflict", 0));
                    }
                }
                let mut found = false;
                let mut hrefs = HashSet::new();
                let mut uids = HashSet::new();
                multi(&xml, true, Some(&cal.url), |raw, props, _| {
                    let object = Object::child(cal, raw)?;
                    let href = identity(object.url())?;
                    let data = scalar(*props.get(&(C, "calendar-data")).ok_or(INVALID)?)?;
                    if let Some((engine, tag)) = &yandex {
                        // Yandex can disregard the UID filter. Prove each returned
                        // identity before excluding any unrelated resource.
                        let owner = engine.dav_resource_uid(&data).map_err(|_| INVALID)?;
                        let expected = (href == href_hash, owner == uid);
                        if !hrefs.insert(href) || !uids.insert(owner) {
                            return Err(("conflict", 0));
                        }
                        if expected == (false, false) {
                            return Ok(());
                        }
                        if expected != (true, true)
                            || scalar(*props.get(&(D, "getetag")).ok_or(INVALID)?)? != *tag
                            || !same_yandex_readback(get_body, &data)
                        {
                            return Err(("conflict", 0));
                        }
                    } else if found || href != href_hash || data.lines().ne(get_body.lines()) {
                        // Compare all lines, tolerating only XML line-ending normalization.
                        return Err(("conflict", 0));
                    }
                    found = true;
                    Ok(())
                })?;
                if found {
                    Ok(())
                } else {
                    Err(("validator", 0))
                }
            });
        self.checked_report(&cal.url, result).await
    }
    pub(super) async fn privilege(&self, target: &Object, delete: bool) -> Result<()> {
        let body = r#"<d:propfind xmlns:d="DAV:"><d:prop><d:current-user-privilege-set/></d:prop></d:propfind>"#;
        let xml = self
            .write_properties(
                target.url(),
                Read::Properties(self.auth, false, body.into()),
            )
            .await?;
        let mut allowed = false;
        multi(&xml, false, Some(target.url()), |raw, p, _| {
            if allowed || resolve(raw, target.url())? != *target.url() {
                return Err(INVALID);
            }
            let prop = p
                .get(&(D, "current-user-privilege-set"))
                .ok_or(("access", 0))?;
            allowed = prop
                .children()
                .filter(|n| n.has_tag_name((D, "privilege")))
                .any(|n| {
                    n.children().any(|child| {
                        [
                            "all",
                            "write",
                            if delete { "unbind" } else { "write-content" },
                        ]
                        .iter()
                        .any(|name| child.has_tag_name((D, *name)))
                    })
                });
            if !allowed {
                return Err(("access", 0));
            }
            Ok(())
        })?;
        allowed.then_some(()).ok_or(("access", 0))
    }
    async fn properties(&self, url: &Url, list: bool) -> Result<Vec<Entry>> {
        let props = if list {
            ""
        } else {
            "<d:current-user-principal/><c:calendar-home-set/>"
        };
        let body = format!(
            r#"<d:propfind xmlns:d="DAV:" xmlns:c="{C}"><d:prop>{props}<d:resourcetype/><d:displayname/><c:supported-calendar-component-set/><d:current-user-privilege-set/><c:calendar-timezone/></d:prop></d:propfind>"#
        );
        let response =
            transport::send(url, Read::Properties(self.auth, list, body), self.current).await?;
        entries(&response.body.ok_or(INVALID)?, url, list)
    }
    async fn one(&self, url: &Url) -> Result<Entry> {
        let target = path(url)?;
        self.properties(url, false)
            .await?
            .into_iter()
            .find(|e| path(&e.url).ok().as_ref() == Some(&target))
            .ok_or(INVALID)
    }
    pub(super) async fn revoked(&self) -> bool {
        matches!(self.check_account().await, Err(("revoked", _)))
    }
    pub(super) async fn confirm_denial(&self, url: &Url) -> Result<bool> {
        let probe = r#"<d:propfind xmlns:d="DAV:"><d:prop><d:resourcetype/></d:prop></d:propfind>"#;
        let error = match transport::send(
            url,
            Read::Properties(self.auth, false, probe.to_owned()),
            self.current,
        )
        .await
        {
            Err(e) => Some(e),
            Ok(res) => res
                .body
                .and_then(|body| target_denial(document(&body).ok()?.root_element(), url)),
        };
        match error {
            Some(("access" | "missing", _)) => Ok(true),
            Some(("unauthorized", _)) => {
                self.check_account().await?;
                Ok(true)
            }
            Some(e) => Err(e),
            None => Ok(false),
        }
    }
    pub(super) async fn discover(&self, previous: Option<&str>) -> Result<Discovery> {
        let root = self.base.join("/").map_err(|_| UNSAFE)?;
        let mut result = self.one(self.base).await;
        // A bound direct endpoint is authoritative only for that collection.
        // Never fall back to another URL after a failed or ambiguous probe.
        if let Some(source) = previous {
            if let Err(error) = result {
                let key = identity(self.base)?;
                if digest(json!([self.login, key]).to_string()) == source {
                    if error.0 == "unauthorized" {
                        self.check_account().await?;
                    }
                    if matches!(error.0, "access" | "missing" | "unauthorized")
                        && self.confirm_denial(self.base).await?
                    {
                        return Ok(Discovery {
                            source: source.to_owned(),
                            complete: false,
                            denied: Some(key),
                            probes: vec![],
                            calendars: vec![],
                        });
                    }
                    return Err(error);
                }
            }
        }
        if self.base != &root
            && (matches!(result, Err(("missing" | "format", _)))
                || result.as_ref().is_ok_and(|e| {
                    e.home.is_none() && e.principal.is_none() && e.calendar.is_none()
                }))
        {
            result = self.one(&root).await;
        }
        if matches!(result, Err(("unauthorized", _))) && self.base != &root {
            // Access to one collection can be withdrawn independently.
            self.check_account().await?;
        }
        let entry = result.map_err(|e| {
            if e.0 == "unauthorized" && self.base == &root {
                ("revoked", 0)
            } else {
                e
            }
        })?;
        let (source, home) = if let Some(principal) = entry.principal {
            let home = self.one(&principal).await?.home.ok_or(INVALID)?;
            (
                digest(json!([self.login, identity(&principal)?, identity(&home)?]).to_string()),
                home,
            )
        } else if let Some(home) = entry.home {
            (
                digest(json!([self.login, identity(&home)?]).to_string()),
                home,
            )
        } else {
            let cal = entry.calendar.ok_or(INVALID)?;
            return Ok(Discovery {
                complete: true,
                denied: None,
                probes: vec![],
                source: digest(json!([self.login, cal.id]).to_string()),
                calendars: vec![cal],
            });
        };
        let listing = self.properties(&home, true).await?;
        let home_key = identity(&home)?;
        let complete = listing
            .iter()
            .any(|e| identity(&e.url).as_ref() == Ok(&home_key));
        // Never turn a partial listing into proof of absence for a sibling.
        let probes: Vec<_> = listing
            .iter()
            .filter(|e| e.denied)
            .map(|e| e.url.clone())
            .collect();
        if !probes.is_empty() && (!complete || previous != Some(&source)) {
            return Err(INVALID);
        }
        let mut calendars: Vec<_> = listing.into_iter().filter_map(|e| e.calendar).collect();
        calendars.sort_by(|a, b| a.name.cmp(&b.name));
        Ok(Discovery {
            source,
            calendars,
            complete: complete && probes.is_empty(),
            denied: None,
            probes,
        })
    }
    pub(super) async fn report(&self, url: &Url, from: &str, to: &str) -> Result<Vec<Resource>> {
        let stamp = |date: &str, offset: i64| -> Result<String> {
            let t = format!("{date}T00:00:00Z")
                .parse::<jiff::Timestamp>()
                .map_err(|_| INVALID)?;
            Ok(jiff::Timestamp::from_second(t.as_second() + offset * 3600)
                .map_err(|_| INVALID)?
                .strftime("%Y%m%dT%H%M%SZ")
                .to_string())
        };
        let body = format!(
            r#"<c:calendar-query xmlns:d="DAV:" xmlns:c="{C}"><d:prop><d:getetag/><c:calendar-data/></d:prop><c:filter><c:comp-filter name="VCALENDAR"><c:comp-filter name="VEVENT"><c:time-range start="{}" end="{}"/></c:comp-filter></c:comp-filter></c:filter></c:calendar-query>"#,
            stamp(from, -26)?,
            stamp(to, 26)?
        );
        let result = match transport::send(url, Read::Report(self.auth, body), self.current).await {
            Ok(response) => {
                let xml = response.body.ok_or(INVALID)?;
                let base = url.clone();
                tauri::async_runtime::spawn_blocking(move || resources(&xml, &base))
                    .await
                    .map_err(|_| INVALID)?
            }
            Err(e) => Err(e),
        };
        self.checked_report(url, result).await
    }
}

#[test]
fn direct_collection_and_capability_policy() {
    let base = server("https://example.test/team%40domain/").unwrap();
    let xml = r#"<multistatus xmlns="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><response><href>/team@domain</href><propstat><prop><resourcetype><c:calendar/></resourcetype><c:supported-calendar-component-set><c:comp name="VEVENT"/></c:supported-calendar-component-set><current-user-privilege-set><privilege><read/></privilege><privilege><bind/></privilege></current-user-privilege-set></prop><status>HTTP/1.1 200 OK</status></propstat></response></multistatus>"#;
    let mut direct = entries(xml, &base, false).unwrap();
    let c = direct.pop().unwrap().calendar.unwrap();
    assert_eq!(identity(&base).unwrap(), c.id);
    assert_eq!(
        c.capabilities,
        json!({"read":true,"known":true,"vevent":true,"create":true,"update":false,"delete":false})
    );
    assert!(entries(&xml.replace("VEVENT", "VTODO"), &base, false)
        .unwrap()
        .pop()
        .unwrap()
        .calendar
        .is_none());
    assert!(entries(
        &xml.replace("/team@domain", "https://else.example/"),
        &base,
        false
    )
    .is_err());
    assert!(entries(&xml.replace("200 OK", "403 Forbidden"), &base, true).is_err());
}
