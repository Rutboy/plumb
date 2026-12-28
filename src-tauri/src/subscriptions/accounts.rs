use super::{
    dav,
    transport::{Failure, INVALID, STALE},
    CREDENTIALS, LOCAL,
};
use crate::{
    ai::{jobs::digest, Vault},
    model::{Error, Result},
    store::{caldav as db, ics_engine::Engine, valid_id},
    AppState,
};
use base64::{engine::general_purpose::STANDARD, Engine as _};
use rusqlite::OptionalExtension;
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet},
    time::Duration,
};
use tauri::{Emitter, Manager};
use zeroize::Zeroizing;
mod writer;
type Outcome<T> = std::result::Result<T, Failure>;
const YANDEX: &str = "https://caldav.yandex.ru/";
static SECRETS: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
static YANDEX_CONNECT: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
static GENERIC_CONNECT: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum Request {
    Settings,
    Write {
        intent: Box<db::writes::Intent>,
    },
    Receipt {
        intent: Box<db::writes::Intent>,
    },
    Range {
        from: String,
        to: String,
    },
    Connect {
        provider: String,
        login: String,
        password: String,
        server: Option<String>,
        revision: Option<String>,
    },
    Select {
        provider: String,
        revision: String,
        calendar: String,
        selected: bool,
    },
    Disconnect {
        provider: String,
        revision: String,
    },
}
#[derive(serde::Serialize, Deserialize)]
struct Secret {
    provider: String,
    server: String,
    login: String,
    password: String,
}
impl Drop for Secret {
    fn drop(&mut self) {
        zeroize::Zeroize::zeroize(&mut self.password)
    }
}
impl Secret {
    fn url(&self) -> Outcome<reqwest::Url> {
        if !matches!(self.provider.as_str(), "YANDEX" | "CALDAV")
            || (self.provider == "YANDEX" && self.server != YANDEX)
            || self.login.is_empty()
            || self.login.len() > 1280
            || self.login.contains(':')
            || self.login.chars().any(char::is_control)
            || self.password.is_empty()
            || self.password.len() > 4096
            || self.password.chars().any(char::is_control)
        {
            return Err(("unsafe", 0));
        }
        dav::server(&self.server)
    }
    fn auth(&self) -> Zeroizing<String> {
        let raw = Zeroizing::new(format!("{}:{}", self.login, self.password));
        let mut value = Zeroizing::new("Basic ".to_owned());
        STANDARD.encode_string(raw.as_bytes(), &mut value);
        value
    }
    fn reflected_value(&self, value: &Value) -> bool {
        match value {
            Value::String(s) => self.reflected(s),
            Value::Array(a) => a.iter().any(|v| self.reflected_value(v)),
            Value::Object(o) => o.values().any(|v| self.reflected_value(v)),
            _ => false,
        }
    }
    fn reflected(&self, s: &str) -> bool {
        let auth = self.auth();
        s.contains(&auth[6..]) || s.contains(&self.password)
    }
}
fn vault(state: &AppState) -> Result<Vault> {
    Ok(Vault::scoped(&state.store()?.root, "CalDAV"))
}
// Register before writing. A fresh random handle becomes reachable only after
// read-back and the account transaction. Old and interrupted handles are swept.
fn write(vault: &Vault, handle: &str, secret: &Secret) -> Result<()> {
    valid_id(handle)?;
    let body = Zeroizing::new(serde_json::to_vec(secret).map_err(|_| Error::Invalid)?);
    if body.len() > 8192 {
        return Err(Error::Invalid);
    }
    // Keep ordinary connections within a single native credential. Windows
    // can run out of aggregate storage even below the per-entry size limit.
    if body.len() <= 2048 {
        vault
            .entry(handle)
            .map_err(|_| Error::File)?
            .set_secret(&body)
            .map_err(|_| Error::File)?;
        read(vault, handle)?;
        return Ok(());
    }
    for (i, chunk) in body.chunks(2048).enumerate() {
        vault
            .entry(&format!("{handle}.{i}"))
            .map_err(|_| Error::File)?
            .set_secret(chunk)
            .map_err(|_| Error::File)?;
    }
    vault
        .entry(handle)
        .map_err(|_| Error::File)?
        .set_secret(digest(&*body).as_bytes())
        .map_err(|_| Error::File)?;
    read(vault, handle)?;
    Ok(())
}
fn read(vault: &Vault, handle: &str) -> Result<Secret> {
    valid_id(handle)?;
    let record = Zeroizing::new(
        vault
            .entry(handle)
            .map_err(|_| Error::File)?
            .get_secret()
            .map_err(|e| {
                if matches!(e, keyring::Error::NoEntry) {
                    Error::Missing
                } else {
                    Error::File
                }
            })?,
    );
    if record.first() == Some(&b'{') {
        return serde_json::from_slice(&record).map_err(|_| Error::File);
    }
    let hash = std::str::from_utf8(&record).map_err(|_| Error::File)?;
    let mut body = Zeroizing::new(Vec::new());
    for i in 0..4 {
        let bytes = Zeroizing::new(
            vault
                .entry(&format!("{handle}.{i}"))
                .map_err(|_| Error::File)?
                .get_secret()
                .map_err(|_| Error::File)?,
        );
        body.extend_from_slice(&bytes);
        if digest(&*body) == hash {
            return serde_json::from_slice(&body).map_err(|_| Error::File);
        }
    }
    Err(Error::File)
}
fn erase(vault: &Vault, handle: &str) -> Result<()> {
    valid_id(handle)?;
    vault.set(handle, None).map_err(|_| Error::File)?;
    for i in 0..4 {
        vault
            .set(&format!("{handle}.{i}"), None)
            .map_err(|_| Error::File)?
    }
    Ok(())
}
fn collect(state: &AppState) -> Result<()> {
    let handles=state.store()?.db.prepare("SELECT handle FROM dav_credentials c WHERE NOT EXISTS(SELECT 1 FROM dav_accounts a WHERE a.handle=c.handle)")?.query_map([],|r|r.get::<_,String>(0))?.collect::<rusqlite::Result<Vec<_>>>()?;
    let vault = vault(state)?;
    for h in handles {
        if erase(&vault, &h).is_ok() {
            state
                .store()?
                .db
                .execute("DELETE FROM dav_credentials WHERE handle=?", [h])?;
        }
    }
    Ok(())
}
// Full locators live only in this process. A random vault handle binds the
// map to one verified login. A catalog generation invalidates prior routes.
#[derive(Default)]
pub(crate) struct Routes(std::sync::Mutex<HashMap<String, RouteSet>>);
struct RouteSet {
    handle: String,
    generation: i64,
    urls: HashMap<String, reqwest::Url>,
}
impl Routes {
    fn remember(&self, provider: &str, handle: &str, generation: i64, discovery: dav::Discovery) {
        let urls = discovery
            .calendars
            .into_iter()
            .map(|c| (c.id, c.url))
            .collect();
        if let Ok(mut cache) = self.0.lock() {
            cache.insert(
                provider.to_owned(),
                RouteSet {
                    handle: handle.to_owned(),
                    generation,
                    urls,
                },
            );
        }
    }
    fn lookup(&self, provider: &str, p: &db::Poll) -> Option<reqwest::Url> {
        let cache = self.0.lock().ok()?;
        let set = cache.get(provider)?;
        if set.handle != p.handle || set.generation != p.catalog_generation {
            return None;
        }
        set.urls.get(&p.collection).cloned()
    }
    fn forget(&self, provider: &str) {
        if let Ok(mut cache) = self.0.lock() {
            cache.remove(provider);
        }
    }
}
fn catalog(discovery: &dav::Discovery, secret: &Secret) -> Outcome<Vec<db::Calendar>> {
    let mut engine = None;
    discovery
        .calendars
        .iter()
        .map(|c| {
            if secret.reflected(&c.name) {
                return Err(INVALID);
            }
            let mut capabilities = c.capabilities.clone();
            if let Some(raw) = &c.timezone {
                let parser = engine.get_or_insert_with(|| Engine::new().ok());
                if let Some(zone) = parser
                    .as_ref()
                    .and_then(|js| js.calendar_timezone(raw))
                    .filter(|v| !secret.reflected_value(v))
                {
                    capabilities["timezone"] = zone;
                }
            }
            Ok(db::Calendar {
                key: c.id.clone(),
                name: c.name.clone(),
                primary: false,
                capabilities,
            })
        })
        .collect()
}
async fn connect(state: &AppState, ws: &str, secret: Secret, rev: Option<&str>) -> Outcome<()> {
    let lane = if secret.provider == "YANDEX" {
        &YANDEX_CONNECT
    } else {
        &GENERIC_CONNECT
    };
    let _permit = lane.try_lock().map_err(|_| LOCAL)?;
    let base = secret.url()?;
    let epoch = epoch(state)?;
    let auth = secret.auth();
    let current = || {
        self::epoch(state) == Ok(epoch.clone())
            && state.store().is_ok_and(|s| {
                db::revision(&s.db, &secret.provider).is_ok_and(|v| v.as_deref() == rev)
            })
    };
    let session = dav::Session {
        base: &base,
        auth: &auth,
        login: &secret.login,
        current: &current,
    };
    let discovery = tokio::time::timeout(Duration::from_secs(45), session.discover(None))
        .await
        .map_err(|_| ("timeout", 0))??;
    if discovery.calendars.is_empty() && rev.is_none() {
        return Err(("empty", 0));
    }
    let calendars = catalog(&discovery, &secret)?;
    let _guard = SECRETS.lock().await;
    if !current() {
        return Err(STALE);
    }
    let handle = uuid::Uuid::new_v4().to_string();
    state
        .store()
        .map_err(|_| LOCAL)?
        .db
        .execute("INSERT INTO dav_credentials VALUES(?)", [&handle])
        .map_err(|_| LOCAL)?;
    let result = write(&vault(state).map_err(|_| CREDENTIALS)?, &handle, &secret)
        .map_err(|_| CREDENTIALS)
        .and_then(|_| {
            let mut s = state.store().map_err(|_| LOCAL)?;
            if db::epoch(&s.db).map_err(|_| LOCAL)? != epoch {
                return Err(STALE);
            }
            db::connect(
                &mut s.db,
                ws,
                db::Account {
                    complete: discovery.complete,
                    provider: &secret.provider,
                    login: &secret.login,
                    origin: &base.origin().ascii_serialization(),
                    identity: &discovery.source,
                    handle: &handle,
                    revision: rev,
                },
                &calendars,
            )
            .map_err(|_| LOCAL)?;
            if let Some(bound) = db::account(&s.db, &secret.provider).map_err(|_| LOCAL)? {
                state.calendar_routes.remember(
                    &secret.provider,
                    &handle,
                    bound.generation,
                    discovery,
                );
            }
            Ok(())
        });
    let _ = collect(state);
    result
}
fn epoch(state: &AppState) -> Outcome<String> {
    db::epoch(&state.store().map_err(|_| LOCAL)?.db).map_err(|_| LOCAL)
}
pub async fn command(
    state: &AppState,
    app: &tauri::AppHandle,
    ws: &str,
    request: Request,
) -> Result<Value> {
    valid_id(ws)?;
    match request {
        Request::Write { intent } => {
            let result = writer::submit(state, ws, &intent).await?;
            let _ = app.emit("plumb-calendars", ());
            return Ok(result);
        }
        Request::Receipt { intent } => {
            return db::writes::receipt(&mut state.store()?.db, ws, &intent)
        }
        Request::Settings => return db::settings(&state.store()?.db),
        Request::Range { from, to } => {
            return Ok(json!(db::range(&state.store()?.db, ws, &from, &to)?))
        }
        Request::Connect {
            provider,
            login,
            password,
            server,
            revision,
        } => {
            let server = match (provider.as_str(), server) {
                ("YANDEX", None) => YANDEX.to_owned(),
                ("CALDAV", Some(url)) => {
                    let old=state.store()?.db.query_row("SELECT handle FROM dav_accounts WHERE provider='CALDAV' AND active AND revision=? AND origin=? AND handle IS NOT NULL",rusqlite::params![revision,url.trim()],|r|r.get::<_,String>(0)).optional()?;
                    if let Some(h) = old {
                        read(&vault(state)?, &h)?.server.clone()
                    } else {
                        url.trim().to_owned()
                    }
                }
                _ => return Err(Error::Invalid),
            };
            if let Err((code, _)) = connect(
                state,
                ws,
                Secret {
                    provider,
                    server,
                    login: login.trim().to_owned(),
                    password,
                },
                revision.as_deref(),
            )
            .await
            {
                return Ok(json!({"problem":code}));
            }
        }
        Request::Select {
            provider,
            revision,
            calendar,
            selected,
        } => db::change(
            &mut state.store()?.db,
            &provider,
            &revision,
            Some((&calendar, selected, ws)),
        )?,
        Request::Disconnect { provider, revision } => {
            let _guard = SECRETS.lock().await;
            db::change(&mut state.store()?.db, &provider, &revision, None)?;
            state.calendar_routes.forget(&provider);
            collect(state)?;
        }
    }
    let _ = app.emit("plumb-calendars", ());
    db::settings(&state.store()?.db)
}

