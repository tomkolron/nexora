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
    pub credentials_fields: Vec<CredentialField>,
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
        .map_err(|e| format!("integration runner unavailable: {e}"))?;
    r.json().await.map_err(|e| e.to_string())
}

pub async fn validate(kind: &str, config: &serde_json::Value) -> Result<(), String> {
    let r = client()
        .post(format!("{}/plugins/{kind}/validate", url()))
        .json(&serde_json::json!({"config": config}))
        .send()
        .await
        .map_err(|e| format!("integration runner unavailable: {e}"))?;
    if r.status().is_success() {
        Ok(())
    } else {
        Err(r
            .text()
            .await
            .unwrap_or_else(|_| "validation failed".into()))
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
        .map_err(|e| format!("integration runner unavailable: {e}"))?;
    if r.status().is_success() {
        r.json().await.map_err(|e| e.to_string())
    } else {
        Err(r
            .text()
            .await
            .unwrap_or_else(|_| "device fetch failed".into()))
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
        .map_err(|e| format!("integration runner unavailable: {e}"))?;
    if r.status().is_success() {
        r.json().await.map_err(|e| e.to_string())
    } else {
        Err(r
            .text()
            .await
            .unwrap_or_else(|_| "state fetch failed".into()))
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
        .map_err(|e| format!("integration runner unavailable: {e}"))?;
    if r.status().is_success() {
        Ok(())
    } else {
        Err(r.text().await.unwrap_or_else(|_| "command failed".into()))
    }
}
