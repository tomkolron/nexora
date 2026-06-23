use nexora_types::MqttMessage;
use rumqttc::{AsyncClient, Event, MqttOptions, Packet, QoS};
use std::sync::Arc;
use tauri::{AppHandle, Emitter, State};
use tokio::{sync::Mutex, task::AbortHandle};
use url::Url;

pub struct MqttState {
    client: Arc<Mutex<Option<AsyncClient>>>,
    /// AbortHandle for the background event-loop task.
    /// Stored so we can cancel it on reconnect or explicit disconnect, preventing
    /// leaked tasks that spin in a 5-second error-sleep loop indefinitely.
    task: Arc<Mutex<Option<AbortHandle>>>,
}

impl Default for MqttState {
    fn default() -> Self {
        Self {
            client: Arc::new(Mutex::new(None)),
            task: Arc::new(Mutex::new(None)),
        }
    }
}

/// Parse an MQTT broker URL into (host, port, tls).
///
/// Supports `mqtt://`, `mqtts://`, `ws://`, and `wss://` schemes.
/// For `mqtt`/`mqtts` the port is taken verbatim from the URL (or defaulted to
/// 1883/8883). For WebSocket schemes the port is also taken verbatim — no
/// heuristic remapping is applied.
fn ws_to_tcp(url: &str) -> (String, u16, bool) {
    if let Ok(u) = Url::parse(url) {
        let host = u.host_str().unwrap_or("localhost").to_string();
        match u.scheme() {
            "mqtt" => return (host, u.port().unwrap_or(1883), false),
            "mqtts" => return (host, u.port().unwrap_or(8883), true),
            // WebSocket MQTT: pass the port through to the TCP broker directly.
            // The broker must be reachable on the same port via plain TCP.
            "ws" => return (host, u.port().unwrap_or(1883), false),
            "wss" => return (host, u.port().unwrap_or(8883), true),
            _ => {}
        }
    }
    log::warn!("[MQTT] could not parse broker URL '{url}', falling back to localhost:1883");
    ("localhost".to_string(), 1883, false)
}

#[tauri::command]
pub async fn mqtt_connect(
    url: String,
    user_id: String,
    mqtt_secret: String,
    app: AppHandle,
    state: State<'_, MqttState>,
) -> Result<(), String> {
    // Abort any existing event-loop task before disconnecting the old client,
    // so the task doesn't keep the error-sleep loop running after we drop the client.
    if let Some(handle) = state.task.lock().await.take() {
        handle.abort();
    }

    {
        let mut guard = state.client.lock().await;
        if let Some(old) = guard.take() {
            let _ = old.disconnect().await;
        }
    }

    let (host, port, tls) = ws_to_tcp(&url);
    let client_id = format!(
        "nexora-app-{}-{}",
        &user_id[..8.min(user_id.len())],
        uuid::Uuid::new_v4()
    );

    let mut mqtt_opts = MqttOptions::new(&client_id, &host, port);
    mqtt_opts.set_credentials(&user_id, &mqtt_secret);
    mqtt_opts.set_keep_alive(std::time::Duration::from_secs(30));
    mqtt_opts.set_clean_session(true);

    if tls {
        mqtt_opts.set_transport(rumqttc::Transport::tls_with_default_config());
    }

    let (client, mut event_loop) = AsyncClient::new(mqtt_opts, 64);
    let subscribe_topic = format!("home/{user_id}/#");

    {
        let mut guard = state.client.lock().await;
        *guard = Some(client.clone());
    }

    let app_clone = app.clone();
    let join_handle = tokio::spawn(async move {
        loop {
            match event_loop.poll().await {
                Ok(Event::Incoming(Packet::ConnAck(_))) => {
                    log::info!("[MQTT] connected to {host}:{port}");
                    if let Err(e) = client.subscribe(&subscribe_topic, QoS::AtMostOnce).await {
                        log::error!("[MQTT] subscribe error: {e}");
                    }
                    let _ = app_clone.emit("mqtt://connected", ());
                }
                Ok(Event::Incoming(Packet::Publish(p))) => {
                    let topic = p.topic.clone();
                    let payload = String::from_utf8_lossy(&p.payload).to_string();
                    let _ = app_clone.emit("mqtt://message", MqttMessage { topic, payload });
                }
                Err(e) => {
                    log::warn!("[MQTT] error: {e}");
                    let _ = app_clone.emit("mqtt://disconnected", ());
                    tokio::time::sleep(std::time::Duration::from_secs(5)).await;
                }
                _ => {}
            }
        }
    });

    *state.task.lock().await = Some(join_handle.abort_handle());

    Ok(())
}

#[tauri::command]
pub async fn mqtt_publish(
    topic: String,
    payload: String,
    state: State<'_, MqttState>,
) -> Result<(), String> {
    let guard = state.client.lock().await;
    let client = guard
        .as_ref()
        .ok_or("MQTT not connected — message not sent")?;
    client
        .publish(&topic, QoS::AtMostOnce, false, payload.as_bytes())
        .await
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub async fn mqtt_disconnect(state: State<'_, MqttState>) -> Result<(), String> {
    // Abort the event-loop task first so it stops polling immediately.
    if let Some(handle) = state.task.lock().await.take() {
        handle.abort();
    }
    let mut guard = state.client.lock().await;
    if let Some(client) = guard.take() {
        let _ = client.disconnect().await;
    }
    Ok(())
}
