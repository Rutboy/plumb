//! Speech selection and local resources are device preferences.
use super::{
    speech_model::{self, Failure, LocalModel, Phase, Snapshot, PACK, REVISION},
    Change, Connections, Error, Provider, Result, Service, Vault,
};
use serde::{Deserialize, Serialize};
use std::{
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
};
use uuid::Uuid;
use zeroize::Zeroizing;

#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "UPPERCASE")]
pub(super) enum SpeechProvider {
    OpenAI,
    OpenRouter,
    TinyAsr,
}

impl From<Provider> for SpeechProvider {
    fn from(value: Provider) -> Self {
        match value {
            Provider::OpenAI => Self::OpenAI,
            Provider::OpenRouter => Self::OpenRouter,
        }
    }
}

impl SpeechProvider {
    pub(super) fn account(self) -> &'static str {
        match self {
            Self::OpenAI => "OPENAI",
            Self::OpenRouter => "OPENROUTER",
            Self::TinyAsr => "TINYASR",
        }
    }

    fn cloud(self) -> Option<Provider> {
        match self {
            Self::OpenAI => Some(Provider::OpenAI),
            Self::OpenRouter => Some(Provider::OpenRouter),
            Self::TinyAsr => None,
        }
    }
}

#[derive(Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(super) enum Language {
    #[default]
    Auto,
    Ru,
    En,
    Uk,
}

impl Language {
    pub(super) fn code(self) -> Option<&'static str> {
        match self {
            Self::Auto => None,
            Self::Ru => Some("ru"),
            Self::En => Some("en"),
            Self::Uk => Some("uk"),
        }
    }
}

#[derive(Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Preferences {
    provider: Option<SpeechProvider>,
    language: Language,
    open_ai_version: String,
    open_router_version: String,
}

impl Preferences {
    fn cloud_version(&mut self, provider: Provider) -> &mut String {
        match provider {
            Provider::OpenAI => &mut self.open_ai_version,
            Provider::OpenRouter => &mut self.open_router_version,
        }
    }
}

pub(super) struct SpeechSettingsStore {
    root: PathBuf,
    pub model: Arc<LocalModel>,
    generation: u64,
}

impl SpeechSettingsStore {
    pub(super) fn new(resources: &Path) -> Self {
        let root = resources.join("speech");
        Self {
            model: Arc::new(LocalModel::new(root.clone())),
            root,
            generation: 0,
        }
    }

    fn read(&self) -> Result<Option<Preferences>> {
        match self.root.symlink_metadata() {
            Ok(_) => crate::media::directory(&self.root).map_err(|_| Error::Storage)?,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(_) => return Err(Error::Storage),
        }
        let path = self.root.join("preferences.json");
        match path.symlink_metadata() {
            Ok(_) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(_) => return Err(Error::Storage),
        }
        let mut bytes = vec![];
        crate::media::regular_file(&path)
            .map_err(|_| Error::Storage)?
            .take(4097)
            .read_to_end(&mut bytes)
            .map_err(|_| Error::Storage)?;
        if bytes.len() > 4096 {
            return Err(Error::Storage);
        }
        serde_json::from_slice(&bytes)
            .map(Some)
            .map_err(|_| Error::Storage)
    }

    fn save(&self, preferences: &Preferences) -> Result<()> {
        fs::create_dir_all(&self.root).map_err(|_| Error::Storage)?;
        crate::media::directory(&self.root).map_err(|_| Error::Storage)?;
        let mut staged = tempfile::NamedTempFile::new_in(&self.root).map_err(|_| Error::Storage)?;
        let json = serde_json::to_vec(preferences).map_err(|_| Error::Storage)?;
        staged.write_all(&json).map_err(|_| Error::Storage)?;
        staged.as_file().sync_all().map_err(|_| Error::Storage)?;
        staged
            .persist(self.root.join("preferences.json"))
            .map_err(|_| Error::Storage)?;
        speech_model::sync_directory(&self.root);
        Ok(())
    }

    fn migrate(&self, vault: &Vault) -> Result<Preferences> {
        if let Some(preferences) = self.read()? {
            return Ok(preferences);
        }
        let provider = vault.selected()?;
        let mut preferences = Preferences {
            provider: provider.map(Into::into),
            ..Default::default()
        };
        if let Some(provider) = provider {
            *preferences.cloud_version(provider) = vault
                .read("audio-version")?
                .map_or_else(String::new, |version| version.to_string());
        }
        self.save(&preferences)?;
        Ok(preferences)
    }

