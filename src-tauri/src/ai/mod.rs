//! Native-only credentials, selection and request lifetime. No provider URLs in IPC.
pub mod chat;
#[cfg(windows)]
mod windows_credentials;
#[cfg(windows)]
pub(crate) use windows_credentials::Entry as VaultEntry;
#[cfg(not(windows))]
pub(crate) type VaultEntry = keyring::Entry;
mod decode;

/// Reuse the local streaming decoder without producing a recording or AI job.
pub(crate) fn valid_m4a(file: std::fs::File, cancelled: impl Fn() -> bool) -> bool {
    let start = std::time::Instant::now();
    matches!(
        decode::decode_checked(
            Box::new(file),
            false,
            Some("m4a"),
            || {
                if cancelled() || start.elapsed().as_secs() > 120 {
                    return Err(Error::Cancelled);
                }
                Ok(())
            },
            |_| Ok(())
        ),
        Ok(true)
    )
}
pub mod jobs;
mod response;
pub mod speech;
mod speech_model;
mod speech_settings;
#[cfg(test)]
mod tests;
mod transport;

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    path::Path,
    sync::{Arc, Mutex},
    time::Duration,
};
use tauri::{ipc::Channel, State, WebviewWindow};
use tokio::sync::oneshot;
use uuid::Uuid;
use zeroize::Zeroizing;

#[derive(Clone, Copy, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum Error {
    WebUnavailable,
    WebLimit,
    Media,
    Storage,
    Auth,
    PaymentRequired,
    RateLimit,
    Unavailable,
    Timeout,
    ModelUnavailable,
    NoAudio,
    NoSpeech,
    ContextLimit,
    OutputLimit,
    InvalidRequest,
    InvalidResponse,
    ProviderRequired,
    ProviderKeyRequired,
    Credentials,
    Cancelled,
    Busy,
    Changed,
}
type Result<T> = std::result::Result<T, Error>;

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "UPPERCASE")]
pub(crate) enum Provider {
    OpenAI,
    OpenRouter,
}

impl Provider {
    fn account(self) -> &'static str {
        match self {
            Self::OpenAI => "OPENAI",
            Self::OpenRouter => "OPENROUTER",
        }
    }
}

fn valid_key(key: &str) -> bool {
    !key.is_empty() && key.len() <= 1200 && key.bytes().all(|b| b.is_ascii_graphic())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    provider: Option<Provider>,
    has_key: bool,
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "camelCase", deny_unknown_fields)]
enum Change {
    Select { provider: Option<Provider> },
    Save { provider: Provider, key: String },
    Delete { provider: Provider },
}

#[cfg(test)]
pub(crate) type CredentialFixture =
    Arc<Mutex<std::collections::BTreeMap<String, Zeroizing<String>>>>;

pub(crate) struct Vault {
    service: String,
    #[cfg(test)]
    pub(crate) fixture: Option<CredentialFixture>,
    #[cfg(test)]
    reject_fixture_write: Option<&'static str>,
}
impl Vault {
    pub(crate) fn scoped(root: &Path, namespace: &str) -> Self {
        let scope = Sha256::digest(root.as_os_str().as_encoded_bytes());
        Self {
            service: format!(
                "Plumb.{}.{}",
                namespace,
                Uuid::from_slice(&scope[..16]).expect("SHA256 prefix")
            ),
            #[cfg(test)]
            fixture: None,
            #[cfg(test)]
            reject_fixture_write: None,
        }
    }
    pub(crate) fn entry(&self, name: &str) -> Result<VaultEntry> {
        if !cfg!(any(windows, target_os = "macos")) {
            return Err(Error::Credentials);
        }
        VaultEntry::new(&self.service, name).map_err(|_| Error::Credentials)
    }
    pub(crate) fn read(&self, name: &str) -> Result<Option<Zeroizing<String>>> {
        #[cfg(test)]
        if let Some(fixture) = &self.fixture {
            return Ok(fixture.lock().unwrap().get(name).cloned());
        }
        match self.entry(name)?.get_password() {
            Ok(s) => Ok(Some(Zeroizing::new(s))),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(_) => Err(Error::Credentials),
        }
    }
    pub(crate) fn set(&self, name: &str, value: Option<&str>) -> Result<()> {
        #[cfg(test)]
        if let Some(fixture) = &self.fixture {
            if self.reject_fixture_write == Some(name) {
                return Err(Error::Credentials);
            }
            let mut rows = fixture.lock().unwrap();
            if let Some(value) = value {
                rows.insert(name.to_owned(), Zeroizing::new(value.to_owned()));
            } else {
                rows.remove(name);
            }
            return Ok(());
        }
        let entry = self.entry(name)?;
        match value {
            Some(s) => entry.set_password(s).map_err(|_| Error::Credentials),
            None => match entry.delete_credential() {
                Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
                Err(_) => Err(Error::Credentials),
            },
        }
    }
    fn selected(&self) -> Result<Option<Provider>> {
        match self.read("selection")?.as_ref().map(|s| s.as_str()) {
            None => Ok(None),
            Some("OPENAI") => Ok(Some(Provider::OpenAI)),
            Some("OPENROUTER") => Ok(Some(Provider::OpenRouter)),
            _ => Err(Error::Credentials),
        }
    }
    fn settings(&self, change: Option<Change>) -> Result<Settings> {
        let mut provider = self.selected()?;
        match change {
            Some(Change::Select { provider: next }) => {
                let has_key = next
                    .map(|p| self.read(p.account()))
                    .transpose()?
                    .flatten()
                    .is_some();
                self.set("selection", next.map(Provider::account))?;
                provider = next;
                return Ok(Settings { provider, has_key });
            }
            Some(Change::Save { provider: p, key }) => {
                let key = Zeroizing::new(key);
                if provider != Some(p) {
                    return Err(Error::Changed);
                }
                let key = key.trim();
                if !valid_key(key) {
                    return Err(Error::InvalidRequest);
                }
                self.set(p.account(), Some(key))?;
                return Ok(Settings {
                    provider,
                    has_key: true,
                });
            }
            Some(Change::Delete { provider: p }) => {
                if provider != Some(p) {
                    return Err(Error::Changed);
                }
                self.set(p.account(), None)?;
                return Ok(Settings {
                    provider,
                    has_key: false,
                });
            }
            None => {}
        }
        let has_key = provider
            .map(|p| self.read(p.account()))
            .transpose()?
            .flatten()
            .is_some();
        Ok(Settings { provider, has_key })
    }
}

