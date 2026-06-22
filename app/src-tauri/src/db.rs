use nexora_types::{Command, Device, DeviceStateEntry, Room, RoomComponent};
use serde_json;
use sqlx::{sqlite::SqlitePoolOptions, Pool, Row, Sqlite};
use std::{path::Path, sync::Arc};
use tauri::State;

pub struct DbPool(pub Arc<Pool<Sqlite>>);

pub async fn open(path: &Path) -> Result<Pool<Sqlite>, sqlx::Error> {
    let url = format!("sqlite://{}?mode=rwc", path.display());
    let pool = SqlitePoolOptions::new().max_connections(4).connect(&url).await?;
    sqlx::migrate!("./migrations").run(&pool).await?;
    Ok(pool)
}

// ── Read commands (called by frontend via invoke) ─────────────────────────────

#[tauri::command]
pub async fn get_rooms(pool: State<'_, DbPool>) -> Result<Vec<Room>, String> {
    let rows = sqlx::query(
        "SELECT id, user_id, name, position FROM rooms ORDER BY position",
    )
    .fetch_all(pool.0.as_ref())
    .await
    .map_err(|e| e.to_string())?;

    Ok(rows
        .into_iter()
        .map(|r| Room {
            id: r.get("id"),
            user_id: r.get("user_id"),
            name: r.get("name"),
            position: r.get("position"),
        })
        .collect())
}

#[tauri::command]
pub async fn get_room_with_components(
    room_id: String,
    pool: State<'_, DbPool>,
) -> Result<(Room, Vec<RoomComponent>), String> {
    let r = sqlx::query("SELECT id, user_id, name, position FROM rooms WHERE id = ?")
        .bind(&room_id)
        .fetch_one(pool.0.as_ref())
        .await
        .map_err(|e| e.to_string())?;

    let room = Room {
        id: r.get("id"),
        user_id: r.get("user_id"),
        name: r.get("name"),
        position: r.get("position"),
    };

    let comp_rows = sqlx::query(
        "SELECT id, room_id, component_type, label, topic_suffix, cmd_suffix, config,
                grid_x, grid_y, grid_w, grid_h
           FROM room_components WHERE room_id = ?",
    )
    .bind(&room_id)
    .fetch_all(pool.0.as_ref())
    .await
    .map_err(|e| e.to_string())?;

    let components = comp_rows
        .into_iter()
        .map(|r| RoomComponent {
            id: r.get("id"),
            room_id: r.get("room_id"),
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
        .collect();

    Ok((room, components))
}

#[tauri::command]
pub async fn get_devices(pool: State<'_, DbPool>) -> Result<Vec<Device>, String> {
    let rows = sqlx::query("SELECT id, user_id, room_id, name FROM devices")
        .fetch_all(pool.0.as_ref())
        .await
        .map_err(|e| e.to_string())?;

    Ok(rows
        .into_iter()
        .map(|r| Device {
            id: r.get("id"),
            user_id: r.get("user_id"),
            room_id: r.get("room_id"),
            name: r.get("name"),
        })
        .collect())
}

#[tauri::command]
pub async fn get_commands(pool: State<'_, DbPool>) -> Result<Vec<Command>, String> {
    let rows = sqlx::query(
        "SELECT id, user_id, name, icon, color, actions, show_on_home FROM commands",
    )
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
    let rows = sqlx::query(
        "SELECT device_id, key, value, updated_at FROM device_states WHERE device_id = ?",
    )
    .bind(&device_id)
    .fetch_all(pool.0.as_ref())
    .await
    .map_err(|e| e.to_string())?;

    Ok(rows
        .into_iter()
        .map(|r| DeviceStateEntry {
            device_id: r.get("device_id"),
            key: r.get("key"),
            value: r.get("value"),
            updated_at: r.get("updated_at"),
        })
        .collect())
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

pub async fn upsert_room(pool: &Pool<Sqlite>, room: &Room, user_id: &str) -> Result<(), sqlx::Error> {
    sqlx::query(
        "INSERT INTO rooms (id, user_id, name, position, dirty)
         VALUES (?, ?, ?, ?, 0)
         ON CONFLICT(id) DO UPDATE SET name = excluded.name, position = excluded.position,
             dirty = CASE WHEN dirty = 1 THEN 1 ELSE 0 END",
    )
    .bind(&room.id)
    .bind(user_id)
    .bind(&room.name)
    .bind(room.position)
    .execute(pool)
    .await?;
    Ok(())
}

pub async fn upsert_room_component(pool: &Pool<Sqlite>, c: &RoomComponent) -> Result<(), sqlx::Error> {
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
             grid_w = excluded.grid_w, grid_h = excluded.grid_h,
             dirty = CASE WHEN dirty = 1 THEN 1 ELSE 0 END",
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
             dirty = CASE WHEN dirty = 1 THEN 1 ELSE 0 END",
    )
    .bind(&device.id)
    .bind(&device.user_id)
    .bind(&device.room_id)
    .bind(&device.name)
    .execute(pool)
    .await?;
    Ok(())
}

pub async fn upsert_command(pool: &Pool<Sqlite>, cmd: &Command) -> Result<(), sqlx::Error> {
    let actions_str = serde_json::to_string(&cmd.actions).unwrap_or_default();
    sqlx::query(
        "INSERT INTO commands (id, user_id, name, icon, color, actions, show_on_home, dirty)
         VALUES (?, ?, ?, ?, ?, ?, ?, 0)
         ON CONFLICT(id) DO UPDATE SET name = excluded.name, icon = excluded.icon,
             color = excluded.color, actions = excluded.actions,
             show_on_home = excluded.show_on_home,
             dirty = CASE WHEN dirty = 1 THEN 1 ELSE 0 END",
    )
    .bind(&cmd.id)
    .bind(&cmd.user_id)
    .bind(&cmd.name)
    .bind(&cmd.icon)
    .bind(&cmd.color)
    .bind(&actions_str)
    .bind(cmd.show_on_home as i32)
    .execute(pool)
    .await?;
    Ok(())
}

#[allow(dead_code)]
pub async fn get_meta(pool: &Pool<Sqlite>, key: &str) -> Option<String> {
    sqlx::query("SELECT value FROM sync_meta WHERE key = ?")
        .bind(key)
        .fetch_optional(pool)
        .await
        .ok()
        .flatten()
        .map(|r| r.get("value"))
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
