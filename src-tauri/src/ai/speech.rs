pub(crate) use super::speech_settings::SpeechProfile;
use super::{
    decode, main_window, response,
    speech_settings::{SpeechChange, SpeechSettings},
    transport, Error, Provider, Result, Service,
};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::Deserialize;
use serde_json::json;
use std::{
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    time::Duration,
};
use tauri::{
    ipc::{InvokeBody, Request},
    State, WebviewWindow,
};
use uuid::Uuid;

pub(super) fn request(
    provider: Provider,
    key: &str,
    wav: &[u8],
) -> Result<reqwest::RequestBuilder> {
    let client = transport::client()?;
    let request = match provider {
        Provider::OpenAI => {
            let boundary = format!("plumb-{}", Uuid::new_v4());
            let mut body = format!(
                "--{boundary}\r\nContent-Disposition: form-data; name=\"model\"\r\n\r\ngpt-transcribe\r\n\
                 --{boundary}\r\nContent-Disposition: form-data; name=\"response_format\"\r\n\r\njson\r\n\
                 --{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"audio.wav\"\r\n\
                 Content-Type: audio/wav\r\n\r\n"
            ).into_bytes();
            body.extend(wav);
            body.extend(format!("\r\n--{boundary}--\r\n").as_bytes());
            client
                .post("https://api.openai.com/v1/audio/transcriptions")
                .header(
                    "Content-Type",
                    format!("multipart/form-data; boundary={boundary}"),
                )
                .body(body)
        }
        Provider::OpenRouter => client
            .post("https://openrouter.ai/api/v1/audio/transcriptions")
            .json(&json!({
                "model":"openai/gpt-transcribe",
                "response_format":"json",
                "provider":{"allow_fallbacks":false},
                "input_audio":{"data":STANDARD.encode(wav),"format":"wav"}
            })),
    };
    Ok(request.bearer_auth(key).timeout(Duration::from_secs(180)))
}

pub(super) async fn submit(request: reqwest::RequestBuilder, key: &str) -> Result<String> {
    let res = request.send().await.map_err(response::network_error)?;
    let status = res.status();
    if !status.is_success() {
        return Err(response::http_error(res, status.as_u16()).await);
    }
    let data = response::json_body(res, 1024 * 1024).await?;
    let text = data["text"].as_str().ok_or(Error::InvalidResponse)?;
    if text.contains(key) || !data["error"].is_null() || text.encode_utf16().count() > 32_000 {
        return Err(Error::InvalidResponse);
    }
    Ok(text.split_whitespace().collect::<Vec<_>>().join(" "))
}

#[tauri::command]
pub async fn speech_settings(
    window: WebviewWindow,
    service: State<'_, Service>,
) -> Result<SpeechSettings> {
    main_window(&window)?;
    let service = service.inner().clone();
    tokio::task::spawn_blocking(move || service.read_speech())
        .await
        .map_err(|_| Error::Storage)?
}

