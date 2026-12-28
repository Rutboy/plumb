//! Same-origin DAV discovery and authoritative calendar-query responses.
use super::transport::{self, Failure, Read, INVALID};
use crate::ai::jobs::digest;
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

// Depth zero has exactly one target. A propstat describes a property, not
// the resource. Do not infer a withdrawal from a mixed or partial response.
fn collection_denied(xml: &str, url: &Url) -> Result<bool> {
    let doc = document(xml)?;
    let root = doc.root_element();
    let response = only(root, "response")?;
    let unexpected = |node: Node, names: &[&str]| {
        node.children().any(|n| {
            !(n.is_comment()
                || n.is_text() && n.text().unwrap_or("").trim().is_empty()
                || names.iter().any(|name| n.has_tag_name((D, *name))))
        })
    };
    if unexpected(root, &["response"])
        || unexpected(response, &["href", "status", "responsedescription"])
        || identity(&resolve(&scalar(only(response, "href")?)?, url)?)? != identity(url)?
    {
        return Ok(false);
    }
    let raw = scalar(only(response, "status")?)?;
    let mut parts = raw.split_ascii_whitespace();
    Ok(!raw.contains(['\r', '\n'])
        && matches!(parts.next(), Some("HTTP/1.1" | "HTTP/1.0" | "HTTP/2"))
        && matches!(parts.next(), Some("401" | "403" | "404" | "410")))
}

fn multi(xml: &str, report: bool, mut visit: impl FnMut(&str, Props) -> Result<()>) -> Result<()> {
    let doc = document(xml)?;
    let root = doc.root_element();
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
                    if matches!(code, 401 | 403) {
                        return Err(("access", 0));
                    }
                    return Err(INVALID);
                }
                if props.insert(key, p).is_some() {
                    return Err(INVALID);
                }
            }
        }
        visit(&href, props)?;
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
    multi(xml, true, |raw, p| {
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
    pub(super) source: String,
    pub(super) calendars: Vec<Collection>,
}
struct Entry {
    url: Url,
    principal: Option<Url>,
    home: Option<Url>,
    calendar: Option<Collection>,
}
fn entries(xml: &str, base: &Url, list: bool) -> Result<Vec<Entry>> {
    let mut entries = Vec::new();
    let mut seen = HashSet::new();
    let mut home_verified = false;
    multi(xml, false, |raw, p| {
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
            let kind = kind.ok_or(INVALID)?;
            let home = path(base)?;
            let entry = path(&url)?;
            if entry == home {
                if !kind.children().any(|n| n.has_tag_name((D, "collection"))) {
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
impl Session<'_> {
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
        if uid.is_empty() || uid.len() > 1024 || uid.chars().any(char::is_control) {
            return Err(INVALID);
        }
        let text = uid
            .replace('&', "&amp;")
            .replace('<', "&lt;")
            .replace('>', "&gt;");
        let body = format!(
            r#"<c:calendar-query xmlns:d="DAV:" xmlns:c="{C}"><d:prop><d:getetag/></d:prop><c:filter><c:comp-filter name="VCALENDAR"><c:comp-filter name="VEVENT"><c:prop-filter name="UID"><c:text-match collation="i;octet">{text}</c:text-match></c:prop-filter></c:comp-filter></c:comp-filter></c:filter></c:calendar-query>"#
        );
        let xml = self
            .write_properties(&cal.url, Read::Report(self.auth, body))
            .await?;
        let mut found = None;
        multi(&xml, true, |raw, p| {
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
        multi(&xml, false, |raw, p| {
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
        let Ok(root) = self.base.join("/") else {
            return false;
        };
        matches!(self.one(&root).await, Err(("unauthorized", _)))
    }
    async fn confirm_denial(&self, url: &Url) -> Result<bool> {
        let probe = r#"<d:propfind xmlns:d="DAV:"><d:prop><d:resourcetype/></d:prop></d:propfind>"#;
        match transport::send(
            url,
            Read::Properties(self.auth, false, probe.to_owned()),
            self.current,
        )
        .await
        {
            Err(("access" | "missing", _)) => Ok(true),
            Err(other) => Err(other),
            Ok(res) => Ok(res
                .body
                .is_some_and(|body| collection_denied(&body, url).unwrap_or(false))),
        }
    }
    pub(super) async fn discover(&self, previous: Option<&str>) -> Result<Discovery> {
        let root = self.base.join("/").map_err(|_| UNSAFE)?;
        let mut result = self.one(self.base).await;
        // A direct collection has no parent listing. Only treat a repeated
        // denial of that exact bound resource as an empty catalog.
        if let Some(source) = previous {
            if matches!(result, Err(("access" | "missing", _)))
                && digest(json!([self.login, identity(self.base)?]).to_string()) == source
                && self.confirm_denial(self.base).await?
            {
                return Ok(Discovery {
                    source: source.to_owned(),
                    complete: true,
                    calendars: vec![],
                });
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
            if matches!(self.one(&root).await, Err(("unauthorized", _))) {
                return Err(("revoked", 0));
            }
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
                source: digest(json!([self.login, cal.id]).to_string()),
                calendars: vec![cal],
            });
        };
        let listing = self.properties(&home, true).await?;
        let home_key = identity(&home)?;
        let complete = listing
            .iter()
            .any(|e| identity(&e.url).as_ref() == Ok(&home_key));
        let mut calendars: Vec<_> = listing.into_iter().filter_map(|e| e.calendar).collect();
        calendars.sort_by(|a, b| a.name.cmp(&b.name));
        Ok(Discovery {
            source,
            calendars,
            complete,
        })
    }
    pub(super) async fn report(&self, url: &Url, from: &str, to: &str) -> Result<String> {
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
        match transport::send(url, Read::Report(self.auth, body), self.current).await {
            Ok(response) => response.body.ok_or(INVALID),
            // A REPORT may be forbidden even when a collection is readable.
            // Verify loss locally to this collection, never revoke its siblings.
            Err(e @ ("access" | "missing", _)) => {
                if self.confirm_denial(url).await? {
                    Err(("denied", 0))
                } else {
                    Err(e)
                }
            }
            Err(e @ ("unauthorized", _)) => {
                let root = self.base.join("/").map_err(|_| UNSAFE)?;
                match self.one(&root).await {
                    Err(("unauthorized", _)) => Err(("revoked", 0)),
                    Err(("retry", delay)) => Err(("retry", delay)),
                    _ => Err(e),
                }
            }
            Err(e) => Err(e),
        }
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
