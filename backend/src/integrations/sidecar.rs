use reqwest::Client;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::OnceLock;

fn url() -> String {
    std::env::var("INTEGRATION_RUNNER_URL").unwrap_or_else(|_| "http://localhost:8765".to_string())
}

static SIDECAR_CLIENT: OnceLock<Client> = OnceLock::new();

fn client() -> &'static Client {
    SIDECAR_CLIENT.get_or_init(|| {
        Client::builder()
            .timeout(std::time::Duration::from_secs(30))
            .build()
            .expect("reqwest client")
    })
}

#[derive(Deserialize, Serialize, Clone)]
pub struct CredentialField {
    pub key: String,
    pub label: String,
    pub secret: bool,
    pub placeholder: String,
    pub required: bool,
}

#[derive(Deserialize, Serialize, Clone)]
pub struct PluginInfo {
    pub id: String,
    pub name: String,
    pub description: String,
    /// False when the runner lacks the plugin's optional Python library; the
    /// UI lists it greyed out with `unavailable_reason` instead of letting the
    /// user fill in credentials that can never be validated.
    #[serde(default = "default_true")]
    pub available: bool,
    #[serde(default)]
    pub unavailable_reason: Option<String>,
    pub credentials_fields: Vec<CredentialField>,
}

fn default_true() -> bool {
    true
}

/// User-facing message for a runner request that couldn't be sent at all.
fn unreachable(e: reqwest::Error) -> String {
    log::warn!("[integrations] runner request failed: {e}");
    "The integration service isn't reachable right now — try again in a moment".to_string()
}

/// Extracts the message from a failed runner response. FastAPI wraps errors as
/// `{"detail": "..."}`; forwarding that body verbatim put raw JSON in the UI.
pub fn error_message(body: &str, fallback: &str) -> String {
    let parsed: Option<serde_json::Value> = serde_json::from_str(body).ok();
    let detail = parsed
        .as_ref()
        .and_then(|v| v.get("detail").or_else(|| v.get("error")));
    match detail {
        Some(serde_json::Value::String(s)) if !s.trim().is_empty() => s.clone(),
        // Request-validation errors are a list of {loc, msg, …}.
        Some(serde_json::Value::Array(items)) => items
            .iter()
            .filter_map(|i| i.get("msg").and_then(|m| m.as_str()))
            .next()
            .map(str::to_string)
            .unwrap_or_else(|| fallback.to_string()),
        _ if parsed.is_none() && !body.trim().is_empty() && body.len() < 300 => {
            body.trim().to_string()
        }
        _ => fallback.to_string(),
    }
}

async fn failure(r: reqwest::Response, fallback: &str) -> String {
    let body = r.text().await.unwrap_or_default();
    error_message(&body, fallback)
}

#[derive(Deserialize)]
pub struct SidecarDevice {
    pub external_id: String,
    pub name: String,
    pub device_type: String,
    pub model: String,
}

pub async fn list_plugins() -> Result<Vec<PluginInfo>, String> {
    let r = client()
        .get(format!("{}/plugins", url()))
        .send()
        .await
        .map_err(unreachable)?;
    if !r.status().is_success() {
        return Err(failure(r, "couldn't load integrations").await);
    }
    r.json().await.map_err(|e| e.to_string())
}

pub async fn validate(kind: &str, config: &serde_json::Value) -> Result<(), String> {
    let r = client()
        .post(format!("{}/plugins/{kind}/validate", url()))
        .json(&serde_json::json!({"config": config}))
        .send()
        .await
        .map_err(unreachable)?;
    if r.status().is_success() {
        Ok(())
    } else {
        Err(failure(r, "validation failed").await)
    }
}

pub async fn list_devices(
    kind: &str,
    config: &serde_json::Value,
) -> Result<Vec<SidecarDevice>, String> {
    let r = client()
        .post(format!("{}/plugins/{kind}/devices", url()))
        .json(&serde_json::json!({"config": config}))
        .send()
        .await
        .map_err(unreachable)?;
    if r.status().is_success() {
        r.json().await.map_err(|e| e.to_string())
    } else {
        Err(failure(r, "device fetch failed").await)
    }
}

pub async fn get_states(
    kind: &str,
    config: &serde_json::Value,
    device_ids: &[String],
) -> Result<HashMap<String, String>, String> {
    let r = client()
        .post(format!("{}/plugins/{kind}/states", url()))
        .json(&serde_json::json!({"config": config, "device_ids": device_ids}))
        .send()
        .await
        .map_err(unreachable)?;
    if r.status().is_success() {
        r.json().await.map_err(|e| e.to_string())
    } else {
        Err(failure(r, "state fetch failed").await)
    }
}

pub async fn send_command(
    kind: &str,
    config: &serde_json::Value,
    device_id: &str,
    command: &str,
    params: serde_json::Value,
) -> Result<(), String> {
    let r = client()
        .post(format!("{}/plugins/{kind}/command", url()))
        .json(&serde_json::json!({
            "config": config,
            "device_id": device_id,
            "command": command,
            "params": params,
        }))
        .send()
        .await
        .map_err(unreachable)?;
    if r.status().is_success() {
        Ok(())
    } else {
        Err(failure(r, "command failed").await)
    }
}

#[cfg(test)]
mod tests {
    use super::error_message;

    #[test]
    fn unwraps_fastapi_detail() {
        assert_eq!(
            error_message(r#"{"detail":"Invalid API key"}"#, "x"),
            "Invalid API key"
        );
    }

    #[test]
    fn unwraps_request_validation_list() {
        let body =
            r#"{"detail":[{"loc":["body","config"],"msg":"Field required","type":"missing"}]}"#;
        assert_eq!(error_message(body, "x"), "Field required");
    }

    #[test]
    fn accepts_error_key_and_plain_text() {
        assert_eq!(error_message(r#"{"error":"nope"}"#, "x"), "nope");
        assert_eq!(error_message("Bad Gateway", "x"), "Bad Gateway");
    }

    #[test]
    fn falls_back_on_empty_or_unhelpful_bodies() {
        assert_eq!(error_message("", "validation failed"), "validation failed");
        assert_eq!(error_message(r#"{"detail":""}"#, "fb"), "fb");
        assert_eq!(error_message(r#"{"other":1}"#, "fb"), "fb");
        assert_eq!(error_message(&"x".repeat(500), "fb"), "fb");
    }
}
