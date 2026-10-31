use base64::Engine as _;
use hkdf::Hkdf;
use hmac::{Hmac, Mac};
use nexora_types::{LanDevice, PingResult, SendCommandResult, StateUpdate};
use serde_json::{json, Value};
use sha2::Sha256;
use std::{
    collections::HashMap,
    net::{Ipv4Addr, SocketAddr},
    sync::Arc,
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter, State};
use tokio::{
    net::UdpSocket,
    sync::{oneshot, Mutex},
    task::AbortHandle,
};

const TS_WINDOW: u64 = 30;
fn is_ts_valid(ts: u64) -> bool {
    let now = unix_ts();
    let diff = if ts > now { ts - now } else { now - ts };
    diff <= TS_WINDOW
}

/// Simple time-bounded dedup cache for LAN message IDs (matches firmware behaviour).
struct DedupCache {
    ids: HashMap<String, Instant>,
    max_size: usize,
    ttl: Duration,
}

impl DedupCache {
    fn new(max_size: usize, ttl: Duration) -> Self {
        Self {
            ids: HashMap::with_capacity(max_size),
            max_size,
            ttl,
        }
    }

    fn is_duplicate(&mut self, key: &str) -> bool {
        let now = Instant::now();
        self.ids.retain(|_, ts| now.duration_since(*ts) <= self.ttl);
        if self.ids.contains_key(key) {
            return true;
        }
        if self.ids.len() >= self.max_size {
            if let Some(oldest) = self.ids.iter().min_by_key(|e| e.1).map(|(k, _)| k.clone()) {
                self.ids.remove(&oldest);
            }
        }
        self.ids.insert(key.to_string(), now);
        false
    }
}

type HmacSha256 = Hmac<Sha256>;

const PORT: u16 = 51999;
const DISCOVER_INTERVAL: Duration = Duration::from_secs(3);
const DEVICE_TIMEOUT: Duration = Duration::from_secs(12);
const RETRY_COUNT: usize = 3;
const RETRY_DELAY: Duration = Duration::from_millis(100);
const REPLY_TIMEOUT: Duration = Duration::from_millis(400);

// ── HKDF-SHA256 key derivation ────────────────────────────────────────────────
//
// Derives a per-device HMAC key from the shared mqtt_secret using HKDF-SHA256.
// This mirrors NexoraLan.cpp / HmacAuth on the firmware side.
//
// Salt: all-zeros (32 bytes). RFC 5869 explicitly permits a zero salt when no
// out-of-band salt is available; it is equivalent to using HMAC-Hash(0^HashLen, IKM).
// The firmware uses the same all-zero salt, so this MUST match exactly.
// If the firmware is ever updated to use a non-zero salt, update this constant too.
const HKDF_SALT: [u8; 32] = [0u8; 32];

fn device_key(mqtt_secret: &str, device_id: &str) -> Vec<u8> {
    let hk = Hkdf::<Sha256>::new(Some(&HKDF_SALT), mqtt_secret.as_bytes());
    let mut okm = vec![0u8; 32];
    hk.expand(device_id.as_bytes(), &mut okm)
        .expect("HKDF expand: output length ≤ 255 * HashLen, always valid for 32 bytes");
    okm
}

/// The key a device signs with: its own LAN key, or for a device set up
/// before device logins, the owner's MQTT password.
fn secret_for<'a>(inner: &'a LanInner, device_id: &str) -> &'a str {
    inner.lan_keys.get(device_id).map(String::as_str).unwrap_or(&inner.mqtt_secret)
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

