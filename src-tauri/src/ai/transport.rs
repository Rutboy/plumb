use super::{response, Error, Operation, Provider, Result};
use serde_json::{json, Value};
use std::time::Duration;

const SYSTEM: &str = include_str!("prompt.txt");
const MAX_REQUEST: usize = 8 * 1024 * 1024;

impl Provider {
    fn endpoint(self) -> &'static str {
        match self {
            Self::OpenAI => "https://api.openai.com/v1/responses",
            Self::OpenRouter => "https://openrouter.ai/api/v1/chat/completions",
        }
    }
}

fn count(text: &str) -> usize {
    let bpe = tiktoken_rs::o200k_base_singleton();
    // Bound pathological BPE runs without changing the transmitted text.
    let mut total = 0;
    let mut start = 0;
    let mut run = 0;
    let mut whitespace = false;
    for (i, c) in text.char_indices() {
        if c.is_whitespace() != whitespace {
            whitespace = !whitespace;
            run = i;
        }
        if i - run >= 2048 {
            total += bpe.encode_ordinary(&text[start..i]).len() + 2;
            if total > 400_000 {
                return total;
            }
            run = i;
            start = i;
        }
    }
    total + bpe.encode_ordinary(&text[start..]).len()
}

pub(super) fn budget(input: usize) -> Result<usize> {
    let remaining = (400_000usize - 256).saturating_sub(input);
    if remaining < 1024 {
        Err(Error::ContextLimit)
    } else {
        Ok(remaining.min(128_000))
    }
}

pub(super) fn request(provider: Provider, op: Operation) -> Result<Value> {
    let instruction = op.instruction.trim();
    if instruction.is_empty() || instruction.encode_utf16().count() > 32_000 {
        return Err(Error::InvalidRequest);
    }
    if op.text.len() > MAX_REQUEST {
        return Err(Error::ContextLimit);
    }
    let input = json!({"operation_instruction":instruction,"note_text":op.text}).to_string();
    if input.len() > MAX_REQUEST {
        return Err(Error::ContextLimit);
    }
    let limit = budget(11 + count(SYSTEM) + count(&input))?;
    Ok(match provider {
        Provider::OpenAI => json!({
            "model":"gpt-6-luna","stream":true,"store":false,
            "reasoning":{"mode":"pro","effort":"low"},"max_output_tokens":limit,
            "instructions":SYSTEM,"input":input
        }),
        Provider::OpenRouter => json!({
            "model":"openai/gpt-6-luna-pro","stream":true,
            "provider":{"allow_fallbacks":false},
            "reasoning":{"effort":"low"},"max_completion_tokens":limit,
            "messages":[{"role":"system","content":SYSTEM},{"role":"user","content":input}]
        }),
    })
}

pub(super) async fn stream<F: std::future::Future<Output = Result<()>> + Send>(
    provider: Provider,
    key: &str,
    body: Value,
    send: impl FnMut(&str) -> Result<()>,
    before_submit: impl Fn() -> F,
) -> Result<()> {
    let request = editor_request(provider, key, &body)?;
    submit(request, provider, key, send, before_submit).await
}

pub(super) async fn submit<F: std::future::Future<Output = Result<()>> + Send>(
    request: reqwest::RequestBuilder,
    provider: Provider,
    key: &str,
    mut send: impl FnMut(&str) -> Result<()>,
    before_submit: impl Fn() -> F,
) -> Result<()> {
    for attempt in 0..3 {
        before_submit().await?;
        let response = request
            .try_clone()
            .ok_or(Error::InvalidRequest)?
            .send()
            .await;
        let mut wait = 500u64 << attempt;
        let failure = match response {
            Ok(response) if response.status().is_success() => {
                // No retry after admission, including before the first visible delta.
                return response::read(response, provider, key, &mut send).await;
            }
            Ok(response) => {
                let status = response.status().as_u16();
                if let Some(seconds) = response
                    .headers()
                    .get("retry-after")
                    .and_then(|v| v.to_str().ok())
                    .and_then(|v| v.parse::<f64>().ok())
                {
                    wait = wait.max(((seconds * 1000.) as u64).min(10_000));
                }
                let failure = response::http_error(response, status).await;
                if status != 429 || failure != Error::RateLimit {
                    return Err(failure);
                }
                failure
            }
            Err(error) => {
                let failure = if error.is_timeout() {
                    Error::Timeout
                } else {
                    Error::Unavailable
                };
                if !error.is_connect() {
                    return Err(failure);
                }
                failure
            }
        };
        if attempt == 2 {
            return Err(failure);
        }
        let jitter = u64::from(uuid::Uuid::new_v4().as_bytes()[0]) % 250;
        tokio::time::sleep(Duration::from_millis(wait + jitter)).await;
    }
    Err(Error::Unavailable)
}

pub(super) fn editor_request(
    provider: Provider,
    key: &str,
    body: &Value,
) -> Result<reqwest::RequestBuilder> {
    Ok(client()?
        .post(provider.endpoint())
        .bearer_auth(key)
        .json(body))
}

pub(super) fn client() -> Result<reqwest::Client> {
    reqwest::Client::builder()
        .https_only(true)
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .retry(reqwest::retry::never())
        .connect_timeout(Duration::from_secs(15))
        .build()
        .map_err(|_| Error::Unavailable)
}