async fn run_until_stopped(
    request: impl std::future::Future<Output = Result<()>>,
    stop: oneshot::Receiver<()>,
    deadline: Duration,
) -> Result<()> {
    tokio::select! {
        biased;
        _ = stop => Err(Error::Cancelled),
        result = tokio::time::timeout(deadline, request) => result.unwrap_or(Err(Error::Timeout))
    }
}

struct Active {
    id: Uuid,
    speech: bool,
    cancel: oneshot::Sender<()>,
}
#[cfg(all(test, any(windows, target_os = "macos")))]
pub(crate) static VAULT_TEST: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
struct Connections {
    generation: u64,
    vault: Vault,
    speech: speech_settings::SpeechSettingsStore,
    pending: Option<Uuid>,
    chat_ticket: Option<Uuid>,
    projections: std::collections::HashMap<Uuid, oneshot::Sender<serde_json::Value>>,
    active: Option<Active>,
}
#[derive(Clone)]
pub struct Service(Arc<Mutex<Connections>>);

impl Service {
    // Loopback tests must never consume persistent OS vault entries.
    // The dedicated credentials integration test still uses the real store.
    #[cfg(test)]
    fn fixture(root: &Path) -> Self {
        let service = Self::new(root);
        service.0.lock().unwrap().vault.fixture = Some(Default::default());
        service
    }
    #[cfg(test)]
    pub fn new(root: &Path) -> Self {
        Self::with_resources(root, root)
    }

    pub fn with_resources(root: &Path, resources: &Path) -> Self {
        Self(Arc::new(Mutex::new(Connections {
            generation: 0,
            vault: Vault::scoped(root, "AI"),
            speech: speech_settings::SpeechSettingsStore::new(resources),
            pending: None,
            chat_ticket: None,
            projections: Default::default(),
            active: None,
        })))
    }
    async fn configure(&self, change: Option<Change>) -> Result<Settings> {
        let service = self.clone();
        tokio::task::spawn_blocking(move || {
            let mut state = service.0.lock().map_err(|_| Error::Credentials)?;
            let changed = change.is_some();
            if let Some(change) = change.as_ref() {
                state.before_text_change(change)?;
            }
            if changed {
                state.generation = state.generation.wrapping_add(1);
                state
                    .vault
                    .set("audio-version", Some(&Uuid::new_v4().to_string()))?;
            }
            let settings = state.vault.settings(change)?;
            if changed {
                state.chat_ticket = None;
                state.pending = None;
                if state.active.as_ref().is_some_and(|active| !active.speech) {
                    state.active.take();
                }
            }
            Ok(settings)
        })
        .await
        .map_err(|_| Error::Credentials)?
    }
    // A one-use ticket closes the cancellation race between renderer
    // teardown and delivery of a large editor payload. Changes retire it.
    fn prepare(&self) -> Result<Uuid> {
        let mut state = self.0.lock().map_err(|_| Error::Credentials)?;
        if state.active.is_some() {
            return Err(Error::Busy);
        }
        let id = Uuid::new_v4();
        state.pending = Some(id);
        Ok(id)
    }
    fn cancel(&self, id: Uuid) {
        if let Ok(mut state) = self.0.lock() {
            if state.pending == Some(id) {
                state.pending = None;
            }
            if state.active.as_ref().is_some_and(|a| a.id == id) {
                if let Some(active) = state.active.take() {
                    let _ = active.cancel.send(());
                }
            }
        }
    }
    async fn generate(
        &self,
        operation: Operation,
        send: impl FnMut(&str) -> Result<()>,
    ) -> Result<()> {
        let stop = self.begin(operation.id)?;
        let id = operation.id;
        let request = self.run_editor(operation, send);
        let result = run_until_stopped(request, stop, Duration::from_secs(600)).await;
        self.cancel(id);
        result
    }
    fn begin(&self, id: Uuid) -> Result<oneshot::Receiver<()>> {
        self.begin_operation(id, false)
    }