/// Verify the `mac` field on an inbound packet.
/// Returns `true` only when the packet carries a valid HMAC matching our secret.
/// Returns `false` (silently) if the `mac` field is absent or malformed —
/// callers are responsible for logging context-appropriate warnings.
/// Uses constant-time comparison via hmac::Mac::verify_slice to prevent timing attacks.
fn verify_mac(mqtt_secret: &str, msg: &Value) -> bool {
    let Some(claimed_b64) = msg["mac"].as_str() else {
        return false;
    };

    let Ok(claimed_bytes) = base64::engine::general_purpose::STANDARD.decode(claimed_b64) else {
        return false;
    };

    // Reconstruct the expected MAC and compare via HMAC verify_slice (constant-time).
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
    mac.verify_slice(&claimed_bytes).is_ok()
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
    lan_keys: HashMap<String, String>,
    known_devices: Mutex<HashMap<String, LanDevice>>,
    last_seen: Mutex<HashMap<String, Instant>>,
    pending: Mutex<HashMap<String, oneshot::Sender<Value>>>,
    dedup: Mutex<DedupCache>,
}

pub struct LanState {
    inner: Mutex<Option<Arc<LanInner>>>,
    abort: Mutex<Option<AbortHandle>>,
}

impl Default for LanState {
    fn default() -> Self {
        Self {
            inner: Mutex::new(None),
            abort: Mutex::new(None),
        }
    }
}

// ── Tauri commands ────────────────────────────────────────────────────────────