    fn for_explicit_change(&self, vault: &Vault) -> Result<Preferences> {
        match self.migrate(vault) {
            // A broken vault prevents discovery of a legacy profile. The user can
            // nevertheless make an explicit local selection without credentials.
            Err(Error::Credentials) => Ok(Preferences::default()),
            other => other,
        }
    }
}

impl Connections {
    fn advance_speech(&mut self) {
        self.speech.generation = self.speech.generation.wrapping_add(1);
        self.pending = None;
        // A prepared turn can still acquire media before admission.
        self.chat_ticket = None;
        if self.active.as_ref().is_some_and(|active| active.speech) {
            self.active.take();
        }
    }

    pub(super) fn before_text_change(&mut self, change: &Change) -> Result<()> {
        let mut preferences = self.speech.migrate(&self.vault)?;
        if let Change::Save { provider, .. } | Change::Delete { provider } = change {
            *preferences.cloud_version(*provider) = Uuid::new_v4().to_string();
            self.speech.save(&preferences)?;
            if preferences.provider == Some((*provider).into()) {
                self.advance_speech();
            }
        }
        Ok(())
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SpeechSettings {
    provider: Option<SpeechProvider>,
    language: Language,
    has_key: bool,
    ready: bool,
    model: Snapshot,
    vault_error: bool,
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "camelCase", deny_unknown_fields)]
pub(super) enum SpeechChange {
    Select { provider: Option<SpeechProvider> },
    Language { language: Language },
    Save { provider: Provider, key: String },
    Delete { provider: Provider },
}

#[derive(Clone)]
pub(crate) struct SpeechProfile {
    pub provider: &'static str,
    pub version: String,
    pub cloud: Option<(Provider, Zeroizing<String>)>,
    pub(super) language: Language,
    pub(super) auto_language: Arc<Mutex<Option<Language>>>,
    generation: u64,
}

impl SpeechProfile {
    pub(super) fn for_recording(&self) -> Self {
        Self {
            auto_language: Arc::default(),
            ..self.clone()
        }
    }

    pub(super) fn same_configuration(&self, other: &Self) -> bool {
        self.provider == other.provider
            && self.version == other.version
            && self.cloud == other.cloud
            && self.language == other.language
            && self.generation == other.generation
    }
}

impl Service {
    pub(super) fn read_speech(&self) -> Result<SpeechSettings> {
        let state = self.0.lock().map_err(|_| Error::Storage)?;
        let mut vault_error = false;
        let preferences = match state.speech.migrate(&state.vault) {
            Ok(preferences) => preferences,
            Err(Error::Credentials) => {
                vault_error = true;
                Preferences::default()
            }
            Err(error) => return Err(error),
        };
        let model = state.speech.model.snapshot()?;
        let has_key = if let Some(provider) = preferences.provider.and_then(SpeechProvider::cloud) {
            match state.vault.read(provider.account()) {
                Ok(key) => key.is_some_and(|key| super::valid_key(&key)),
                Err(_) => {
                    vault_error = true;
                    false
                }
            }
        } else {
            false
        };
        Ok(SpeechSettings {
            provider: preferences.provider,
            language: preferences.language,
            has_key,
            ready: if preferences.provider == Some(SpeechProvider::TinyAsr) {
                model.status == Phase::Installed
            } else {
                has_key
            },
            model,
            vault_error,
        })
    }

    pub(super) fn change_speech(&self, change: SpeechChange) -> Result<SpeechSettings> {
        {
            let mut state = self.0.lock().map_err(|_| Error::Storage)?;
            let mut preferences = state.speech.for_explicit_change(&state.vault)?;
            match change {
                SpeechChange::Select { provider } => {
                    preferences.provider = provider;
                    let result = state.speech.save(&preferences);
                    state.speech.model.record_activation(&result)?;
                    result?;
                    state.advance_speech();
                }
                SpeechChange::Language { language } => {
                    if preferences.language != language {
                        preferences.language = language;
                        state.speech.save(&preferences)?;
                        if preferences.provider == Some(SpeechProvider::TinyAsr) {
                            state.advance_speech();
                        }
                    }
                }
                SpeechChange::Save { provider, key } => {
                    let key = Zeroizing::new(key);
                    let key = key.trim();
                    if !super::valid_key(key) {
                        return Err(Error::InvalidRequest);
                    }
                    state.change_speech_key(&mut preferences, provider, Some(key))?;
                }
                SpeechChange::Delete { provider } => {
                    state.change_speech_key(&mut preferences, provider, None)?;
                }
            }
        }
        self.read_speech()
    }