#[cfg(test)]
fn parse(
    xml: &str,
    url: &reqwest::Url,
    from: &str,
    to: &str,
    secret: &Secret,
) -> Outcome<Vec<db::Item>> {
    parse_resources(dav::resources(xml, url)?, from, to, secret)
}
fn parse_resources(
    resources: Vec<dav::Resource>,
    from: &str,
    to: &str,
    secret: &Secret,
) -> Outcome<Vec<db::Item>> {
    let engine = Engine::new().map_err(|_| INVALID)?;
    let mut seen = HashSet::new();
    let mut count = 0;
    let mut size = 0;
    resources
        .into_iter()
        .map(|r| {
            let (uid, rows) = engine
                .report(&r.text, from, to, &secret.login)
                .map_err(|_| INVALID)?;
            count += rows.len();
            size += serde_json::to_vec(&rows).map_err(|_| INVALID)?.len();
            if count > 10_000
                || size > 64 * 1024 * 1024
                || !seen.insert(uid.clone())
                || secret.reflected(&uid)
                || r.etag.as_deref().is_some_and(|s| secret.reflected(s))
                || rows.iter().any(|row| {
                    [
                        &row["title"],
                        &row["details"],
                        &row["sourceTime"]["tzid"],
                        &row["sourceTime"]["timezones"],
                    ]
                    .iter()
                    .any(|v| secret.reflected_value(v))
                })
            {
                return Err(INVALID);
            }
            Ok(db::Item {
                uid,
                rows,
                href: r.href,
                etag: r.etag,
                hash: digest(r.text),
            })
        })
        .collect()
}
fn credentials(state: &AppState, provider: &str, handle: &str) -> Outcome<Secret> {
    let secret = read(&vault(state).map_err(|_| CREDENTIALS)?, handle).map_err(|e| match e {
        Error::Missing => CREDENTIALS,
        _ => ("vault", 0),
    })?;
    if secret.provider != provider {
        return Err(CREDENTIALS);
    }
    Ok(secret)
}