#[tauri::command]
pub async fn lan_start_discovery(
    user_id: String,
    mqtt_secret: String,
    lan_keys: Option<HashMap<String, String>>,
    app: AppHandle,
    state: State<'_, LanState>,
) -> Result<(), String> {
    // Stop any previous discovery.
    lan_stop_discovery(state.clone()).await?;

    let socket = UdpSocket::bind("0.0.0.0:0")
        .await
        .map_err(|e| e.to_string())?;
    socket.set_broadcast(true).map_err(|e| e.to_string())?;
    let socket = Arc::new(socket);

    let inner = Arc::new(LanInner {
        socket: socket.clone(),
        user_id: user_id.clone(),
        mqtt_secret: mqtt_secret.clone(),
        lan_keys: lan_keys.unwrap_or_default(),
        known_devices: Mutex::new(HashMap::new()),
        last_seen: Mutex::new(HashMap::new()),
        pending: Mutex::new(HashMap::new()),
        dedup: Mutex::new(DedupCache::new(64, Duration::from_secs(30))),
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
    let inner = state
        .inner
        .lock()
        .await
        .clone()
        .ok_or("LAN not initialised")?;

    for attempt in 0..RETRY_COUNT {
        let result = do_send_command(&inner, &device_id, &ip, port, &key, &payload).await;
        if result.ok {
            return Ok(result);
        }
        if attempt < RETRY_COUNT - 1 {
            tokio::time::sleep(RETRY_DELAY).await;
        }
    }
    Ok(SendCommandResult {
        ok: false,
        rtt_ms: 0,
    })
}

#[tauri::command]
pub async fn lan_ping(
    device_id: String,
    ip: String,
    port: u16,
    state: State<'_, LanState>,
) -> Result<PingResult, String> {
    let inner = state
        .inner
        .lock()
        .await
        .clone()
        .ok_or("LAN not initialised")?;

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

/// Returns all subnet-directed broadcast addresses for non-loopback IPv4 interfaces.
/// Falls back to the limited broadcast (255.255.255.255) if none are found.
/// On Android, 255.255.255.255 is often silently dropped by the WiFi stack; using
/// the directed broadcast (e.g. 192.168.1.255) travels reliably on WiFi interfaces.
fn broadcast_addrs() -> Vec<Ipv4Addr> {
    let mut out: Vec<Ipv4Addr> = if_addrs::get_if_addrs()
        .unwrap_or_default()
        .into_iter()
        .filter(|i| !i.is_loopback())
        .filter_map(|i| {
            if let if_addrs::IfAddr::V4(v4) = i.addr {
                let ip = u32::from(v4.ip);
                let mask = u32::from(v4.netmask);
                Some(Ipv4Addr::from(ip | !mask))
            } else {
                None
            }
        })
        .collect();

    if out.is_empty() {
        out.push(Ipv4Addr::new(255, 255, 255, 255));
    }
    out
}

async fn send_discover(inner: &LanInner) {
    let id = short_id();
    let ts = unix_ts();
    let msg = json!({
        "v": 1, "t": "DISCOVER",
        "uid": inner.user_id, "id": id, "ts": ts, "body": {}
    });
    let data = serde_json::to_vec(&msg).unwrap_or_default();
    for bcast in broadcast_addrs() {
        let addr = SocketAddr::new(bcast.into(), PORT);
        let _ = inner.socket.send_to(&data, addr).await;
    }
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
    let Ok(obj) = serde_json::from_slice::<Value>(data) else {
        return;
    };

    match obj["t"].as_str().unwrap_or("") {
        // ANNOUNCE is intentionally unauthenticated by the firmware — the device
        // sends it as a direct unicast reply to our DISCOVER broadcast. The firmware
        // only answers a DISCOVER that contains the correct uid (matching the device's
        // provisioned user), so only our user's devices ever reply. We accept any
        // ANNOUNCE with a non-empty `did` field; handle_announce rejects empty dids.
        "ANNOUNCE" => handle_announce(inner, app, &obj).await,
        // STATE, ACK, PONG are all MAC'd by the firmware — reject without a valid HMAC.
        "STATE" => {
            if !verify_mac(secret_for(inner, obj["did"].as_str().unwrap_or("")), &obj) {
                log::warn!("[lan] dropping STATE with invalid MAC");
                return;
            }
            let ts = obj["ts"].as_u64().unwrap_or(0);
            if !is_ts_valid(ts) {
                log::warn!("[lan] dropping STATE with stale timestamp");
                return;
            }
            let did = obj["did"].as_str().unwrap_or("").to_string();
            let id = obj["id"].as_str().unwrap_or("").to_string();
            let dedup_key = format!("{did}:{id}");
            {
                let mut dedup = inner.dedup.lock().await;
                if dedup.is_duplicate(&dedup_key) {
                    log::warn!("[lan] dropping duplicate STATE id={id}");
                    return;
                }
            }
            handle_state(inner, app, &obj).await
        }
        "ACK" | "PONG" => {
            if !verify_mac(secret_for(inner, obj["did"].as_str().unwrap_or("")), &obj) {
                log::warn!("[lan] dropping {:?} with invalid MAC", obj["t"].as_str());
                return;
            }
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
    if did.is_empty() {
        return;
    }
    let b = &obj["body"];
    let device = LanDevice {
        device_id: did.clone(),
        ip: b["ip"].as_str().unwrap_or("").to_string(),
        port: b["port"].as_u64().unwrap_or(PORT as u64) as u16,
        fw: b["fw"].as_str().unwrap_or("").to_string(),
        caps: b["caps"].as_str().unwrap_or("").to_string(),
        name: b["name"]
            .as_str()
            .unwrap_or(&did[..8.min(did.len())])
            .to_string(),
    };

    // Hold the lock across both the existence check and the insert so no other
    // task can race between the two operations and emit a duplicate device-found event.
    let is_new = {
        let mut known = inner.known_devices.lock().await;
        let is_new = !known.contains_key(&did);
        known.insert(did.clone(), device.clone());
        is_new
    };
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
    let update = StateUpdate {
        device_id: did,
        entries,
    };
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
    msg["mac"] = Value::String(compute_mac(secret_for(inner, device_id), &msg));

    let (tx, rx) = oneshot::channel::<Value>();
    inner.pending.lock().await.insert(id.clone(), tx);

    let data = serde_json::to_vec(&msg).unwrap_or_default();
    let addr: SocketAddr = match format!("{ip}:{port}").parse() {
        Ok(a) => a,
        Err(e) => {
            log::warn!("[lan] invalid device address '{ip}:{port}': {e}");
            inner.pending.lock().await.remove(&id);
            return SendCommandResult {
                ok: false,
                rtt_ms: 0,
            };
        }
    };
    let start = Instant::now();

    if inner.socket.send_to(&data, addr).await.is_err() {
        inner.pending.lock().await.remove(&id);
        return SendCommandResult {
            ok: false,
            rtt_ms: 0,
        };
    }

    match tokio::time::timeout(REPLY_TIMEOUT, rx).await {
        Ok(Ok(reply)) => SendCommandResult {
            ok: reply["body"]["ok"].as_bool().unwrap_or(false),
            rtt_ms: start.elapsed().as_millis() as u32,
        },
        _ => {
            inner.pending.lock().await.remove(&id);
            SendCommandResult {
                ok: false,
                rtt_ms: 0,
            }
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
    msg["mac"] = Value::String(compute_mac(secret_for(inner, device_id), &msg));

    let (tx, rx) = oneshot::channel::<Value>();
    inner.pending.lock().await.insert(id.clone(), tx);

    let data = serde_json::to_vec(&msg).unwrap_or_default();
    let addr: SocketAddr = match format!("{ip}:{port}").parse() {
        Ok(a) => a,
        Err(e) => {
            log::warn!("[lan] invalid device address '{ip}:{port}': {e}");
            inner.pending.lock().await.remove(&id);
            return None;
        }
    };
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

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn device_key_is_deterministic() {
        let k1 = device_key("secret123", "dev-1");
        let k2 = device_key("secret123", "dev-1");
        let k3 = device_key("secret123", "dev-2");
        assert_eq!(k1, k2);
        assert_eq!(k1.len(), 32);
        assert_ne!(k1, k3);
    }

    #[test]
    fn mac_roundtrip_and_tamper_detection() {
        let secret = "mqtt-secret";
        let msg = json!({
            "v": 1u64, "t": "CMD",
            "did": "dev-1", "uid": "user-a", "id": "abc", "ts": 1234567890u64,
            "body": { "key": "power", "payload": "on" }
        });
        let mac = compute_mac(secret, &msg);
        let mut signed = msg.clone();
        signed["mac"] = Value::String(mac.clone());

        assert!(verify_mac(secret, &signed));

        // Wrong secret
        assert!(!verify_mac("other-secret", &signed));

        // Missing mac field
        assert!(!verify_mac(secret, &msg));

        // Tampered payload
        let mut tampered = signed.clone();
        tampered["body"]["payload"] = "off".into();
        assert!(!verify_mac(secret, &tampered));
    }

    #[test]
    fn short_id_format() {
        let id = short_id();
        assert_eq!(id.len(), 16);
        assert!(id.chars().all(|c| c.is_ascii_alphanumeric()));
        assert_ne!(short_id(), short_id());
    }

    #[test]
    fn timestamp_validation() {
        let now = unix_ts();
        assert!(is_ts_valid(now));
        assert!(is_ts_valid(now + 10));
        assert!(is_ts_valid(now - 10));
        assert!(!is_ts_valid(now + 40));
        assert!(!is_ts_valid(now - 40));
    }

    #[test]
    fn dedup_cache_basic() {
        let mut cache = DedupCache::new(4, Duration::from_secs(1));
        assert!(!cache.is_duplicate("a"));
        assert!(cache.is_duplicate("a"));
        assert!(!cache.is_duplicate("b"));
        cache.is_duplicate("c");
        cache.is_duplicate("d");
        // Evicts oldest when at capacity
        assert!(!cache.is_duplicate("e"));
        // "a" might have been evicted; check that a new entry is accepted
        assert!(!cache.is_duplicate("f"));
    }
}

/// This device's IPv4 address on the local network, if it has a private one
/// (i.e. it's on a home Wi-Fi, not only mobile data). Presence setup matches it
/// against what the Wi-Fi watcher saw to find the phone's MAC, which Android
/// and iOS don't expose to apps.
///
/// Connecting a UDP socket sends nothing; it only makes the OS pick the
/// interface and source address it would route through.
#[tauri::command]
pub async fn lan_local_ip() -> Option<String> {
    let sock = UdpSocket::bind((Ipv4Addr::UNSPECIFIED, 0)).await.ok()?;
    sock.connect((Ipv4Addr::new(192, 0, 2, 1), 9)).await.ok()?;
    match sock.local_addr().ok()?.ip() {
        std::net::IpAddr::V4(ip) if ip.is_private() => Some(ip.to_string()),
        _ => None,
    }
}
