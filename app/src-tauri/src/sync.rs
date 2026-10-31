use crate::db::{self, DbPool};
use nexora_types::{Command, Device, Room, RoomComponent, SyncStatus};
use reqwest::Client;
use serde::{Deserialize, Serialize};
use std::sync::Arc;
use std::time::Duration;
use tauri::State;
use tokio::sync::Mutex;

pub struct SyncState {
    status: Arc<Mutex<SyncStatus>>,
}

impl Default for SyncState {
    fn default() -> Self {
        Self {
            status: Arc::new(Mutex::new(SyncStatus::Offline)),
        }
    }
}

// ── API response shapes (match backend JSON) ──────────────────────────────────

#[derive(Deserialize)]
struct ApiTemplate {
    id: String,
    user_id: String,
    name: String,
    position: i32,
}

#[derive(Deserialize)]
struct ApiComponent {
    id: String,
    template_id: String,
    component_type: String,
    label: String,
    topic_suffix: String,
    cmd_suffix: Option<String>,
    #[serde(default = "default_config")]
    config: String,
    grid_x: i32,
    grid_y: i32,
    grid_w: i32,
    grid_h: i32,
}

fn default_config() -> String {
    "{}".to_string()
}

#[derive(Deserialize)]
struct ApiDevice {
    id: String,
    user_id: String,
    template_id: Option<String>,
    name: String,
}

#[derive(Deserialize)]
struct ApiCommand {
    id: String,
    user_id: String,
    name: String,
    icon: String,
    color: String,
    actions: String,
    show_on_home: bool,
    created_at: Option<String>,
}

/// Response from GET /sync/snapshot
#[derive(Deserialize)]
struct SnapshotResponse {
    server_time: String,
    templates: Vec<ApiTemplate>,
    components: Vec<ApiComponent>,
    devices: Vec<ApiDevice>,
    commands: Vec<ApiCommand>,
    #[serde(default)]
    tombstones: Vec<ApiTombstone>,
}

#[derive(Deserialize)]
struct ApiTombstone {
    kind: String,
    entity_id: String,
}

/// Body for POST /sync/push
#[derive(Serialize)]
struct PushRequest<'a> {
    templates: &'a [db::DirtyRoom],
    components: &'a [db::DirtyComponent],
    devices: &'a [db::DirtyDevice],
    commands: &'a [db::DirtyCommand],
    deletes: &'a [db::DirtyDelete],
}

// ── Tauri commands ────────────────────────────────────────────────────────────

#[tauri::command]
pub async fn get_sync_status(state: State<'_, SyncState>) -> Result<SyncStatus, String> {
    Ok(state.status.lock().await.clone())
}

