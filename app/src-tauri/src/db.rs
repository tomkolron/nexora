use nexora_types::{Command, Device, DeviceStateEntry, Room, RoomComponent};
use serde_json;
use sqlx::{sqlite::SqlitePoolOptions, FromRow, Pool, Sqlite};
use std::{path::Path, sync::Arc};
use tauri::State;

pub struct DbPool(pub Arc<Pool<Sqlite>>);

// ── Local row types with compile-time column mapping ─────────────────────────
// These mirror the public nexora-types structs but derive sqlx::FromRow so that
// column renames or reorders are caught at compile time rather than panicking at
// runtime via Row::get().

#[derive(FromRow)]
struct RoomRow {
    id: String,
    user_id: String,
    name: String,
    position: i32,
}

impl From<RoomRow> for Room {
    fn from(r: RoomRow) -> Self {
        Room {
            id: r.id,
            user_id: r.user_id,
            name: r.name,
            position: r.position,
        }
    }
}

#[derive(FromRow)]
struct RoomComponentRow {
    id: String,
    room_id: String,
    component_type: String,
    label: String,
    topic_suffix: String,
    cmd_suffix: Option<String>,
    config: String,
    grid_x: i32,
    grid_y: i32,
    grid_w: i32,
    grid_h: i32,
}

impl From<RoomComponentRow> for RoomComponent {
    fn from(r: RoomComponentRow) -> Self {
        RoomComponent {
            id: r.id,
            room_id: r.room_id,
            component_type: r.component_type,
            label: r.label,
            topic_suffix: r.topic_suffix,
            cmd_suffix: r.cmd_suffix,
            config: r.config,
            grid_x: r.grid_x,
            grid_y: r.grid_y,
            grid_w: r.grid_w,
            grid_h: r.grid_h,
        }
    }
}

#[derive(FromRow)]
struct DeviceRow {
    id: String,
    user_id: String,
    room_id: Option<String>,
    name: String,
}

impl From<DeviceRow> for Device {
    fn from(r: DeviceRow) -> Self {
        Device {
            id: r.id,
            user_id: r.user_id,
            room_id: r.room_id,
            name: r.name,
        }
    }
}

#[derive(FromRow)]
struct DeviceStateRow {
    device_id: String,
    key: String,
    value: String,
    updated_at: i64,
}

impl From<DeviceStateRow> for DeviceStateEntry {
    fn from(r: DeviceStateRow) -> Self {
        DeviceStateEntry {
            device_id: r.device_id,
            key: r.key,
            value: r.value,
            updated_at: r.updated_at,
        }
    }
}

// Commands are kept as manual mapping because `actions` requires JSON deserialization
// which FromRow can't do transparently for a HashMap field.

pub async fn open(path: &Path) -> Result<Pool<Sqlite>, sqlx::Error> {
    // percent-encode the path so spaces and special characters in usernames
    // (e.g. "My Name" on Windows/macOS) produce a valid SQLite URL.
    let encoded: String = path
        .to_str()
        .unwrap_or("")
        .chars()
        .flat_map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '/' | '.' | '_' | '-' | ':' | '\\') {
                vec![c]
            } else {
                // percent-encode the UTF-8 bytes of the character
                c.to_string()
                    .as_bytes()
                    .iter()
                    .flat_map(|b| format!("%{b:02X}").chars().collect::<Vec<_>>())
                    .collect()
            }
        })
        .collect();
    let url = format!("sqlite://{encoded}?mode=rwc");
    let pool = SqlitePoolOptions::new()
        .max_connections(4)
        .connect(&url)
        .await?;
    sqlx::migrate!("./migrations").run(&pool).await?;
    Ok(pool)
}

// ── Read commands (called by frontend via invoke) ─────────────────────────────