    pub(crate) fn speech_profile(&self) -> Result<SpeechProfile> {
        let state = self.0.lock().map_err(|_| Error::Storage)?;
        let mut settings = state.speech.migrate(&state.vault)?;
        let provider = settings.provider.ok_or(Error::ProviderRequired)?;
        let (version, cloud, language) = if let Some(cloud) = provider.cloud() {
            let key = state
                .vault
                .read(cloud.account())?
                .ok_or(Error::ProviderKeyRequired)?;
            if !super::valid_key(&key) {
                return Err(Error::Credentials);
            }
            (
                settings.cloud_version(cloud).clone(),
                Some((cloud, key)),
                Language::Auto,
            )
        } else {
            if state.speech.model.snapshot()?.status != Phase::Installed {
                return Err(Error::ModelUnavailable);
            }
            let language = settings.language;
            (
                format!("{PACK}:{REVISION}:{}", language.code().unwrap_or("auto")),
                None,
                language,
            )
        };
        Ok(SpeechProfile {
            provider: provider.account(),
            version,
            cloud,
            language,
            auto_language: Arc::new(Mutex::new(None)),
            generation: state.speech.generation,
        })
    }

    pub(super) fn check_speech(&self, profile: &SpeechProfile, active: Option<Uuid>) -> Result<()> {
        let state = self.0.lock().map_err(|_| Error::Storage)?;
        if active.is_some_and(|id| state.active.as_ref().map(|active| active.id) != Some(id)) {
            return Err(Error::Cancelled);
        }
        if state.speech.generation != profile.generation {
            return Err(Error::Changed);
        }
        Ok(())
    }

    pub(super) fn remove_model(&self) -> Result<()> {
        let mut state = self.0.lock().map_err(|_| Error::Storage)?;
        state.speech.model.remove()?;
        if state.speech.read()?.and_then(|p| p.provider) == Some(SpeechProvider::TinyAsr) {
            state.advance_speech();
        }
        Ok(())
    }