/// Push locally-dirty records to the backend, then pull a fresh snapshot.
/// This is the main sync entry point — call it on launch and on reconnect.
#[tauri::command]
pub async fn sync_now(
    api_base: String,
    token: String,
    // The home whose data to keep locally: a shared home's owner id. Local rows
    // carry the server's `user_id`, which is the home's id. Defaults to the
    // account's own home.
    home_id: Option<String>,
    pool: State<'_, DbPool>,
    sync_state: State<'_, SyncState>,
) -> Result<SyncStatus, String> {
    let pool = pool.0.clone();

    let client = Client::builder()
        .timeout(Duration::from_secs(10))
        .build()
        .map_err(|e| e.to_string())?;

    let health_url = format!("{api_base}/health");
    if client.get(&health_url).send().await.is_err() {
        *sync_state.status.lock().await = SyncStatus::Offline;
        return Ok(SyncStatus::Offline);
    }

    *sync_state.status.lock().await = SyncStatus::Syncing;
    let user_id = match user_id_from_token(&token) {
        Ok(user_id) => user_id,
        Err(e) => {
            log::warn!("[sync] invalid session token: {e}");
            *sync_state.status.lock().await = SyncStatus::Offline;
            return Ok(SyncStatus::Offline);
        }
    };

    let home = home_scope(home_id, &user_id);

    // Push dirty records first so the server has our local changes before we
    // overwrite anything with the pull.
    if let Err(e) = push_dirty_to_backend(&client, &api_base, &token, &pool, &home).await {
        log::warn!("[sync] push failed (continuing with pull): {e}");
        *sync_state.status.lock().await = SyncStatus::Offline;
        return Ok(SyncStatus::Offline);
    }

    let sync_key = sync_key(&user_id, &home);
    // Empty: a refused push reset it (see `push_dirty_to_backend`).
    let since = db::get_meta(&pool, &sync_key).await.filter(|s| !s.is_empty());
    let mut result = pull_from_backend(&client, &api_base, &token, &pool, &home, since.as_deref()).await;

    // A failed pull never advances last_synced_at, so an incremental request the
    // local database can't apply would fail identically on every future sync and
    // strand the user on stale or empty data. A full snapshot is always
    // self-consistent, so fall back to one instead of retrying the same window.
    if let (Err(e), Some(_)) = (&result, &since) {
        log::warn!("[sync] incremental pull failed ({e}); retrying with a full snapshot");
        result = pull_from_backend(&client, &api_base, &token, &pool, &home, None).await;
    }

    let status = match result {
        Ok(server_time) => {
            let _ = db::set_meta(&pool, &sync_key, &server_time).await;
            SyncStatus::Online
        }
        Err(e) => {
            log::warn!("[sync] pull failed: {e}");
            SyncStatus::Offline
        }
    };

    *sync_state.status.lock().await = status.clone();
    Ok(status)
}

/// Push locally-dirty records to the backend without doing a pull.
/// Useful for low-latency writes: mutate local → push → continue.
#[tauri::command]
pub async fn push_dirty(
    api_base: String,
    token: String,
    // See `sync_now`.
    home_id: Option<String>,
    pool: State<'_, DbPool>,
) -> Result<(), String> {
    let pool = pool.0.clone();
    let client = Client::builder()
        .timeout(Duration::from_secs(10))
        .build()
        .map_err(|e| e.to_string())?;
    let home = home_scope(home_id, &user_id_from_token(&token)?);
    push_dirty_to_backend(&client, &api_base, &token, &pool, &home)
        .await
        .map_err(|e| e.to_string())
}

// ── Internal push logic ───────────────────────────────────────────────────────

async fn push_dirty_to_backend(
    client: &Client,
    api_base: &str,
    token: &str,
    pool: &sqlx::Pool<sqlx::Sqlite>,
    home: &str,
) -> Result<(), String> {
    let user_id = home.to_string();
    let rooms = db::get_dirty_rooms(pool, &user_id)
        .await
        .map_err(|e| e.to_string())?;
    let components = db::get_dirty_components(pool, &user_id)
        .await
        .map_err(|e| e.to_string())?;
    let devices = db::get_dirty_devices(pool, &user_id)
        .await
        .map_err(|e| e.to_string())?;
    let commands = db::get_dirty_commands(pool, &user_id)
        .await
        .map_err(|e| e.to_string())?;
    let deletes = db::get_dirty_deletes(pool, &user_id)
        .await
        .map_err(|e| e.to_string())?;

    let total = rooms.len() + components.len() + devices.len() + commands.len() + deletes.len();
    if total == 0 {
        return Ok(());
    }

    log::info!(
        "[sync] pushing {total} dirty records (rooms={}, components={}, devices={}, commands={})",
        rooms.len(),
        components.len(),
        devices.len(),
        commands.len()
    );

    let body = PushRequest {
        templates: &rooms,
        components: &components,
        devices: &devices,
        commands: &commands,
        deletes: &deletes,
    };

    let res = client
        .post(format!("{api_base}/sync/push"))
        .header("Authorization", format!("Bearer {token}"))
        .json(&body)
        .send()
        .await
        .map_err(|e| e.to_string())?;

    // Refused (a member editing rooms, say): the server will never take these,
    // and retrying them forever would keep them on screen. Drop them and start
    // the next pull from a full snapshot, which puts back what the server has.
    if res.status() == reqwest::StatusCode::FORBIDDEN {
        log::warn!("[sync] push refused (403); discarding {total} local changes");
        db::clear_pushed_dirty(pool, &user_id, &rooms, &components, &devices, &commands, &deletes)
            .await
            .map_err(|e| e.to_string())?;
        let me = user_id_from_token(token)?;
        db::set_meta(pool, &sync_key(&me, home), "").await.map_err(|e| e.to_string())?;
        return Ok(());
    }
    if !res.status().is_success() {
        return Err(format!("push returned {}", res.status()));
    }

    db::clear_pushed_dirty(
        pool,
        &user_id,
        &rooms,
        &components,
        &devices,
        &commands,
        &deletes,
    )
    .await
    .map_err(|e| e.to_string())?;
    log::info!("[sync] push complete, dirty cleared");
    Ok(())
}