#[tauri::command]
pub async fn get_rooms(user_id: String, pool: State<'_, DbPool>) -> Result<Vec<Room>, String> {
    let rows: Vec<RoomRow> =
        sqlx::query_as("SELECT id, user_id, name, position FROM rooms WHERE user_id = ? AND deleted = 0 ORDER BY position")
            .bind(&user_id)
            .fetch_all(pool.0.as_ref())
            .await
            .map_err(|e| e.to_string())?;

    Ok(rows.into_iter().map(Room::from).collect())
}

#[tauri::command]
pub async fn get_room_with_components(
    room_id: String,
    user_id: String,
    pool: State<'_, DbPool>,
) -> Result<(Room, Vec<RoomComponent>), String> {
    let row: RoomRow = sqlx::query_as("SELECT id, user_id, name, position FROM rooms WHERE id = ? AND user_id = ? AND deleted = 0")
        .bind(&room_id)
        .bind(&user_id)
        .fetch_one(pool.0.as_ref())
        .await
        .map_err(|e| e.to_string())?;
    let room = Room::from(row);

    let comp_rows: Vec<RoomComponentRow> = sqlx::query_as(
        "SELECT id, room_id, component_type, label, topic_suffix, cmd_suffix, config,
                grid_x, grid_y, grid_w, grid_h
           FROM room_components WHERE room_id = ? AND deleted = 0",
    )
    .bind(&room_id)
    .fetch_all(pool.0.as_ref())
    .await
    .map_err(|e| e.to_string())?;

    Ok((
        room,
        comp_rows.into_iter().map(RoomComponent::from).collect(),
    ))
}

#[tauri::command]
pub async fn get_devices(user_id: String, pool: State<'_, DbPool>) -> Result<Vec<Device>, String> {
    let rows: Vec<DeviceRow> = sqlx::query_as(
        "SELECT id, user_id, room_id, name FROM devices WHERE user_id = ? AND deleted = 0",
    )
    .bind(&user_id)
    .fetch_all(pool.0.as_ref())
    .await
    .map_err(|e| e.to_string())?;

    Ok(rows.into_iter().map(Device::from).collect())
}

#[tauri::command]
pub async fn get_commands(
    user_id: String,
    pool: State<'_, DbPool>,
) -> Result<Vec<Command>, String> {
    // Commands need manual mapping because the `actions` field requires JSON
    // deserialization from TEXT, which sqlx::FromRow cannot do automatically.
    use sqlx::Row;
    let rows =
        sqlx::query("SELECT id, user_id, name, icon, color, actions, show_on_home FROM commands WHERE user_id = ? AND deleted = 0 ORDER BY created_at ASC, id ASC")
            .bind(&user_id)
            .fetch_all(pool.0.as_ref())
            .await
            .map_err(|e| e.to_string())?;

    rows.into_iter()
        .map(|r| {
            let actions_str: String = r.get("actions");
            let actions = serde_json::from_str(&actions_str).unwrap_or_default();
            let show: i64 = r.get("show_on_home");
            Ok(Command {
                id: r.get("id"),
                user_id: r.get("user_id"),
                name: r.get("name"),
                icon: r.get("icon"),
                color: r.get("color"),
                actions,
                show_on_home: show != 0,
            })
        })
        .collect()
}

#[tauri::command]
pub async fn get_device_states(
    device_id: String,
    pool: State<'_, DbPool>,
) -> Result<Vec<DeviceStateEntry>, String> {
    let rows: Vec<DeviceStateRow> = sqlx::query_as(
        "SELECT device_id, key, value, updated_at FROM device_states WHERE device_id = ?",
    )
    .bind(&device_id)
    .fetch_all(pool.0.as_ref())
    .await
    .map_err(|e| e.to_string())?;

    Ok(rows.into_iter().map(DeviceStateEntry::from).collect())
}

#[tauri::command]
pub async fn upsert_device_state(
    device_id: String,
    key: String,
    value: String,
    pool: State<'_, DbPool>,
) -> Result<(), String> {
    let ts = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs() as i64;

    sqlx::query(
        "INSERT INTO device_states (device_id, key, value, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(device_id, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
    )
    .bind(&device_id)
    .bind(&key)
    .bind(&value)
    .bind(ts)
    .execute(pool.0.as_ref())
    .await
    .map_err(|e| e.to_string())?;

    Ok(())
}