#[tauri::command]
pub async fn speech_configure(
    window: WebviewWindow,
    service: State<'_, Service>,
    change: serde_json::Value,
) -> Result<SpeechSettings> {
    main_window(&window)?;
    let change: SpeechChange = serde_json::from_value(change).map_err(|_| Error::InvalidRequest)?;
    let service = service.inner().clone();
    tokio::task::spawn_blocking(move || service.change_speech(change))
        .await
        .map_err(|_| Error::Storage)?
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ModelAction {
    Install,
    Cancel,
    Remove,
}

#[tauri::command]
pub async fn speech_model(
    window: WebviewWindow,
    service: State<'_, Service>,
    action: ModelAction,
) -> Result<SpeechSettings> {
    main_window(&window)?;
    let service = service.inner().clone();
    tokio::task::spawn_blocking(move || {
        match action {
            ModelAction::Install => service.install_model()?,
            ModelAction::Cancel => service
                .0
                .lock()
                .map_err(|_| Error::Storage)?
                .speech
                .model
                .cancel()?,
            ModelAction::Remove => service.remove_model()?,
        }
        service.read_speech()
    })
    .await
    .map_err(|_| Error::Storage)?
}

struct CancelOnDrop(Arc<AtomicBool>);

impl Drop for CancelOnDrop {
    fn drop(&mut self) {
        self.0.store(true, Ordering::Release);
    }
}

pub(crate) async fn transcribe(
    service: &Service,
    profile: &SpeechProfile,
    wav: Vec<u8>,
) -> Result<String> {
    transcribe_part(service, profile, wav, Duration::from_secs(180)).await
}

async fn transcribe_part(
    service: &Service,
    profile: &SpeechProfile,
    wav: Vec<u8>,
    timeout: Duration,
) -> Result<String> {
    service.check_speech(profile, None)?;
    if let Some((provider, key)) = &profile.cloud {
        let current = {
            let service = service.clone();
            tokio::task::spawn_blocking(move || service.speech_profile())
                .await
                .map_err(|_| Error::Storage)??
        };
        if !profile.same_configuration(&current) {
            return Err(Error::Changed);
        }
        let request = self::request(*provider, key, &wav)?.timeout(timeout);
        service.check_speech(profile, None)?;
        let changed = async {
            loop {
                tokio::time::sleep(Duration::from_millis(100)).await;
                service.check_speech(profile, None)?;
            }
        };
        return tokio::select! {
            biased;
            result = changed => result,
            result = submit(request, key) => {
                service.check_speech(profile, None)?;
                result
            }
        };
    }
    let model = service
        .0
        .lock()
        .map_err(|_| Error::Storage)?
        .speech
        .model
        .clone();
    let permit = model.acquire().await?;
    let guard = CancelOnDrop(Arc::new(AtomicBool::new(false)));
    let cancelled = guard.0.clone();
    let service = service.clone();
    let profile = profile.clone();
    tokio::task::spawn_blocking(move || {
        let _permit = permit;
        let check = || {
            if cancelled.load(Ordering::Acquire) {
                return Err(Error::Cancelled);
            }
            service.check_speech(&profile, None)
        };
        check()?;
        let engine = model.load()?;
        engine.transcribe(&wav, profile.language, &profile.auto_language, check)
    })
    .await
    .map_err(|_| Error::InvalidResponse)?
}

#[tauri::command]
pub async fn ai_speech(
    window: WebviewWindow,
    service: State<'_, Service>,
    request: Request<'_>,
) -> Result<String> {
    main_window(&window)?;
    let id = request
        .headers()
        .get("x-operation")
        .and_then(|v| v.to_str().ok())
        .and_then(|id| Uuid::parse_str(id).ok())
        .ok_or(Error::InvalidRequest)?;
    let InvokeBody::Raw(audio) = request.body() else {
        return Err(Error::InvalidRequest);
    };
    if audio.is_empty() || audio.len() > 24 * 1024 * 1024 {
        return Err(Error::Media);
    }
    let expected_provider = request
        .headers()
        .get("x-speech-provider")
        .map(|value| value.to_str().map_err(|_| Error::InvalidRequest))
        .transpose()?;
    let expected_language = request
        .headers()
        .get("x-speech-language")
        .map(|value| value.to_str().map_err(|_| Error::InvalidRequest))
        .transpose()?;
    let stop = service.begin_operation(id, true)?;
    let mut result = String::new();
    let run = async {
        let profile = {
            let service = service.inner().clone();
            tokio::task::spawn_blocking(move || service.speech_profile())
                .await
                .map_err(|_| Error::Storage)??
        };
        if expected_provider.is_some_and(|provider| provider != profile.provider)
            || expected_language.is_some_and(|language| {
                profile.cloud.is_none() && language != profile.language.code().unwrap_or("auto")
            })
        {
            return Err(Error::Changed);
        }
        let bytes = audio.clone();
        let guard = service.inner().clone();
        let snapshot = profile.clone();
        let parts = tokio::task::spawn_blocking(move || {
            let mut parts = vec![];
            decode::dictation(
                &bytes,
                || guard.check_speech(&snapshot, Some(id)),
                |p| {
                    parts.push(p);
                    Ok(())
                },
            )?;
            Ok::<_, Error>(parts)
        })
        .await
        .map_err(|_| Error::Media)??;
        for part in parts {
            service.check_speech(&profile, Some(id))?;
            let text = if profile.cloud.is_none() {
                transcribe(&service, &profile, part).await?
            } else {
                transcribe_part(&service, &profile, part, Duration::from_secs(65)).await?
            };
            if !text.is_empty() {
                if !result.is_empty() {
                    result.push(' ');
                }
                result.push_str(&text);
            }
        }
        if result.encode_utf16().count() > 32000 {
            return Err(Error::OutputLimit);
        }
        if result.is_empty() && profile.cloud.is_none() {
            return Err(Error::NoSpeech);
        }
        service.check_speech(&profile, Some(id))?;
        Ok(())
    };
    let status = super::run_until_stopped(run, stop, Duration::from_secs(600)).await;
    service.cancel(id);
    status?;
    Ok(result)
}
