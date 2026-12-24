use super::{decode, main_window, response, transport, Error, Provider, Result, Service};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::json;
use std::{io::Cursor, time::Duration};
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
    let res = request.send().await.map_err(|e| {
        if e.is_timeout() {
            Error::Timeout
        } else {
            Error::Unavailable
        }
    })?;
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
    let stop = service.begin(id)?;
    let mut result = String::new();
    let run = async {
        let (provider, key) = service.credential(id).await?;
        let bytes = audio.clone();
        let guard = service.inner().clone();
        let parts = tokio::task::spawn_blocking(move || {
            let mut parts = vec![];
            decode::decode(
                Box::new(Cursor::new(bytes)),
                true,
                || {
                    if guard
                        .0
                        .lock()
                        .map_err(|_| Error::Credentials)?
                        .active
                        .as_ref()
                        .map(|a| a.id)
                        != Some(id)
                    {
                        return Err(Error::Cancelled);
                    }
                    Ok(())
                },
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
            let request = self::request(provider, &key, &part)?.timeout(Duration::from_secs(65));
            let (current, secret) = service.credential(id).await?;
            if provider != current || *secret != *key {
                return Err(Error::Changed);
            }
            let text = submit(request, &key).await?;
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
        Ok(())
    };
    let status = super::run_until_stopped(run, stop, Duration::from_secs(600)).await;
    service.cancel(id);
    status?;
    Ok(result)
}
