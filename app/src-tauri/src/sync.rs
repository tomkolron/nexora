use crate::db::{self, DbPool};
use nexora_types::{Command, Device, Room, RoomComponent, SyncStatus};
use reqwest::Client;
use serde::Deserialize;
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
struct ApiTemplateWithComponents {
    #[allow(dead_code)]
    template: ApiTemplate,
    components: Vec<ApiComponent>,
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
}

// ── Tauri commands ────────────────────────────────────────────────────────────

#[tauri::command]
pub async fn get_sync_status(state: State<'_, SyncState>) -> Result<SyncStatus, String> {
    Ok(state.status.lock().await.clone())
}

/// Pull data from the backend API and upsert into local SQLite.
/// `api_base` — e.g. "http://localhost:8080"
/// `token`    — Bearer session token from the store
#[tauri::command]
pub async fn sync_now(
    api_base: String,
    token: String,
    pool: State<'_, DbPool>,
    sync_state: State<'_, SyncState>,
) -> Result<SyncStatus, String> {
    let pool = pool.0.clone();

    // Online check
    let client = Client::builder()
        .timeout(Duration::from_secs(5))
        .build()
        .map_err(|e| e.to_string())?;

    let health_url = format!("{api_base}/health");
    if client.get(&health_url).send().await.is_err() {
        *sync_state.status.lock().await = SyncStatus::Offline;
        return Ok(SyncStatus::Offline);
    }

    *sync_state.status.lock().await = SyncStatus::Syncing;

    let result = pull_from_backend(&client, &api_base, &token, &pool).await;

    let status = match result {
        Ok(()) => SyncStatus::Online,
        Err(e) => {
            log::warn!("[sync] pull failed: {e}");
            SyncStatus::Offline
        }
    };

    *sync_state.status.lock().await = status.clone();

    let ts = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
        .to_string();
    let _ = db::set_meta(&pool, "last_synced_at", &ts).await;

    Ok(status)
}

// ── Internal pull logic ───────────────────────────────────────────────────────

async fn pull_from_backend(
    client: &Client,
    api_base: &str,
    token: &str,
    pool: &sqlx::Pool<sqlx::Sqlite>,
) -> Result<(), String> {
    let auth = format!("Bearer {token}");

    // ── Rooms (templates) ─────────────────────────────────────────────────────

    let templates: Vec<ApiTemplate> = client
        .get(format!("{api_base}/templates"))
        .header("Authorization", &auth)
        .send()
        .await
        .map_err(|e| e.to_string())?
        .json()
        .await
        .map_err(|e| e.to_string())?;

    // Collect all remote room IDs so we can purge stale local records below.
    let mut remote_room_ids: Vec<String> = Vec::with_capacity(templates.len());
    // All remote component IDs across every room.
    let mut remote_component_ids: Vec<String> = Vec::new();

    for t in &templates {
        remote_room_ids.push(t.id.clone());

        let room = Room {
            id: t.id.clone(),
            user_id: t.user_id.clone(),
            name: t.name.clone(),
            position: t.position,
        };
        db::upsert_room(pool, &room, &t.user_id)
            .await
            .map_err(|e| e.to_string())?;

        // Fetch components for each template
        let detail: ApiTemplateWithComponents = client
            .get(format!("{api_base}/templates/{}", t.id))
            .header("Authorization", &auth)
            .send()
            .await
            .map_err(|e| e.to_string())?
            .json()
            .await
            .map_err(|e| e.to_string())?;

        for c in &detail.components {
            remote_component_ids.push(c.id.clone());
            let comp = RoomComponent {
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
            };
            db::upsert_room_component(pool, &comp)
                .await
                .map_err(|e| e.to_string())?;
        }
    }

    // Delete rooms no longer present on the server (cascade removes their components).
    db::delete_stale_rooms(pool, &remote_room_ids)
        .await
        .map_err(|e| e.to_string())?;
    // Delete components whose parent room still exists but the component was removed.
    db::delete_stale_room_components(pool, &remote_component_ids)
        .await
        .map_err(|e| e.to_string())?;

    // ── Devices ───────────────────────────────────────────────────────────────

    let devices: Vec<ApiDevice> = client
        .get(format!("{api_base}/devices"))
        .header("Authorization", &auth)
        .send()
        .await
        .map_err(|e| e.to_string())?
        .json()
        .await
        .map_err(|e| e.to_string())?;

    let remote_device_ids: Vec<String> = devices.iter().map(|d| d.id.clone()).collect();

    for d in &devices {
        let device = Device {
            id: d.id.clone(),
            user_id: d.user_id.clone(),
            room_id: d.template_id.clone(),
            name: d.name.clone(),
        };
        db::upsert_device(pool, &device)
            .await
            .map_err(|e| e.to_string())?;
    }

    db::delete_stale_devices(pool, &remote_device_ids)
        .await
        .map_err(|e| e.to_string())?;

    // ── Commands ──────────────────────────────────────────────────────────────

    let commands: Vec<ApiCommand> = client
        .get(format!("{api_base}/commands"))
        .header("Authorization", &auth)
        .send()
        .await
        .map_err(|e| e.to_string())?
        .json()
        .await
        .map_err(|e| e.to_string())?;

    let remote_command_ids: Vec<String> = commands.iter().map(|c| c.id.clone()).collect();

    for c in &commands {
        let actions = serde_json::from_str(&c.actions).unwrap_or_default();
        let cmd = Command {
            id: c.id.clone(),
            user_id: c.user_id.clone(),
            name: c.name.clone(),
            icon: c.icon.clone(),
            color: c.color.clone(),
            actions,
            show_on_home: c.show_on_home,
        };
        db::upsert_command(pool, &cmd)
            .await
            .map_err(|e| e.to_string())?;
    }

    db::delete_stale_commands(pool, &remote_command_ids)
        .await
        .map_err(|e| e.to_string())?;

    Ok(())
}