// ── Write helpers (used by sync engine) ──────────────────────────────────────

pub async fn upsert_room(
    pool: &Pool<Sqlite>,
    room: &Room,
    user_id: &str,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        "INSERT INTO rooms (id, user_id, name, position, dirty)
         VALUES (?, ?, ?, ?, 0)
         ON CONFLICT(id) DO UPDATE SET name = excluded.name, position = excluded.position,
             deleted = 0, dirty = 0 WHERE dirty = 0",
    )
    .bind(&room.id)
    .bind(user_id)
    .bind(&room.name)
    .bind(room.position)
    .execute(pool)
    .await?;
    Ok(())
}

pub async fn upsert_room_component(
    pool: &Pool<Sqlite>,
    c: &RoomComponent,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        "INSERT INTO room_components
             (id, room_id, component_type, label, topic_suffix, cmd_suffix, config,
              grid_x, grid_y, grid_w, grid_h, dirty)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)
         ON CONFLICT(id) DO UPDATE SET
             component_type = excluded.component_type, label = excluded.label,
             topic_suffix = excluded.topic_suffix, cmd_suffix = excluded.cmd_suffix,
             config = excluded.config,
             grid_x = excluded.grid_x, grid_y = excluded.grid_y,
             grid_w = excluded.grid_w, grid_h = excluded.grid_h, deleted = 0,
             dirty = 0 WHERE dirty = 0",
    )
    .bind(&c.id)
    .bind(&c.room_id)
    .bind(&c.component_type)
    .bind(&c.label)
    .bind(&c.topic_suffix)
    .bind(&c.cmd_suffix)
    .bind(&c.config)
    .bind(c.grid_x)
    .bind(c.grid_y)
    .bind(c.grid_w)
    .bind(c.grid_h)
    .execute(pool)
    .await?;
    Ok(())
}

pub async fn upsert_device(pool: &Pool<Sqlite>, device: &Device) -> Result<(), sqlx::Error> {
    sqlx::query(
        "INSERT INTO devices (id, user_id, room_id, name, dirty)
         VALUES (?, ?, ?, ?, 0)
         ON CONFLICT(id) DO UPDATE SET name = excluded.name, room_id = excluded.room_id,
             deleted = 0, dirty = 0 WHERE dirty = 0",
    )
    .bind(&device.id)
    .bind(&device.user_id)
    .bind(&device.room_id)
    .bind(&device.name)
    .execute(pool)
    .await?;
    Ok(())
}

pub async fn upsert_command(
    pool: &Pool<Sqlite>,
    cmd: &Command,
    created_at: Option<&str>,
) -> Result<(), sqlx::Error> {
    let actions_str = serde_json::to_string(&cmd.actions).unwrap_or_default();
    let created_at = created_at.unwrap_or("");
    sqlx::query(
        "INSERT INTO commands (id, user_id, name, icon, color, actions, show_on_home, created_at, dirty)
         VALUES (?, ?, ?, ?, ?, ?, ?, COALESCE(NULLIF(?, ''), CURRENT_TIMESTAMP), 0)
         ON CONFLICT(id) DO UPDATE SET name = excluded.name, icon = excluded.icon,
             color = excluded.color, actions = excluded.actions,
             show_on_home = excluded.show_on_home, created_at = excluded.created_at, deleted = 0,
             dirty = 0 WHERE dirty = 0",
    )
    .bind(&cmd.id)
    .bind(&cmd.user_id)
    .bind(&cmd.name)
    .bind(&cmd.icon)
    .bind(&cmd.color)
    .bind(&actions_str)
    .bind(cmd.show_on_home as i32)
    .bind(created_at)
    .execute(pool)
    .await?;
    Ok(())
}