// ── Internal pull logic ───────────────────────────────────────────────────────

/// Pull a full snapshot from GET /sync/snapshot and upsert into local SQLite.
/// Returns the server_time string from the response to use as last_synced_at.
async fn pull_from_backend(
    client: &Client,
    api_base: &str,
    token: &str,
    pool: &sqlx::Pool<sqlx::Sqlite>,
    home: &str,
    since: Option<&str>,
) -> Result<String, String> {
    let user_id = home.to_string();
    let request = if let Some(since) = since {
        client
            .get(format!("{api_base}/sync/changes"))
            .query(&[("since", since)])
    } else {
        client.get(format!("{api_base}/sync/snapshot"))
    };
    let resp = request
        .header("Authorization", format!("Bearer {token}"))
        .send()
        .await
        .map_err(|e| e.to_string())?;
    // Report a clear cause instead of a confusing "error decoding response body"
    // when the server answers with a non-JSON error (e.g. 401 on a stale token).
    let status = resp.status();
    if !status.is_success() {
        return Err(format!("sync pull: HTTP {status}"));
    }
    let snap: SnapshotResponse = resp.json().await.map_err(|e| e.to_string())?;

    // ── Rooms ─────────────────────────────────────────────────────────────────

    let mut remote_room_ids: Vec<String> = Vec::with_capacity(snap.templates.len());
    for t in &snap.templates {
        remote_room_ids.push(t.id.clone());
        db::upsert_room(
            pool,
            &Room {
                id: t.id.clone(),
                user_id: t.user_id.clone(),
                name: t.name.clone(),
                position: t.position,
            },
            &t.user_id,
        )
        .await
        .map_err(|e| e.to_string())?;
    }
    if since.is_none() {
        db::delete_stale_rooms(pool, &user_id, &remote_room_ids)
            .await
            .map_err(|e| e.to_string())?;
    }

    // ── Components ────────────────────────────────────────────────────────────

    // `room_components.room_id` is a foreign key onto `rooms`, so a component
    // whose room we don't have would abort the whole pull — and since a failed
    // pull never advances last_synced_at, the same request would fail on every
    // subsequent sync, leaving the user permanently stuck on stale data. Skip
    // those rows instead; the next full snapshot reconciles them.
    let known_room_ids: std::collections::HashSet<String> = db::all_room_ids(pool)
        .await
        .map_err(|e| e.to_string())?
        .into_iter()
        .collect();

    let mut remote_component_ids: Vec<String> = Vec::with_capacity(snap.components.len());
    for c in &snap.components {
        if !known_room_ids.contains(&c.template_id) {
            log::warn!(
                "[sync] skipping component {} — its room {} is not in the local database",
                c.id,
                c.template_id
            );
            continue;
        }
        remote_component_ids.push(c.id.clone());
        db::upsert_room_component(
            pool,
            &RoomComponent {
                id: c.id.clone(),
                room_id: c.template_id.clone(),
                component_type: c.component_type.clone(),
                label: c.label.clone(),
                topic_suffix: c.topic_suffix.clone(),
                cmd_suffix: c.cmd_suffix.clone(),
                config: c.config.clone(),
                grid_x: c.grid_x,
                grid_y: c.grid_y,
                grid_w: c.grid_w,
                grid_h: c.grid_h,
            },
        )
        .await
        .map_err(|e| e.to_string())?;
    }
    if since.is_none() {
        db::delete_stale_room_components(pool, &user_id, &remote_component_ids)
            .await
            .map_err(|e| e.to_string())?;
    }

    // ── Devices ───────────────────────────────────────────────────────────────

    let mut remote_device_ids: Vec<String> = Vec::with_capacity(snap.devices.len());
    for d in &snap.devices {
        remote_device_ids.push(d.id.clone());
        db::upsert_device(
            pool,
            &Device {
                id: d.id.clone(),
                user_id: d.user_id.clone(),
                room_id: d.template_id.clone(),
                name: d.name.clone(),
            },
        )
        .await
        .map_err(|e| e.to_string())?;
    }
    if since.is_none() {
        db::delete_stale_devices(pool, &user_id, &remote_device_ids)
            .await
            .map_err(|e| e.to_string())?;
    }

    // ── Commands ──────────────────────────────────────────────────────────────

    let mut remote_command_ids: Vec<String> = Vec::with_capacity(snap.commands.len());
    for c in &snap.commands {
        remote_command_ids.push(c.id.clone());
        db::upsert_command(
            pool,
            &Command {
                id: c.id.clone(),
                user_id: c.user_id.clone(),
                name: c.name.clone(),
                icon: c.icon.clone(),
                color: c.color.clone(),
                actions: serde_json::from_str(&c.actions).unwrap_or_default(),
                show_on_home: c.show_on_home,
            },
            c.created_at.as_deref(),
        )
        .await
        .map_err(|e| e.to_string())?;
    }
    if since.is_none() {
        db::delete_stale_commands(pool, &user_id, &remote_command_ids)
            .await
            .map_err(|e| e.to_string())?;
    }

    for tombstone in &snap.tombstones {
        db::apply_tombstone(pool, &user_id, &tombstone.kind, &tombstone.entity_id)
            .await
            .map_err(|e| e.to_string())?;
    }

    Ok(snap.server_time)
}

