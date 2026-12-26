use super::{Error, Provider, Result};
use reqwest::Response;
use serde_json::Value;

const INVALID: Error = Error::InvalidResponse;
const LIMIT: usize = 1 << 20;

fn normalize(status: u16, payload: &Value) -> Error {
    let code = payload["error"]["code"].as_u64().unwrap_or_default();
    let status = if status >= 400 { status } else { code as u16 };
    let detail = payload.to_string().to_lowercase();
    let mentions = |words: &[&str]| words.iter().any(|w| detail.contains(w));
    if mentions(&[
        "context_length",
        "context_limit",
        "context length",
        "context window",
        "maximum context",
        "too many tokens",
    ]) {
        Error::ContextLimit
    } else if status == 401
        || mentions(&["invalid_api_key", "authentication_error", "api_key_expired"])
    {
        Error::Auth
    } else if status == 402
        || mentions(&[
            "insufficient_quota",
            "billing_hard_limit",
            "billing_not_active",
            "insufficient credits",
        ])
    {
        Error::PaymentRequired
    } else if status == 404
        || mentions(&[
            "model_not_found",
            "model_unavailable",
            "no endpoints found",
            "unsupported_operation",
        ])
    {
        Error::ModelUnavailable
    } else if status == 403 {
        Error::Auth
    } else if status == 429 || mentions(&["rate_limit"]) {
        Error::RateLimit
    } else if matches!(status, 408 | 504) {
        Error::Timeout
    } else if status >= 500 {
        Error::Unavailable
    } else if status >= 400 {
        Error::InvalidRequest
    } else {
        INVALID
    }
}

pub(super) fn network_error(error: reqwest::Error) -> Error {
    if error.is_timeout() {
        Error::Timeout
    } else {
        Error::Unavailable
    }
}

pub(super) async fn json_body(mut response: Response, limit: usize) -> Result<Value> {
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(network_error)? {
        if bytes.len() + chunk.len() > limit {
            return Err(INVALID);
        }
        bytes.extend_from_slice(&chunk);
    }
    serde_json::from_slice(&bytes).map_err(|_| INVALID)
}

pub(super) async fn http_error(response: Response, status: u16) -> Error {
    normalize(
        status,
        &json_body(response, 65536).await.unwrap_or_default(),
    )
}

pub(super) fn check_response(value: &Value) -> Result<()> {
    if !value["error"].is_null() {
        return Err(normalize(0, value));
    }
    if value["incomplete_details"]["reason"] == "max_output_tokens" {
        return Err(Error::OutputLimit);
    }
    if value["status"] != "completed" || !value["incomplete_details"].is_null() {
        return Err(INVALID);
    }
    Ok(())
}

pub(super) fn output(value: &Value) -> Result<String> {
    check_response(value)?;
    let mut text = String::new();
    for item in value["output"].as_array().ok_or(INVALID)? {
        if item["type"] == "reasoning" {
            continue;
        }
        if item["type"] != "message" || item["role"] != "assistant" || item["status"] != "completed"
        {
            return Err(INVALID);
        }
        for part in item["content"].as_array().ok_or(INVALID)? {
            if part["type"] != "output_text" {
                return Err(INVALID);
            }
            text.push_str(part["text"].as_str().ok_or(INVALID)?);
        }
    }
    Ok(text)
}

fn completion(value: &Value, stream: bool) -> Result<&str> {
    if !value["error"].is_null() {
        return Err(normalize(0, value));
    }
    let choices = value["choices"].as_array().ok_or(INVALID)?;
    if stream && choices.is_empty() {
        return Ok("");
    }
    let choice = choices.first().filter(|v| v.is_object()).ok_or(INVALID)?;
    if !choice["error"].is_null() {
        return Err(normalize(0, choice));
    }
    match &choice["finish_reason"] {
        Value::Null if stream => {}
        reason if reason == "stop" => {}
        reason if reason == "length" => return Err(Error::OutputLimit),
        _ => return Err(INVALID),
    }
    let message = &choice[if stream { "delta" } else { "message" }];
    if stream && message.is_null() {
        return Ok("");
    }
    if !message.is_object() || !message["refusal"].is_null() {
        return Err(INVALID);
    }
    if stream && message["content"].is_null() {
        return Ok("");
    }
    message["content"].as_str().ok_or(INVALID)
}

