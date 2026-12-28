//! One native scheduler for the open library. No WebView fetch or per-view timer.
pub(crate) mod accounts;
mod dav;
mod transport;
use crate::{
    ai::{jobs::digest, Vault},
    model::{Error, Result},
    store::{ics, ics_engine::Engine, subscriptions as db, valid_id},
    AppState,
};
use rusqlite::OptionalExtension;
use serde_json::{json, Value};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};
use tokio::sync::Mutex;
pub(crate) use transport::strong;
use transport::{Failure, INVALID};
use zeroize::Zeroizing;

static JOBS: Mutex<()> = Mutex::const_new(());
const CREDENTIALS: Failure = ("credentials", 0);

// RFC 2104, fixed 32-byte random key. MAC the normalized URL digest so
// schema 22 can migrate without reading, recovering or guessing any URL.
fn mac(key: &[u8; 32], hash: &str) -> String {
    use sha2::{Digest, Sha256};
    let mut inner = Zeroizing::new([0x36u8; 64]);
    let mut outer = Zeroizing::new([0x5cu8; 64]);
    for (i, b) in key.iter().enumerate() {
        inner[i] ^= b;
        outer[i] ^= b
    }
    let data = Sha256::new()
        .chain_update(*inner)
        .chain_update(hash.as_bytes())
        .finalize();
    let result = Sha256::new()
        .chain_update(*outer)
        .chain_update(data)
        .finalize();
    result.iter().map(|b| format!("{b:02x}")).collect()
}
fn key(vault: &Vault, create: bool) -> Result<Zeroizing<[u8; 32]>> {
    let entry = vault.entry("fingerprint-v1").map_err(|_| Error::File)?;
    let mut key = Zeroizing::new([0; 32]);
    match entry.get_secret() {
        Ok(bytes) if bytes.len() == 32 => key.copy_from_slice(&Zeroizing::new(bytes)),
        Err(keyring::Error::NoEntry) if create => {
            for chunk in key.chunks_mut(16) {
                chunk.copy_from_slice(uuid::Uuid::new_v4().as_bytes())
            }
            entry.set_secret(&*key).map_err(|_| Error::File)?;
            if entry.get_secret().map_err(|_| Error::File)? != *key {
                return Err(Error::File);
            }
        }
        _ => return Err(Error::File),
    }
    Ok(key)
}
fn link_key(state: &AppState) -> Result<Zeroizing<[u8; 32]>> {
    let k = key(&vault(state)?, true)?;
    let mut store = state.store()?;
    let tx = store.db.transaction()?;
    let hashes = tx
        .prepare("SELECT hash FROM legacy_links")?
        .query_map([], |r| r.get::<_, String>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    for hash in hashes {
        let next = mac(&k, &hash);
        tx.execute(
            "UPDATE ics_subscriptions SET fingerprint=? WHERE fingerprint=?",
            [&next, &hash],
        )?;
        tx.execute(
            "UPDATE calendar_imports SET fingerprint=? WHERE source IS NOT NULL AND fingerprint=?",
            [&next, &hash],
        )?;
    }
    tx.execute("DELETE FROM legacy_links", [])?;
    tx.commit()?;
    Ok(k)
}
// Normalized URLs are ASCII. Split below Credential Manager's blob limit.
fn save(vault: &Vault, handle: &str, url: &str) -> Result<()> {
    valid_id(handle)?;
    for (i, chunk) in url.as_bytes().chunks(2048).enumerate() {
        vault
            .entry(&format!("{handle}.{i}"))
            .and_then(|entry| {
                entry
                    .set_secret(chunk)
                    .map_err(|_| crate::ai::Error::Credentials)
            })
            .map_err(|_| Error::File)?;
    }
    load(vault, handle, &digest(url)).map_err(|_| Error::File)?;
    Ok(())
}
fn load(vault: &Vault, handle: &str, hash: &str) -> std::result::Result<reqwest::Url, Failure> {
    read_url(vault, handle, hash, None)
}
fn read_url(
    vault: &Vault,
    handle: &str,
    hash: &str,
    k: Option<&[u8; 32]>,
) -> std::result::Result<reqwest::Url, Failure> {
    valid_id(handle).map_err(|_| CREDENTIALS)?;
    let mut raw = Zeroizing::new(String::new());
    for i in 0..2 {
        let entry = vault
            .entry(&format!("{handle}.{i}"))
            .map_err(|_| CREDENTIALS)?;
        let part = Zeroizing::new(entry.get_secret().map_err(|_| CREDENTIALS)?);
        raw.push_str(std::str::from_utf8(&part).map_err(|_| CREDENTIALS)?);
        let d = digest(raw.as_bytes());
        if k.map_or_else(|| d.clone(), |k| mac(k, &d)) == hash {
            return transport::normalize(&raw).ok_or(CREDENTIALS);
        }
    }
    Err(CREDENTIALS)
}
fn erase(vault: &Vault, handle: &str) -> Result<()> {
    valid_id(handle)?;
    for i in 0..2 {
        vault
            .set(&format!("{handle}.{i}"), None)
            .map_err(|_| Error::File)?;
    }
    Ok(())
}
fn vault(state: &AppState) -> Result<Vault> {
    Ok(Vault::scoped(&state.store()?.root, "ICS"))
}
fn collect(state: &AppState) -> Result<()> {
    let handles = {
        let store = state.store()?;
        ics::sweep(&store.db)?;
        let mut stmt=store.db.prepare("SELECT handle FROM ics_credentials c
          WHERE NOT EXISTS(SELECT 1 FROM ics_subscriptions WHERE handle=c.handle)
          AND NOT EXISTS(SELECT 1 FROM calendar_imports WHERE state IN ('parsing','ready','queued') AND json_extract(source,'$.handle')=c.handle)")?;
        let rows = stmt
            .query_map([], |r| r.get::<_, String>(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        rows
    };
    let vault = vault(state)?;
    for handle in handles {
        if erase(&vault, &handle).is_ok() {
            state
                .store()?
                .db
                .execute("DELETE FROM ics_credentials WHERE handle=?", [handle])?;
        }
    }
    Ok(())
}

pub async fn stage(
    state: &AppState,
    ws: &str,
    id: &str,
    raw: &str,
    zone: &str,
    target: Option<&str>,
) -> Result<Value> {
    let url = transport::normalize(raw).ok_or(Error::Invalid)?;
    let _guard = JOBS.lock().await;
    let key = link_key(state)?;
    let status = db::stage(
        &mut state.store()?.db,
        ws,
        id,
        zone,
        target,
        &mac(&key, &digest(url.as_str())),
    )?;
    let input = db::job(&state.store()?.db, ws, id, "parsing")?;
    if let Some(job) = input {
        let handle = job.source["handle"]
            .as_str()
            .ok_or(Error::Invalid)?
            .to_owned();
        let store = vault(state)?;
        if tauri::async_runtime::spawn_blocking(move || save(&store, &handle, url.as_str()))
            .await
            .map_err(|_| Error::File)?
            .is_err()
        {
            return db::fail(&state.store()?.db, ws, id, "credentials");
        }
    }
    Ok(status)
}

async fn parse(body: String, zone: String) -> std::result::Result<Value, Failure> {
    tauri::async_runtime::spawn_blocking(move || Engine::new()?.parse(&body, &zone, true))
        .await
        .map_err(|_| INVALID)?
        .map_err(|_| INVALID)
}
async fn url(
    state: &AppState,
    handle: &str,
    hash: &str,
) -> std::result::Result<reqwest::Url, Failure> {
    let store = vault(state).map_err(|_| CREDENTIALS)?;
    let handle = handle.to_owned();
    let hash = hash.to_owned();
    tauri::async_runtime::spawn_blocking(move || {
        let k = key(&store, false).map_err(|_| CREDENTIALS)?;
        read_url(&store, &handle, &hash, Some(&k))
    })
    .await
    .map_err(|_| CREDENTIALS)?
}
async fn preview(
    state: &AppState,
    ws: &str,
    id: &str,
    job: &mut db::Job,
) -> std::result::Result<Value, Failure> {
    let secret = url(
        state,
        job.source["handle"].as_str().ok_or(CREDENTIALS)?,
        &job.fingerprint,
    )
    .await?;
    let response = transport::get(secret, None, None, || {
        state.store().is_ok_and(|s| {
            db::job(&s.db, ws, id, "parsing").is_ok_and(|pending| {
                pending.is_some_and(|j| j.source["handle"] == job.source["handle"])
            })
        })
    })
    .await?;
    job.source["etag"] = json!(response.etag);
    job.source["modified"] = json!(response.modified);
    parse(response.body.ok_or(INVALID)?, job.zone.clone()).await
}
pub async fn advance(state: &AppState, ws: &str, id: &str, publish: bool) -> Result<Value> {
    let _guard = JOBS.lock().await;
    link_key(state)?;
    let input = db::job(
        &state.store()?.db,
        ws,
        id,
        if publish { "queued" } else { "parsing" },
    )?;
    let Some(mut job) = input else {
        return ics::status(&state.store()?.db, ws, Some(id));
    };
    if !publish {
        return match preview(state, ws, id, &mut job).await {
            Ok(doc) => db::ready(&mut state.store()?.db, ws, id, &job, doc),
            Err((code, _)) => db::fail(&state.store()?.db, ws, id, code),
        };
    }
    let published = async {
        url(
            state,
            job.source["handle"].as_str().ok_or(Error::Invalid)?,
            &job.fingerprint,
        )
        .await
        .map_err(|_| Error::File)?;
        let raw = job.document.take().ok_or(Error::Invalid)?;
        for attempt in 0..2 {
            let slots = {
                let store = state.store()?;
                if !db::job(&store.db, ws, id, "queued")?.is_some_and(|j| j.source == job.source) {
                    return ics::status(&store.db, ws, Some(id));
                }
                db::capture(&store.db, job.source["target"].as_str())?
            };
            let bytes = raw.clone();
            let snapshot = tauri::async_runtime::spawn_blocking(move || {
                db::prepare(
                    serde_json::from_str(&bytes).map_err(|_| Error::Invalid)?,
                    slots,
                )
            })
            .await
            .map_err(|_| Error::Database)??;
            match db::publish(&mut state.store()?.db, ws, id, &job, snapshot) {
                Err(Error::Conflict) if attempt == 0 => continue,
                result => return result,
            }
        }
        Err(Error::Conflict)
    }
    .await;
    match published {
        Ok(status) => Ok(status),
        Err(error) => {
            let code = match error {
                Error::Conflict | Error::Database => "local",
                Error::Missing => "conflict",
                Error::File => "credentials",
                _ => "format",
            };
            db::fail(&state.store()?.db, ws, id, code)
        }
    }
}

async fn update(state: &AppState, p: &db::Poll) -> std::result::Result<(), Failure> {
    let secret = url(state, &p.handle, &p.fingerprint).await?;
    if !db::current(&state.store().map_err(|_| LOCAL)?.db, p).map_err(|_| LOCAL)? {
        return Err(transport::STALE);
    }
    let res = transport::get(secret, p.etag.as_deref(), p.modified.as_deref(), || {
        state
            .store()
            .is_ok_and(|s| db::current(&s.db, p).unwrap_or(false))
    })
    .await?;
    let doc = match res.body {
        Some(body) => Some(parse(body, p.zone.clone()).await?),
        None => None,
    };
    for attempt in 0..2 {
        let slots = {
            let store = state.store().map_err(|_| LOCAL)?;
            if !db::current(&store.db, p).map_err(|_| LOCAL)? {
                return Err(transport::STALE);
            }
            db::capture(&store.db, Some(&p.cal)).map_err(|_| LOCAL)?
        };
        let snapshot = if let Some(doc) = doc.clone() {
            Some(
                tauri::async_runtime::spawn_blocking(move || db::prepare(doc, slots))
                    .await
                    .map_err(|_| LOCAL)?
                    .map_err(|_| INVALID)?,
            )
        } else {
            None
        };
        match db::success(
            &mut state.store().map_err(|_| LOCAL)?.db,
            p,
            snapshot,
            res.etag.as_deref(),
            res.modified.as_deref(),
        ) {
            Ok(()) => return Ok(()),
            Err(Error::Conflict) if attempt == 0 => continue,
            Err(_) => return Err(LOCAL),
        }
    }
    Err(LOCAL)
}
const LOCAL: Failure = ("local", 0);

async fn tick(app: &AppHandle) -> Result<()> {
    let state = app.state::<AppState>();
    if state
        .store()?
        .db
        .query_row("SELECT EXISTS(SELECT 1 FROM legacy_links)", [], |r| {
            r.get::<_, bool>(0)
        })?
    {
        let _guard = JOBS.lock().await;
        link_key(&state)?;
    }
    let queued: Option<(String, String)> = state
        .store()?
        .db
        .query_row(
            "SELECT workspace,id FROM calendar_imports
         WHERE source IS NOT NULL AND state='queued' ORDER BY rowid LIMIT 1",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    if let Some((ws, id)) = queued {
        if advance(&state, &ws, &id, true).await.is_ok() {
            let _ = app.emit("plumb-calendars", ());
        }
    }
    let guard = JOBS.lock().await;
    let handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || collect(&handle.state::<AppState>()))
        .await
        .map_err(|_| Error::File)??;
    let poll = db::due(&state.store()?.db)?;
    drop(guard);
    if let Some(poll) = poll {
        if let Err((code, retry)) = update(&state, &poll).await {
            if code != "stale" {
                db::failure(&state.store()?.db, &poll, code, retry)?;
            }
        }
        let _ = app.emit("plumb-calendars", ());
    }
    Ok(())
}
pub fn start(app: AppHandle) {
    // One lane per supported provider, plus the independent feed lane.
    // Each serial lane rotates calendars and windows, even after errors.
    for provider in ["YANDEX", "CALDAV"] {
        let handle = app.clone();
        tauri::async_runtime::spawn(async move {
            loop {
                let worked = accounts::tick(&handle, provider).await.unwrap_or(false);
                tokio::time::sleep(Duration::from_secs(if worked { 1 } else { 5 })).await;
            }
        });
    }
    tauri::async_runtime::spawn(async move {
        loop {
            tokio::time::sleep(Duration::from_secs(5)).await;
            let _ = tick(&app).await;
        }
    });
}

#[cfg(all(test, any(windows, target_os = "macos")))]
#[test]
fn isolated_subscription_credentials() {
    let _guard = crate::ai::VAULT_TEST.blocking_lock();
    let dir = tempfile::tempdir().unwrap();
    let store = Vault::scoped(dir.path(), "ICS");
    let other = Vault::scoped(&dir.path().join("other"), "ICS");
    let a = uuid::Uuid::new_v4().to_string();
    let b = uuid::Uuid::new_v4().to_string();
    struct Cleanup<'a>(&'a Vault, &'a str, &'a str);
    impl Drop for Cleanup<'_> {
        fn drop(&mut self) {
            let _ = erase(self.0, self.1);
            let _ = erase(self.0, self.2);
        }
    }
    let _cleanup = Cleanup(&store, &a, &b);
    let first = format!("https://example.test/{}", "s".repeat(1450));
    let second = "https://example.test/other";
    save(&store, &a, &first).unwrap();
    save(&store, &b, second).unwrap();
    let fresh = Vault::scoped(dir.path(), "ICS");
    assert!(load(&fresh, &a, &digest(&first)).is_ok());
    assert!(load(&other, &a, &digest(&first)).is_err());
    assert!(load(&fresh, &b, &digest(&first)).is_err());
    erase(&store, &a).unwrap();
    assert!(load(&fresh, &a, &digest(&first)).is_err());
    assert!(load(&fresh, &b, &digest(second)).is_ok());
    erase(&fresh, &b).unwrap();
}

#[cfg(all(test, any(windows, target_os = "macos")))]
mod wire;

#[test]
fn hmac_matches_rfc4231() {
    let mut key = [0u8; 32];
    key[..20].fill(0x0b);
    assert_eq!(
        mac(&key, "Hi There"),
        "b0344c61d8db38535ca8afceaf0bf12b881dc200c9833da726e9376c2e32cff7"
    );
}