/// Where the pull cursor lives. Per account and home: joining or leaving a
/// shared home starts from a full snapshot instead of a cursor from the other home.
fn sync_key(user_id: &str, home: &str) -> String {
    if home == user_id {
        format!("last_synced_at:{user_id}")
    } else {
        format!("last_synced_at:{user_id}:{home}")
    }
}

/// Whose rows the local database holds: the shared home's id, else the
/// account's own (its user id).
fn home_scope(home_id: Option<String>, user_id: &str) -> String {
    home_id.filter(|h| !h.is_empty()).unwrap_or_else(|| user_id.to_string())
}

fn user_id_from_token(token: &str) -> Result<String, String> {
    use base64::{
        engine::general_purpose::{URL_SAFE, URL_SAFE_NO_PAD},
        Engine as _,
    };

    // Session tokens are this app's own `{payload}.{signature}` format from
    // backend/src/tokens.rs::create_token — 2 parts, not a 3-part JWT. Part 0 is
    // base64(JSON {user_id, exp}); part 1 is the HMAC signature, not a JWT payload.
    let payload = token
        .split('.')
        .next()
        .filter(|p| !p.is_empty())
        .ok_or_else(|| "session token has no payload segment".to_string())?;
    let decoded = URL_SAFE_NO_PAD
        .decode(payload)
        .or_else(|_| URL_SAFE.decode(payload))
        .map_err(|e| format!("failed to decode session token: {e}"))?;
    let value: serde_json::Value = serde_json::from_slice(&decoded)
        .map_err(|e| format!("failed to parse session token: {e}"))?;
    value
        .get("user_id")
        .and_then(|v| v.as_str())
        .filter(|v| !v.is_empty())
        .map(ToString::to_string)
        .ok_or_else(|| "session token is missing user_id".to_string())
}
