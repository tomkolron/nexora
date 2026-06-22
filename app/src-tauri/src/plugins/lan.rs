use base64::Engine as _;
use hmac::{Hmac, Mac};
use nexora_types::{LanDevice, PingResult, SendCommandResult, StateUpdate};
use serde_json::{json, Value};
use sha2::Sha256;
use std::{
    collections::HashMap,
    net::SocketAddr,
    sync::Arc,
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter, State};
use tokio::{
    net::UdpSocket,
    sync::{oneshot, Mutex},
    task::AbortHandle,
};

type HmacSha256 = Hmac<Sha256>;

const PORT: u16 = 51999;
const DISCOVER_INTERVAL: Duration = Duration::from_secs(5);
const DEVICE_TIMEOUT: Duration = Duration::from_secs(10);
const RETRY_COUNT: usize = 3;
const RETRY_DELAY: Duration = Duration::from_millis(150);
const REPLY_TIMEOUT: Duration = Duration::from_millis(500);

// ── HKDF-SHA256 (matches NexoraLan.cpp / HmacAuth in Electron) ───────────────

fn hkdf_sha256(ikm: &[u8], salt: &[u8], info: &[u8], len: usize) -> Vec<u8> {
    // Extract
    let mut prk_mac = HmacSha256::new_from_slice(salt).unwrap();
    prk_mac.update(ikm);
    let prk = prk_mac.finalize().into_bytes();

    // Expand
    let mut t = Vec::new();
    let mut okm = Vec::new();
    let mut counter: u8 = 1;
    while okm.len() < len {
        let mut h = HmacSha256::new_from_slice(&prk).unwrap();
        h.update(&t);
        h.update(info);
        h.update(&[counter]);
        t = h.finalize().into_bytes().to_vec();
        okm.extend_from_slice(&t);
        counter += 1;
    }
    okm.truncate(len);
    okm
}

fn device_key(mqtt_secret: &str, device_id: &str) -> Vec<u8> {
    let ikm = mqtt_secret.as_bytes();
    let salt = [0u8; 32];
    let info = device_id.as_bytes();
    hkdf_sha256(ikm, &salt, info, 32)
}

fn compute_mac(mqtt_secret: &str, msg: &Value) -> String {
    let v = msg["v"].as_u64().unwrap_or(1);
    let t = msg["t"].as_str().unwrap_or("");
    let did = msg["did"].as_str().unwrap_or("");
    let uid = msg["uid"].as_str().unwrap_or("");
    let id = msg["id"].as_str().unwrap_or("");
    let ts = msg["ts"].as_u64().unwrap_or(0);
    let body_str = msg["body"].to_string();
    let payload = format!("{v}|{t}|{did}|{uid}|{id}|{ts}|{body_str}");

    let key = device_key(mqtt_secret, did);
    let mut mac = HmacSha256::new_from_slice(&key).unwrap();
    mac.update(payload.as_bytes());
    base64::engine::general_purpose::STANDARD.encode(mac.finalize().into_bytes())
}

fn short_id() -> String {
    uuid::Uuid::new_v4().to_string().replace('-', "")[..16].to_string()
}

fn unix_ts() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

// ── State ─────────────────────────────────────────────────────────────────────

struct LanInner {
    socket: Arc<UdpSocket>,
    user_id: String,
    mqtt_secret: String,
    known_devices: Mutex<HashMap<String, LanDevice>>,
    last_seen: Mutex<HashMap<String, Instant>>,
    pending: Mutex<HashMap<String, oneshot::Sender<Value>>>,
}

pub struct LanState {
    inner: Mutex<Option<Arc<LanInner>>>,
    abort: Mutex<Option<AbortHandle>>,
}

impl Default for LanState {
    fn default() -> Self {
        Self { inner: Mutex::new(None), abort: Mutex::new(None) }
    }
}

// ── Tauri commands ────────────────────────────────────────────────────────────

#[tauri::command]
pub async fn lan_start_discovery(
    user_id: String,
    mqtt_secret: String,
    app: AppHandle,
    state: State<'_, LanState>,
) -> Result<(), String> {
    // Stop any previous discovery.
    lan_stop_discovery(state.clone()).await?;

    let socket = UdpSocket::bind("0.0.0.0:0").await.map_err(|e| e.to_string())?;
    socket.set_broadcast(true).map_err(|e| e.to_string())?;
    let socket = Arc::new(socket);

    let inner = Arc::new(LanInner {
        socket: socket.clone(),
        user_id: user_id.clone(),
        mqtt_secret: mqtt_secret.clone(),
        known_devices: Mutex::new(HashMap::new()),
        last_seen: Mutex::new(HashMap::new()),
        pending: Mutex::new(HashMap::new()),
    });

    *state.inner.lock().await = Some(inner.clone());

    let handle = tokio::spawn(discovery_loop(inner, app)).abort_handle();
    *state.abort.lock().await = Some(handle);

    Ok(())
}