async fn discover(state: &AppState, provider: &str, job: &db::CatalogJob) -> Outcome<()> {
    let secret = credentials(state, provider, &job.handle)?;
    let base = secret.url()?;
    let auth = secret.auth();
    let current = || {
        state
            .store()
            .is_ok_and(|s| db::catalog_current(&s.db, job).unwrap_or(false))
    };
    let session = dav::Session {
        base: &base,
        auth: &auth,
        login: &secret.login,
        current: &current,
    };
    let discovery = session.discover(Some(&job.identity)).await?;
    if discovery.source != job.identity {
        return Err(("identity", 0));
    }
    let (discovery, calendars) = tauri::async_runtime::spawn_blocking(move || {
        catalog(&discovery, &secret).map(|calendars| (discovery, calendars))
    })
    .await
    .map_err(|_| LOCAL)??;
    let mut s = state.store().map_err(|_| LOCAL)?;
    db::refresh(
        &mut s.db,
        job,
        &calendars,
        discovery.complete,
        discovery.denied.as_deref(),
    )
    .map_err(|e| {
        if matches!(e, Error::Invalid) {
            INVALID
        } else if matches!(e, Error::Conflict) {
            STALE
        } else {
            LOCAL
        }
    })?;
    state
        .calendar_routes
        .remember(provider, &job.handle, job.generation + 1, discovery);
    Ok(())
}