    pub(super) fn install_model(&self) -> Result<()> {
        let mut state = self.0.lock().map_err(|_| Error::Storage)?;
        let model = state.speech.model.clone();
        let mut preferences = state.speech.for_explicit_change(&state.vault)?;
        let Some(installer) = model.start()? else {
            if preferences.provider != Some(SpeechProvider::TinyAsr) {
                preferences.provider = Some(SpeechProvider::TinyAsr);
                let result = state.speech.save(&preferences);
                model.record_activation(&result)?;
                result?;
                state.advance_speech();
            }
            return Ok(());
        };
        let generation = state.speech.generation;
        drop(state);
        let service = self.clone();
        tauri::async_runtime::spawn(async move {
            let result = match model.download(&installer).await {
                Ok(()) => {
                    let model = model.clone();
                    let stop = installer.token();
                    tokio::task::spawn_blocking(move || model.prepare(&stop))
                        .await
                        .unwrap_or(Err(Failure::Corrupt))
                }
                Err(error) => Err(error),
            };
            let _ = tokio::task::spawn_blocking(move || -> Result<()> {
                let mut state = service.0.lock().map_err(|_| Error::Storage)?;
                if model.finish(&installer, result)? && state.speech.generation == generation {
                    let result = state.speech.for_explicit_change(&state.vault).and_then(
                        |mut preferences| {
                            preferences.provider = Some(SpeechProvider::TinyAsr);
                            state.speech.save(&preferences)
                        },
                    );
                    model.record_activation(&result)?;
                    result?;
                    state.advance_speech();
                }
                Ok(())
            })
            .await;
        });
        Ok(())
    }
}

impl Connections {
    fn change_speech_key(
        &mut self,
        preferences: &mut Preferences,
        provider: Provider,
        key: Option<&str>,
    ) -> Result<()> {
        if preferences.provider != Some(provider.into()) {
            return Err(Error::Changed);
        }
        *preferences.cloud_version(provider) = Uuid::new_v4().to_string();
        self.speech.save(preferences)?;
        self.advance_speech();
        if self.vault.selected()? == Some(provider) {
            self.vault
                .set("audio-version", Some(&Uuid::new_v4().to_string()))?;
            self.generation = self.generation.wrapping_add(1);
            self.chat_ticket = None;
            self.active.take();
        }
        self.vault.set(provider.account(), key)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn remembers_legacy_speech_separately_and_updates_common_key() {
        let dir = tempfile::tempdir().unwrap();
        let service = Service::fixture(dir.path());
        {
            let state = service.0.lock().unwrap();
            state.vault.set("selection", Some("OPENAI")).unwrap();
            state.vault.set("OPENAI", Some("original-key")).unwrap();
            state
                .vault
                .set("audio-version", Some("legacy-version"))
                .unwrap();
        }
        service
            .configure(Some(Change::Select {
                provider: Some(Provider::OpenRouter),
            }))
            .await
            .unwrap();
        let old = service.speech_profile().unwrap();
        assert_eq!(old.provider, "OPENAI");
        assert_eq!(old.version, "legacy-version");
        service
            .change_speech(SpeechChange::Save {
                provider: Provider::OpenAI,
                key: "new-key".into(),
            })
            .unwrap();
        assert!(matches!(
            service.check_speech(&old, None),
            Err(Error::Changed)
        ));
        assert_eq!(
            service.speech_profile().unwrap().cloud.unwrap().1.as_str(),
            "new-key"
        );
        assert_eq!(
            service.configure(None).await.unwrap().provider,
            Some(Provider::OpenRouter)
        );
        let reopened = Service::fixture(dir.path());
        assert!(matches!(
            reopened.read_speech().unwrap().provider,
            Some(SpeechProvider::OpenAI)
        ));
    }

    #[tokio::test]
    async fn preserves_explicit_none_and_never_uses_text_for_speech() {
        let dir = tempfile::tempdir().unwrap();
        let service = Service::fixture(dir.path());
        assert!(service.read_speech().unwrap().provider.is_none());
        service
            .configure(Some(Change::Select {
                provider: Some(Provider::OpenAI),
            }))
            .await
            .unwrap();
        assert!(matches!(
            service.speech_profile(),
            Err(Error::ProviderRequired)
        ));
        service
            .change_speech(SpeechChange::Select {
                provider: Some(SpeechProvider::TinyAsr),
            })
            .unwrap();
        assert!(matches!(
            service.speech_profile(),
            Err(Error::ModelUnavailable)
        ));
    }

    #[tokio::test]
    async fn local_selection_survives_an_unreadable_vault() {
        let dir = tempfile::tempdir().unwrap();
        let service = Service::fixture(dir.path());
        service
            .0
            .lock()
            .unwrap()
            .vault
            .set("selection", Some("invalid"))
            .unwrap();
        assert!(service.read_speech().unwrap().vault_error);
        let settings = service
            .change_speech(SpeechChange::Select {
                provider: Some(SpeechProvider::TinyAsr),
            })
            .unwrap();
        assert!(!settings.vault_error);
        assert!(matches!(
            service.speech_profile(),
            Err(Error::ModelUnavailable)
        ));
    }

    #[tokio::test]
    async fn changing_speech_retires_unconsumed_chat_authorization() {
        let dir = tempfile::tempdir().unwrap();
        let service = Service::fixture(dir.path());
        service.0.lock().unwrap().chat_ticket = Some(Uuid::new_v4());
        service
            .change_speech(SpeechChange::Select {
                provider: Some(Provider::OpenAI.into()),
            })
            .unwrap();
        assert!(service.0.lock().unwrap().chat_ticket.is_none());
    }

    #[tokio::test]
    async fn speech_and_text_invalidate_only_their_own_active_operation() {
        let dir = tempfile::tempdir().unwrap();
        let service = Service::fixture(dir.path());
        let speech = service.prepare().unwrap();
        let mut stop = service.begin_operation(speech, true).unwrap();
        service
            .configure(Some(Change::Select {
                provider: Some(Provider::OpenAI),
            }))
            .await
            .unwrap();
        assert!(matches!(
            stop.try_recv(),
            Err(tokio::sync::oneshot::error::TryRecvError::Empty)
        ));
        service
            .change_speech(SpeechChange::Select {
                provider: Some(SpeechProvider::TinyAsr),
            })
            .unwrap();
        assert!(matches!(
            stop.try_recv(),
            Err(tokio::sync::oneshot::error::TryRecvError::Closed)
        ));
        let text = service.prepare().unwrap();
        let mut stop = service.begin(text).unwrap();
        service
            .change_speech(SpeechChange::Language {
                language: Language::Ru,
            })
            .unwrap();
        assert!(matches!(
            stop.try_recv(),
            Err(tokio::sync::oneshot::error::TryRecvError::Empty)
        ));
    }
}