#[tauri::command]
pub async fn lan_stop_discovery(state: State<'_, LanState>) -> Result<(), String> {
    if let Some(handle) = state.abort.lock().await.take() {
        handle.abort();
    }
    *state.inner.lock().await = None;
    Ok(())
}

#[tauri::command]
pub async fn lan_send_command(
    device_id: String,
    ip: String,
    port: u16,
    key: String,
    payload: String,
    state: State<'_, LanState>,
) -> Result<SendCommandResult, String> {
    let inner = state.inner.lock().await.clone().ok_or("LAN not initialised")?;

    for attempt in 0..RETRY_COUNT {
        let result = do_send_command(&inner, &device_id, &ip, port, &key, &payload).await;
        if result.ok {
            return Ok(result);
        }
        if attempt < RETRY_COUNT - 1 {
            tokio::time::sleep(RETRY_DELAY).await;
        }
    }
    Ok(SendCommandResult { ok: false, rtt_ms: 0 })
}

#[tauri::command]
pub async fn lan_ping(
    device_id: String,
    ip: String,
    port: u16,
    state: State<'_, LanState>,
) -> Result<PingResult, String> {
    let inner = state.inner.lock().await.clone().ok_or("LAN not initialised")?;

    for attempt in 0..RETRY_COUNT {
        if let Some(result) = do_ping(&inner, &device_id, &ip, port).await {
            return Ok(result);
        }
        if attempt < RETRY_COUNT - 1 {
            tokio::time::sleep(RETRY_DELAY).await;
        }
    }
    Err("Ping failed (all retries exhausted)".into())
}

// ── Discovery loop ────────────────────────────────────────────────────────────

async fn discovery_loop(inner: Arc<LanInner>, app: AppHandle) {
    let mut broadcast_tick = tokio::time::interval(DISCOVER_INTERVAL);
    let mut buf = [0u8; 4096];

    loop {
        tokio::select! {
            _ = broadcast_tick.tick() => {
                send_discover(&inner).await;
                expire_devices(&inner, &app).await;
            }
            Ok((len, addr)) = inner.socket.recv_from(&mut buf) => {
                handle_packet(&inner, &app, &buf[..len], addr).await;
            }
        }
    }
}

async fn send_discover(inner: &LanInner) {
    let id = short_id();
    let ts = unix_ts();
    let msg = json!({
        "v": 1, "t": "DISCOVER",
        "uid": inner.user_id, "id": id, "ts": ts, "body": {}
    });
    let data = serde_json::to_vec(&msg).unwrap_or_default();
    let addr: SocketAddr = format!("255.255.255.255:{PORT}").parse().unwrap();
    let _ = inner.socket.send_to(&data, addr).await;
}

async fn expire_devices(inner: &LanInner, app: &AppHandle) {
    let now = Instant::now();
    let mut last_seen = inner.last_seen.lock().await;
    let mut known = inner.known_devices.lock().await;
    let expired: Vec<String> = last_seen
        .iter()
        .filter(|(_, &seen)| now.duration_since(seen) > DEVICE_TIMEOUT)
        .map(|(k, _)| k.clone())
        .collect();
    for did in expired {
        last_seen.remove(&did);
        if known.remove(&did).is_some() {
            let _ = app.emit("lan://device-lost", serde_json::json!({ "deviceId": did }));
        }
    }
}

async fn handle_packet(inner: &LanInner, app: &AppHandle, data: &[u8], _addr: SocketAddr) {
    let Ok(obj) = serde_json::from_slice::<Value>(data) else { return };
    match obj["t"].as_str().unwrap_or("") {
        "ANNOUNCE" => handle_announce(inner, app, &obj).await,
        "STATE" => handle_state(inner, app, &obj).await,
        "ACK" | "PONG" => {
            let id = obj["id"].as_str().unwrap_or("").to_string();
            let mut pending = inner.pending.lock().await;
            if let Some(tx) = pending.remove(&id) {
                let _ = tx.send(obj);
            }
        }
        _ => {}
    }
}