// Only visible text crosses IPC. A reflected bearer secret, including one
// split over multiple SSE events, invalidates the entire result.
struct Output<'a, F> {
    send: F,
    key: &'a str,
    pending: String,
    size: usize,
    non_blank: bool,
}
impl<F: FnMut(&str) -> Result<()>> Output<'_, F> {
    fn push(&mut self, text: &str) -> Result<()> {
        self.size += text.len();
        if self.size > 4 * LIMIT {
            return Err(Error::OutputLimit);
        }
        self.non_blank |= !text.trim().is_empty();
        self.pending.push_str(text);
        if self.pending.contains(self.key) {
            return Err(INVALID);
        }
        let keep = (1..self.key.len().min(self.pending.len() + 1))
            .rev()
            .find(|&n| self.pending.ends_with(&self.key[..n]))
            .unwrap_or(0);
        let end = self.pending.len() - keep;
        if end > 0 {
            (self.send)(&self.pending[..end])?;
            self.pending.drain(..end);
        }
        Ok(())
    }
    fn finish(self) -> Result<()> {
        let mut send = self.send;
        if !self.non_blank {
            return Err(INVALID);
        }
        if !self.pending.is_empty() {
            send(&self.pending)?
        }
        Ok(())
    }
    fn event(&mut self, provider: Provider, data: &str) -> Result<bool> {
        if data == "[DONE]" {
            return if provider == Provider::OpenRouter {
                Ok(true)
            } else {
                Err(INVALID)
            };
        }
        let value: Value = serde_json::from_str(data).map_err(|_| INVALID)?;
        if provider == Provider::OpenRouter {
            self.push(completion(&value, true)?)?;
            return Ok(false);
        }
        let response = &value["response"];
        if !response["error"].is_null() {
            return Err(normalize(0, response));
        }
        if !value["error"].is_null() || value["type"] == "error" {
            return Err(normalize(0, &value));
        }
        match value["type"].as_str().ok_or(INVALID)? {
            "response.output_text.delta" => self.push(value["delta"].as_str().ok_or(INVALID)?)?,
            "response.completed" => {
                check_response(response)?;
                if !response["output"].is_null() {
                    output(response)?;
                }
                return Ok(true);
            }
            "response.failed" | "response.incomplete" => {
                check_response(response)?;
                return Err(INVALID);
            }
            "response.created"
            | "response.queued"
            | "response.in_progress"
            | "response.output_item.added"
            | "response.output_item.done"
            | "response.content_part.added"
            | "response.content_part.done"
            | "response.output_text.done"
            | "response.output_text.annotation.added"
            | "response.reasoning_text.delta"
            | "response.reasoning_text.done"
            | "response.reasoning_summary_text.delta"
            | "response.reasoning_summary_text.done"
            | "response.reasoning_summary_part.added"
            | "response.reasoning_summary_part.done" => {}
            _ => return Err(INVALID),
        }
        Ok(false)
    }
}

pub(super) async fn read(
    mut response: Response,
    provider: Provider,
    key: &str,
    send: impl FnMut(&str) -> Result<()>,
) -> Result<()> {
    if key.is_empty() || !key.is_ascii() {
        return Err(Error::Credentials);
    }
    let mut out = Output {
        key,
        send,
        pending: String::new(),
        size: 0,
        non_blank: false,
    };
    if response
        .headers()
        .get("content-type")
        .and_then(|v| v.to_str().ok())
        .is_some_and(|s| s.starts_with("application/json"))
    {
        let value = json_body(response, LIMIT).await?;
        match provider {
            Provider::OpenAI => out.push(&output(&value)?)?,
            Provider::OpenRouter => out.push(completion(&value, false)?)?,
        }
        return out.finish();
    }
    let mut line = Vec::new();
    let mut data = String::new();
    loop {
        let chunk = response.chunk().await.map_err(network_error)?;
        // An EOF cannot complete a truncated Responses event.
        if chunk.is_none() && provider == Provider::OpenAI {
            return Err(INVALID);
        }
        let bytes = chunk.as_deref().unwrap_or(b"\n\n");
        for part in bytes.split_inclusive(|&b| b == b'\n') {
            if line.len() + data.len() + part.len() > LIMIT {
                return Err(INVALID);
            }
            line.extend_from_slice(part);
            if !line.ends_with(b"\n") {
                continue;
            }
            let s = std::str::from_utf8(&line)
                .map_err(|_| INVALID)?
                .trim_end_matches(['\n', '\r']);
            if let Some(value) = s.strip_prefix("data:") {
                if !data.is_empty() {
                    data.push('\n')
                }
                data.push_str(value.trim());
            }
            if (s.is_empty() || provider == Provider::OpenRouter) && !data.is_empty() {
                if out.event(provider, &data)? {
                    return out.finish();
                }
                data.clear();
            }
            line.clear();
        }
        if chunk.is_none() {
            return Err(INVALID);
        }
    }
}