async fn sync(state: &AppState, provider: &str, p: &db::Poll) -> Outcome<()> {
    let url = state.calendar_routes.lookup(provider, p).ok_or(STALE)?;
    let secret = credentials(state, provider, &p.handle)?;
    let base = secret.url()?;
    if base.origin() != url.origin() {
        return Err(("unsafe", 0));
    }
    let current = || {
        state
            .store()
            .is_ok_and(|s| db::current(&s.db, p).unwrap_or(false))
    };
    let auth = secret.auth();
    let session = dav::Session {
        base: &base,
        login: &secret.login,
        auth: &auth,
        current: &current,
    };
    let resources = session.report(&url, &p.from, &p.to).await?;
    let (from, to) = (p.from.clone(), p.to.clone());
    let items = tauri::async_runtime::spawn_blocking(move || {
        parse_resources(resources, &from, &to, &secret)
    })
    .await
    .map_err(|_| LOCAL)??;
    if !current() {
        return Err(STALE);
    }
    db::publish(&mut state.store().map_err(|_| LOCAL)?.db, p, items).map_err(|_| LOCAL)
}

// One scheduler iteration and one publication boundary. Publish a verified
// inventory before choosing REPORT work, including when every calendar vanished.
async fn step(state: &AppState, provider: &str) -> Result<bool> {
    let Some(job) = db::account(&state.store()?.db, provider)? else {
        return Ok(false);
    };
    let poll = db::due(&state.store()?.db, provider)?;
    let deadline = Duration::from_secs(45);
    if job.due
        || poll
            .as_ref()
            .is_some_and(|p| state.calendar_routes.lookup(provider, p).is_none())
    {
        let result = tokio::time::timeout(deadline, discover(state, provider, &job))
            .await
            .unwrap_or(Err(("timeout", 0)));
        if let Err((problem, retry)) = result {
            if problem == "stale" {
                return Ok(false);
            }
            db::catalog_failure(&mut state.store()?.db, &job, problem, retry)?;
        }
        return Ok(true);
    }
    let Some(p) = poll else { return Ok(false) };
    let result = tokio::time::timeout(deadline, sync(state, provider, &p))
        .await
        .unwrap_or(Err(("timeout", 0)));
    if let Err((problem, retry)) = result {
        if problem == "stale" {
            return Ok(false);
        }
        db::failure(&mut state.store()?.db, &p, problem, retry)?;
    }
    Ok(true)
}

pub(super) async fn tick(app: &tauri::AppHandle, provider: &str) -> Result<bool> {
    let state = app.state::<AppState>();
    if provider == "YANDEX" {
        let _guard = SECRETS.lock().await;
        collect(&state)?;
        writer::cleanup(&state)?;
    }
    let recovery = db::writes::recovery(&mut state.store()?.db, provider)?;
    let checked = recovery.is_some();
    if let Some(job) = recovery {
        writer::run(&state, job, None).await?;
    }
    let changed = step(&state, provider).await? || checked;
    if changed {
        let _ = app.emit("plumb-calendars", ());
    }
    Ok(changed)
}
#[cfg(test)]
mod tests;