async fn handle_announce(inner: &LanInner, app: &AppHandle, obj: &Value) {
    let did = obj["did"].as_str().unwrap_or("").to_string();
    if did.is_empty() { return; }
    let b = &obj["body"];
    let device = LanDevice {
        device_id: did.clone(),
        ip: b["ip"].as_str().unwrap_or("").to_string(),
        port: b["port"].as_u64().unwrap_or(PORT as u64) as u16,
        fw: b["fw"].as_str().unwrap_or("").to_string(),
        caps: b["caps"].as_str().unwrap_or("").to_string(),
        name: b["name"].as_str().unwrap_or(&did[..8.min(did.len())]).to_string(),
    };
    let is_new = !inner.known_devices.lock().await.contains_key(&did);
    inner.known_devices.lock().await.insert(did.clone(), device.clone());
    inner.last_seen.lock().await.insert(did, Instant::now());
    if is_new {
        let _ = app.emit("lan://device-found", &device);
    }
}

async fn handle_state(_inner: &LanInner, app: &AppHandle, obj: &Value) {
    let did = obj["did"].as_str().unwrap_or("").to_string();
    let entries: HashMap<String, String> = obj["body"]["entries"]
        .as_object()
        .map(|m| {
            m.iter()
                .filter_map(|(k, v)| v.as_str().map(|s| (k.clone(), s.to_string())))
                .collect()
        })
        .unwrap_or_default();
    let update = StateUpdate { device_id: did, entries };
    let _ = app.emit("lan://state-update", &update);
}

// ── Command / ping helpers ────────────────────────────────────────────────────

async fn do_send_command(
    inner: &LanInner,
    device_id: &str,
    ip: &str,
    port: u16,
    key: &str,
    payload: &str,
) -> SendCommandResult {
    let id = short_id();
    let ts = unix_ts();
    let body = json!({ "key": key, "payload": payload });
    let mut msg = json!({
        "v": 1, "t": "CMD",
        "did": device_id, "uid": inner.user_id, "id": id, "ts": ts, "body": body
    });
    msg["mac"] = Value::String(compute_mac(&inner.mqtt_secret, &msg));

    let (tx, rx) = oneshot::channel::<Value>();
    inner.pending.lock().await.insert(id.clone(), tx);

    let data = serde_json::to_vec(&msg).unwrap_or_default();
    let addr: SocketAddr = format!("{ip}:{port}").parse().unwrap();
    let start = Instant::now();

    if inner.socket.send_to(&data, addr).await.is_err() {
        inner.pending.lock().await.remove(&id);
        return SendCommandResult { ok: false, rtt_ms: 0 };
    }

    match tokio::time::timeout(REPLY_TIMEOUT, rx).await {
        Ok(Ok(reply)) => SendCommandResult {
            ok: reply["body"]["ok"].as_bool().unwrap_or(false),
            rtt_ms: start.elapsed().as_millis() as u32,
        },
        _ => {
            inner.pending.lock().await.remove(&id);
            SendCommandResult { ok: false, rtt_ms: 0 }
        }
    }
}

async fn do_ping(inner: &LanInner, device_id: &str, ip: &str, port: u16) -> Option<PingResult> {
    let id = short_id();
    let ts = unix_ts();
    let mut msg = json!({
        "v": 1, "t": "PING",
        "did": device_id, "uid": inner.user_id, "id": id, "ts": ts, "body": {}
    });
    msg["mac"] = Value::String(compute_mac(&inner.mqtt_secret, &msg));

    let (tx, rx) = oneshot::channel::<Value>();
    inner.pending.lock().await.insert(id.clone(), tx);

    let data = serde_json::to_vec(&msg).unwrap_or_default();
    let addr: SocketAddr = format!("{ip}:{port}").parse().unwrap();
    let start = Instant::now();

    if inner.socket.send_to(&data, addr).await.is_err() {
        inner.pending.lock().await.remove(&id);
        return None;
    }

    match tokio::time::timeout(REPLY_TIMEOUT, rx).await {
        Ok(Ok(reply)) => Some(PingResult {
            rtt_ms: start.elapsed().as_millis() as u32,
            fw: reply["body"]["fw"].as_str().unwrap_or("").to_string(),
            uptime: reply["body"]["uptime"].as_u64().unwrap_or(0),
        }),
        _ => {
            inner.pending.lock().await.remove(&id);
            None
        }
    }
}