    fn begin_operation(&self, id: Uuid, speech: bool) -> Result<oneshot::Receiver<()>> {
        let (cancel, stop) = oneshot::channel();
        {
            let mut state = self.0.lock().map_err(|_| Error::Credentials)?;
            if state.active.is_some() {
                return Err(Error::Busy);
            }
            if state.pending != Some(id) {
                return Err(Error::Cancelled);
            }
            state.pending = None;
            state.active = Some(Active { id, speech, cancel });
        }
        Ok(stop)
    }

    async fn credential(&self, id: Uuid) -> Result<(Provider, Zeroizing<String>)> {
        let service = self.clone();
        tokio::task::spawn_blocking(move || {
            let state = service.0.lock().map_err(|_| Error::Credentials)?;
            if state.active.as_ref().map(|a| a.id) != Some(id) {
                return Err(Error::Cancelled);
            }
            let provider = state.vault.selected()?.ok_or(Error::ProviderRequired)?;
            let key = state
                .vault
                .read(provider.account())?
                .ok_or(Error::ProviderKeyRequired)?;
            if !valid_key(&key) {
                return Err(Error::Credentials);
            }
            Ok((provider, key))
        })
        .await
        .map_err(|_| Error::Credentials)?
    }

    async fn run_editor(
        &self,
        operation: Operation,
        send: impl FnMut(&str) -> Result<()>,
    ) -> Result<()> {
        let id = operation.id;
        let (provider, key) = self.credential(id).await?;
        let body = tokio::task::spawn_blocking(move || transport::request(provider, operation))
            .await
            .map_err(|_| Error::InvalidRequest)??;
        transport::stream(provider, &key, body, send, || async {
            let (current, secret) = self.credential(id).await?;
            if current != provider || *secret != *key {
                return Err(Error::Changed);
            }
            Ok(())
        })
        .await
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Operation {
    id: Uuid,
    instruction: String,
    text: String,
}

fn main_window(window: &WebviewWindow) -> Result<()> {
    if window.label() != "main" {
        Err(Error::InvalidRequest)
    } else {
        Ok(())
    }
}

#[tauri::command]
pub async fn ai_prepare(window: WebviewWindow, service: State<'_, Service>) -> Result<Uuid> {
    main_window(&window)?;
    service.prepare()
}

#[tauri::command]
pub async fn ai_settings(window: WebviewWindow, service: State<'_, Service>) -> Result<Settings> {
    main_window(&window)?;
    service.configure(None).await
}

#[tauri::command]
pub async fn ai_configure(
    window: WebviewWindow,
    service: State<'_, Service>,
    change: serde_json::Value,
) -> Result<Settings> {
    main_window(&window)?;
    let change = serde_json::from_value(change).map_err(|_| Error::InvalidRequest)?;
    service.configure(Some(change)).await
}

#[tauri::command]
pub async fn ai_editor_text(
    window: WebviewWindow,
    service: State<'_, Service>,
    operation: serde_json::Value,
    events: Channel<Option<String>>,
) -> Result<()> {
    main_window(&window)?;
    let op = serde_json::from_value(operation).map_err(|_| Error::InvalidRequest)?;
    service
        .generate(op, |chunk| {
            events
                .send(Some(chunk.to_owned()))
                .map_err(|_| Error::Cancelled)
        })
        .await?;
    // Completion travels on the same ordered channel as deltas.
    events.send(None).map_err(|_| Error::Cancelled)
}

#[tauri::command]
pub async fn ai_cancel(
    window: WebviewWindow,
    service: State<'_, Service>,
    id: String,
) -> Result<()> {
    main_window(&window)?;
    service.cancel(Uuid::parse_str(&id).map_err(|_| Error::InvalidRequest)?);
    Ok(())
}