#[allow(dead_code)]
pub async fn get_meta(pool: &Pool<Sqlite>, key: &str) -> Option<String> {
    use sqlx::Row;
    sqlx::query("SELECT value FROM sync_meta WHERE key = ?")
        .bind(key)
        .fetch_optional(pool)
        .await
        .ok()
        .flatten()
        .map(|r| r.get("value"))
}

/// Every room id currently stored locally. `room_components.room_id` has a
/// foreign key onto `rooms`, so the pull uses this to drop components whose
/// parent room isn't present rather than letting one bad row abort the sync.
pub async fn all_room_ids(pool: &Pool<Sqlite>) -> Result<Vec<String>, sqlx::Error> {
    use sqlx::Row;
    let rows = sqlx::query("SELECT id FROM rooms").fetch_all(pool).await?;
    Ok(rows.iter().map(|r| r.get("id")).collect())
}

pub async fn set_meta(pool: &Pool<Sqlite>, key: &str, value: &str) -> Result<(), sqlx::Error> {
    sqlx::query(
        "INSERT INTO sync_meta (key, value) VALUES (?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    )
    .bind(key)
    .bind(value)
    .execute(pool)
    .await?;
    Ok(())
}

// ── Local write commands (dirty=1 so push-back sync picks them up) ───────────

#[tauri::command]
pub async fn local_upsert_room(
    id: String,
    user_id: String,
    name: String,
    position: i32,
    pool: State<'_, DbPool>,
) -> Result<(), String> {
    sqlx::query(
        "INSERT INTO rooms (id, user_id, name, position, dirty)
         VALUES (?, ?, ?, ?, 1)
         ON CONFLICT(id) DO UPDATE SET name = excluded.name, position = excluded.position, dirty = 1",
    )
    .bind(&id)
    .bind(&user_id)
    .bind(&name)
    .bind(position)
    .execute(pool.0.as_ref())
    .await
    .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub async fn local_reorder_rooms(
    ids: Vec<String>,
    user_id: String,
    pool: State<'_, DbPool>,
) -> Result<(), String> {
    for (i, id) in ids.iter().enumerate() {
        sqlx::query("UPDATE rooms SET position = ?, dirty = 1 WHERE id = ? AND user_id = ?")
            .bind(i as i32)
            .bind(id)
            .bind(&user_id)
            .execute(pool.0.as_ref())
            .await
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub async fn local_upsert_component(
    id: String,
    room_id: String,
    component_type: String,
    label: String,
    topic_suffix: String,
    cmd_suffix: Option<String>,
    config: String,
    grid_x: i32,
    grid_y: i32,
    grid_w: i32,
    grid_h: i32,
    pool: State<'_, DbPool>,
) -> Result<(), String> {
    sqlx::query(
        "INSERT INTO room_components
             (id, room_id, component_type, label, topic_suffix, cmd_suffix,
              config, grid_x, grid_y, grid_w, grid_h, dirty)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
         ON CONFLICT(id) DO UPDATE SET
             room_id = COALESCE(NULLIF(excluded.room_id, ''), room_id),
             component_type = excluded.component_type, label = excluded.label,
             topic_suffix = excluded.topic_suffix, cmd_suffix = excluded.cmd_suffix,
             config = excluded.config,
             grid_x = excluded.grid_x, grid_y = excluded.grid_y,
             grid_w = excluded.grid_w, grid_h = excluded.grid_h, dirty = 1",
    )
    .bind(&id)
    .bind(&room_id)
    .bind(&component_type)
    .bind(&label)
    .bind(&topic_suffix)
    .bind(&cmd_suffix)
    .bind(&config)
    .bind(grid_x)
    .bind(grid_y)
    .bind(grid_w)
    .bind(grid_h)
    .execute(pool.0.as_ref())
    .await
    .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub async fn local_upsert_device(
    id: String,
    user_id: String,
    name: String,
    room_id: Option<String>,
    pool: State<'_, DbPool>,
) -> Result<(), String> {
    sqlx::query(
        "INSERT INTO devices (id, user_id, name, room_id, dirty)
         VALUES (?, ?, ?, ?, 1)
         ON CONFLICT(id) DO UPDATE SET name = excluded.name, room_id = excluded.room_id, dirty = 1",
    )
    .bind(&id)
    .bind(&user_id)
    .bind(&name)
    .bind(&room_id)
    .execute(pool.0.as_ref())
    .await
    .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub async fn local_upsert_command(
    id: String,
    user_id: String,
    name: String,
    icon: String,
    color: String,
    actions: String,
    show_on_home: bool,
    pool: State<'_, DbPool>,
) -> Result<(), String> {
    sqlx::query(
        "INSERT INTO commands (id, user_id, name, icon, color, actions, show_on_home, created_at, dirty)
         VALUES (?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP, 1)
         ON CONFLICT(id) DO UPDATE SET name = excluded.name, icon = excluded.icon,
             color = excluded.color, actions = excluded.actions,
             show_on_home = excluded.show_on_home, dirty = 1",
    )
    .bind(&id)
    .bind(&user_id)
    .bind(&name)
    .bind(&icon)
    .bind(&color)
    .bind(&actions)
    .bind(show_on_home as i32)
    .execute(pool.0.as_ref())
    .await
    .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub async fn local_delete_room(
    id: String,
    user_id: String,
    pool: State<'_, DbPool>,
) -> Result<(), String> {
    sqlx::query("UPDATE rooms SET deleted = 1, dirty = 1 WHERE id = ? AND user_id = ?")
        .bind(&id)
        .bind(&user_id)
        .execute(pool.0.as_ref())
        .await
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub async fn local_delete_component(
    id: String,
    user_id: String,
    pool: State<'_, DbPool>,
) -> Result<(), String> {
    sqlx::query("UPDATE room_components SET deleted = 1, dirty = 1 WHERE id = ? AND room_id IN (SELECT id FROM rooms WHERE user_id = ?)")
        .bind(&id)
        .bind(&user_id)
        .execute(pool.0.as_ref())
        .await
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub async fn local_delete_device(
    id: String,
    user_id: String,
    pool: State<'_, DbPool>,
) -> Result<(), String> {
    sqlx::query("UPDATE devices SET deleted = 1, dirty = 1 WHERE id = ? AND user_id = ?")
        .bind(&id)
        .bind(&user_id)
        .execute(pool.0.as_ref())
        .await
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub async fn local_delete_command(
    id: String,
    user_id: String,
    pool: State<'_, DbPool>,
) -> Result<(), String> {
    sqlx::query("UPDATE commands SET deleted = 1, dirty = 1 WHERE id = ? AND user_id = ?")
        .bind(&id)
        .bind(&user_id)
        .execute(pool.0.as_ref())
        .await
        .map_err(|e| e.to_string())?;
    Ok(())
}

// ── Dirty-record helpers (push-back sync) ────────────────────────────────────

#[derive(serde::Serialize)]
pub struct DirtyRoom {
    pub id: String,
    pub name: String,
    pub position: i32,
}

#[derive(serde::Serialize)]
pub struct DirtyComponent {
    pub id: String,
    pub template_id: String,
    pub component_type: String,
    pub label: String,
    pub topic_suffix: String,
    pub cmd_suffix: Option<String>,
    pub config: String,
    pub grid_x: i32,
    pub grid_y: i32,
    pub grid_w: i32,
    pub grid_h: i32,
}

#[derive(serde::Serialize)]
pub struct DirtyDevice {
    pub id: String,
    pub name: String,
    pub template_id: Option<String>,
}

#[derive(serde::Serialize)]
pub struct DirtyCommand {
    pub id: String,
    pub name: String,
    pub icon: String,
    pub color: String,
    pub actions: String,
    pub show_on_home: bool,
}

#[derive(serde::Serialize)]
pub struct DirtyDelete {
    pub kind: String,
    pub id: String,
}

pub async fn get_dirty_rooms(
    pool: &Pool<Sqlite>,
    user_id: &str,
) -> Result<Vec<DirtyRoom>, sqlx::Error> {
    use sqlx::Row;
    let rows = sqlx::query(
        "SELECT id, name, position FROM rooms WHERE user_id = ? AND dirty = 1 AND deleted = 0",
    )
    .bind(user_id)
    .fetch_all(pool)
    .await?;
    Ok(rows
        .into_iter()
        .map(|r| DirtyRoom {
            id: r.get("id"),
            name: r.get("name"),
            position: r.get("position"),
        })
        .collect())
}

pub async fn get_dirty_components(
    pool: &Pool<Sqlite>,
    user_id: &str,
) -> Result<Vec<DirtyComponent>, sqlx::Error> {
    use sqlx::Row;
    let rows = sqlx::query(
        "SELECT id, room_id, component_type, label, topic_suffix, cmd_suffix,
                config, grid_x, grid_y, grid_w, grid_h
         FROM room_components WHERE dirty = 1 AND deleted = 0
           AND room_id IN (SELECT id FROM rooms WHERE user_id = ?)",
    )
    .bind(user_id)
    .fetch_all(pool)
    .await?;
    Ok(rows
        .into_iter()
        .map(|r| DirtyComponent {
            id: r.get("id"),
            template_id: r.get("room_id"),
            component_type: r.get("component_type"),
            label: r.get("label"),
            topic_suffix: r.get("topic_suffix"),
            cmd_suffix: r.get("cmd_suffix"),
            config: r.get("config"),
            grid_x: r.get("grid_x"),
            grid_y: r.get("grid_y"),
            grid_w: r.get("grid_w"),
            grid_h: r.get("grid_h"),
        })
        .collect())
}

pub async fn get_dirty_devices(
    pool: &Pool<Sqlite>,
    user_id: &str,
) -> Result<Vec<DirtyDevice>, sqlx::Error> {
    use sqlx::Row;
    let rows = sqlx::query(
        "SELECT id, name, room_id FROM devices WHERE user_id = ? AND dirty = 1 AND deleted = 0",
    )
    .bind(user_id)
    .fetch_all(pool)
    .await?;
    Ok(rows
        .into_iter()
        .map(|r| DirtyDevice {
            id: r.get("id"),
            name: r.get("name"),
            template_id: r.get("room_id"),
        })
        .collect())
}

pub async fn get_dirty_commands(
    pool: &Pool<Sqlite>,
    user_id: &str,
) -> Result<Vec<DirtyCommand>, sqlx::Error> {
    use sqlx::Row;
    let rows = sqlx::query(
        "SELECT id, name, icon, color, actions, show_on_home FROM commands WHERE user_id = ? AND dirty = 1 AND deleted = 0",
    )
    .bind(user_id)
    .fetch_all(pool)
    .await?;
    Ok(rows
        .into_iter()
        .map(|r| {
            let show: i64 = r.get("show_on_home");
            DirtyCommand {
                id: r.get("id"),
                name: r.get("name"),
                icon: r.get("icon"),
                color: r.get("color"),
                actions: r.get("actions"),
                show_on_home: show != 0,
            }
        })
        .collect())
}

pub async fn clear_pushed_dirty(
    pool: &Pool<Sqlite>,
    user_id: &str,
    rooms: &[DirtyRoom],
    components: &[DirtyComponent],
    devices: &[DirtyDevice],
    commands: &[DirtyCommand],
    deletes: &[DirtyDelete],
) -> Result<(), sqlx::Error> {
    for r in rooms {
        sqlx::query("UPDATE rooms SET dirty = 0 WHERE id = ? AND user_id = ? AND deleted = 0")
            .bind(&r.id)
            .bind(user_id)
            .execute(pool)
            .await?;
    }
    for c in components {
        sqlx::query("UPDATE room_components SET dirty = 0 WHERE id = ? AND room_id IN (SELECT id FROM rooms WHERE user_id = ?) AND deleted = 0").bind(&c.id).bind(user_id).execute(pool).await?;
    }
    for d in devices {
        sqlx::query("UPDATE devices SET dirty = 0 WHERE id = ? AND user_id = ? AND deleted = 0")
            .bind(&d.id)
            .bind(user_id)
            .execute(pool)
            .await?;
    }
    for c in commands {
        sqlx::query("UPDATE commands SET dirty = 0 WHERE id = ? AND user_id = ? AND deleted = 0")
            .bind(&c.id)
            .bind(user_id)
            .execute(pool)
            .await?;
    }
    for d in deletes {
        let table = match d.kind.as_str() {
            "templates" => "rooms",
            "components" => "room_components",
            "devices" => "devices",
            "commands" => "commands",
            _ => continue,
        };
        let owner_filter = if table == "room_components" {
            " AND room_id IN (SELECT id FROM rooms WHERE user_id = ?)"
        } else {
            " AND user_id = ?"
        };
        sqlx::query(&format!(
            "DELETE FROM {table} WHERE id = ? AND deleted = 1{owner_filter}"
        ))
        .bind(&d.id)
        .bind(user_id)
        .execute(pool)
        .await?;
    }
    Ok(())
}

pub async fn get_dirty_deletes(
    pool: &Pool<Sqlite>,
    user_id: &str,
) -> Result<Vec<DirtyDelete>, sqlx::Error> {
    use sqlx::Row;
    let mut deletes = Vec::new();
    for (kind, table) in [
        ("templates", "rooms"),
        ("components", "room_components"),
        ("devices", "devices"),
        ("commands", "commands"),
    ] {
        let owner_filter = if table == "room_components" {
            "room_id IN (SELECT id FROM rooms WHERE user_id = ?)"
        } else {
            "user_id = ?"
        };
        let rows = sqlx::query(&format!(
            "SELECT id FROM {table} WHERE {owner_filter} AND dirty = 1 AND deleted = 1"
        ))
        .bind(user_id)
        .fetch_all(pool)
        .await?;
        deletes.extend(rows.into_iter().map(|r| DirtyDelete {
            kind: kind.to_string(),
            id: r.get("id"),
        }));
    }
    Ok(deletes)
}

pub async fn apply_tombstone(
    pool: &Pool<Sqlite>,
    user_id: &str,
    kind: &str,
    id: &str,
) -> Result<(), sqlx::Error> {
    let table = match kind {
        "templates" | "template" => "rooms",
        "components" | "component" => "room_components",
        "devices" | "device" => "devices",
        "commands" | "command" => "commands",
        _ => return Ok(()),
    };
    let owner_filter = if table == "room_components" {
        " AND room_id IN (SELECT id FROM rooms WHERE user_id = ?)"
    } else {
        " AND user_id = ?"
    };
    sqlx::query(&format!(
        "DELETE FROM {table} WHERE id = ? AND dirty = 0{owner_filter}"
    ))
    .bind(id)
    .bind(user_id)
    .execute(pool)
    .await?;
    Ok(())
}

// ── Stale-record deletion helpers (called by sync engine after a full pull) ───
//
// SQLx doesn't support binding a dynamic list directly into NOT IN (?,...), so
// we build the placeholder string ourselves and bind each id individually.

/// Delete rooms whose IDs are NOT in `remote_ids`.
/// Cascade in the schema takes care of their room_components automatically.
pub async fn delete_stale_rooms(
    pool: &Pool<Sqlite>,
    user_id: &str,
    remote_ids: &[String],
) -> Result<(), sqlx::Error> {
    if remote_ids.is_empty() {
        // No rooms from server — delete only clean rows; unsynced local rows must survive.
        sqlx::query("DELETE FROM rooms WHERE user_id = ? AND dirty = 0")
            .bind(user_id)
            .execute(pool)
            .await?;
        return Ok(());
    }
    // Plain positional `?` placeholders — mixing bare `?` (the user_id bind) with
    // numbered `?N` makes `?1` alias the user_id slot and the last bind overflow.
    let placeholders = vec!["?"; remote_ids.len()].join(", ");
    let sql =
        format!("DELETE FROM rooms WHERE user_id = ? AND dirty = 0 AND id NOT IN ({placeholders})");
    let mut q = sqlx::query(&sql).bind(user_id);
    for id in remote_ids {
        q = q.bind(id);
    }
    q.execute(pool).await?;
    Ok(())
}

/// Delete room_components whose IDs are NOT in `remote_ids`.
pub async fn delete_stale_room_components(
    pool: &Pool<Sqlite>,
    user_id: &str,
    remote_ids: &[String],
) -> Result<(), sqlx::Error> {
    if remote_ids.is_empty() {
        sqlx::query("DELETE FROM room_components WHERE dirty = 0 AND room_id IN (SELECT id FROM rooms WHERE user_id = ?)")
            .bind(user_id)
            .execute(pool)
            .await?;
        return Ok(());
    }
    // Plain positional `?` placeholders — mixing bare `?` (the user_id bind) with
    // numbered `?N` makes `?1` alias the user_id slot and the last bind overflow.
    let placeholders = vec!["?"; remote_ids.len()].join(", ");
    let sql = format!("DELETE FROM room_components WHERE dirty = 0 AND room_id IN (SELECT id FROM rooms WHERE user_id = ?) AND id NOT IN ({placeholders})");
    let mut q = sqlx::query(&sql).bind(user_id);
    for id in remote_ids {
        q = q.bind(id);
    }
    q.execute(pool).await?;
    Ok(())
}

/// Delete devices whose IDs are NOT in `remote_ids`.
pub async fn delete_stale_devices(
    pool: &Pool<Sqlite>,
    user_id: &str,
    remote_ids: &[String],
) -> Result<(), sqlx::Error> {
    if remote_ids.is_empty() {
        sqlx::query("DELETE FROM devices WHERE user_id = ? AND dirty = 0")
            .bind(user_id)
            .execute(pool)
            .await?;
        return Ok(());
    }
    // Plain positional `?` placeholders — mixing bare `?` (the user_id bind) with
    // numbered `?N` makes `?1` alias the user_id slot and the last bind overflow.
    let placeholders = vec!["?"; remote_ids.len()].join(", ");
    let sql = format!(
        "DELETE FROM devices WHERE user_id = ? AND dirty = 0 AND id NOT IN ({placeholders})"
    );
    let mut q = sqlx::query(&sql).bind(user_id);
    for id in remote_ids {
        q = q.bind(id);
    }
    q.execute(pool).await?;
    Ok(())
}

/// Delete commands whose IDs are NOT in `remote_ids`.
pub async fn delete_stale_commands(
    pool: &Pool<Sqlite>,
    user_id: &str,
    remote_ids: &[String],
) -> Result<(), sqlx::Error> {
    if remote_ids.is_empty() {
        sqlx::query("DELETE FROM commands WHERE user_id = ? AND dirty = 0")
            .bind(user_id)
            .execute(pool)
            .await?;
        return Ok(());
    }
    // Plain positional `?` placeholders — mixing bare `?` (the user_id bind) with
    // numbered `?N` makes `?1` alias the user_id slot and the last bind overflow.
    let placeholders = vec!["?"; remote_ids.len()].join(", ");
    let sql = format!(
        "DELETE FROM commands WHERE user_id = ? AND dirty = 0 AND id NOT IN ({placeholders})"
    );
    let mut q = sqlx::query(&sql).bind(user_id);
    for id in remote_ids {
        q = q.bind(id);
    }
    q.execute(pool).await?;
    Ok(())
}
