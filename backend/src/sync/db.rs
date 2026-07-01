use chrono::NaiveDateTime;
use diesel::prelude::*;
use diesel::sqlite::SqliteConnection;

use crate::schema::{commands, device_states, managed_devices, template_components, templates};
use crate::templates::models::{ManagedDevice, Template, TemplateComponent};
use crate::commands::models::Command;
use crate::devices::models::DeviceState;

pub struct Snapshot {
    pub templates: Vec<Template>,
    pub components: Vec<TemplateComponent>,
    pub devices: Vec<ManagedDevice>,
    pub commands: Vec<Command>,
    pub device_states: Vec<DeviceState>,
}

pub fn snapshot(conn: &mut SqliteConnection, user_id: &str) -> QueryResult<Snapshot> {
    let templates = templates::table
        .filter(templates::user_id.eq(user_id))
        .order((templates::position.asc(), templates::created_at.desc()))
        .load::<Template>(conn)?;

    let template_ids: Vec<&str> = templates.iter().map(|t| t.id.as_str()).collect();

    let components = template_components::table
        .filter(template_components::template_id.eq_any(&template_ids))
        .order(template_components::created_at.asc())
        .load::<TemplateComponent>(conn)?;

    let devices = managed_devices::table
        .filter(managed_devices::user_id.eq(user_id))
        .order(managed_devices::created_at.desc())
        .load::<ManagedDevice>(conn)?;

    let commands = commands::table
        .filter(commands::user_id.eq(user_id))
        .order(commands::created_at.asc())
        .load::<Command>(conn)?;

    let device_ids: Vec<String> = devices.iter().map(|d| format!("{}/", d.id)).collect();
    let mut device_states = Vec::new();
    for prefix in &device_ids {
        let rows = device_states::table
            .filter(
                device_states::user_id
                    .eq(user_id)
                    .and(device_states::device_id.like(format!("{}%", prefix))),
            )
            .load::<DeviceState>(conn)?;
        device_states.extend(rows);
    }

    Ok(Snapshot {
        templates,
        components,
        devices,
        commands,
        device_states,
    })
}

pub struct Changes {
    pub templates: Vec<Template>,
    pub components: Vec<TemplateComponent>,
    pub devices: Vec<ManagedDevice>,
    pub commands: Vec<Command>,
    pub device_states: Vec<DeviceState>,
}

pub fn changes_since(
    conn: &mut SqliteConnection,
    user_id: &str,
    since: NaiveDateTime,
) -> QueryResult<Changes> {
    let templates = templates::table
        .filter(
            templates::user_id
                .eq(user_id)
                .and(templates::updated_at.gt(since)),
        )
        .order(templates::updated_at.asc())
        .load::<Template>(conn)?;

    let template_ids: Vec<&str> = templates.iter().map(|t| t.id.as_str()).collect();

    // Components changed directly, plus all components of any changed template.
    let components = template_components::table
        .filter(
            template_components::updated_at
                .gt(since)
                .or(template_components::template_id.eq_any(&template_ids)),
        )
        .order(template_components::updated_at.asc())
        .load::<TemplateComponent>(conn)?;

    let devices = managed_devices::table
        .filter(
            managed_devices::user_id
                .eq(user_id)
                .and(managed_devices::updated_at.gt(since)),
        )
        .order(managed_devices::updated_at.asc())
        .load::<ManagedDevice>(conn)?;

    let commands = commands::table
        .filter(
            commands::user_id
                .eq(user_id)
                .and(commands::updated_at.gt(since)),
        )
        .order(commands::updated_at.asc())
        .load::<Command>(conn)?;

    let device_states = device_states::table
        .filter(
            device_states::user_id
                .eq(user_id)
                .and(device_states::updated_at.gt(since)),
        )
        .order(device_states::updated_at.asc())
        .load::<DeviceState>(conn)?;

    Ok(Changes {
        templates,
        components,
        devices,
        commands,
        device_states,
    })
}

// Push: upsert records that originated locally (dirty=1 on the client).
// Returns the server timestamp applied to each batch for the client to store as last_synced_at.

pub struct PushPayload {
    pub templates: Vec<PushTemplate>,
    pub components: Vec<PushComponent>,
    pub devices: Vec<PushDevice>,
    pub commands: Vec<PushCommand>,
}

#[derive(serde::Deserialize)]
pub struct PushTemplate {
    pub id: String,
    pub name: String,
    pub position: i32,
}

#[derive(serde::Deserialize)]
pub struct PushComponent {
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

#[derive(serde::Deserialize)]
pub struct PushDevice {
    pub id: String,
    pub name: String,
    pub template_id: Option<String>,
}

#[derive(serde::Deserialize)]
pub struct PushCommand {
    pub id: String,
    pub name: String,
    pub icon: String,
    pub color: String,
    pub actions: String,
    pub show_on_home: bool,
}

pub fn push(
    conn: &mut SqliteConnection,
    user_id: &str,
    payload: PushPayload,
    now: NaiveDateTime,
) -> QueryResult<()> {
    conn.transaction(|conn| {
        for t in &payload.templates {
            diesel::sql_query(
                "INSERT INTO templates (id, user_id, name, position, created_at, updated_at)
                 VALUES (?, ?, ?, ?, ?, ?)
                 ON CONFLICT(id) DO UPDATE SET
                   name = excluded.name,
                   position = excluded.position,
                   updated_at = excluded.updated_at
                 WHERE user_id = ?",
            )
            .bind::<diesel::sql_types::Text, _>(&t.id)
            .bind::<diesel::sql_types::Text, _>(user_id)
            .bind::<diesel::sql_types::Text, _>(&t.name)
            .bind::<diesel::sql_types::Integer, _>(t.position)
            .bind::<diesel::sql_types::Timestamp, _>(now)
            .bind::<diesel::sql_types::Timestamp, _>(now)
            .bind::<diesel::sql_types::Text, _>(user_id)
            .execute(conn)?;
        }

        for c in &payload.components {
            diesel::sql_query(
                "INSERT INTO template_components
                   (id, template_id, component_type, label, topic_suffix, cmd_suffix,
                    config, grid_x, grid_y, grid_w, grid_h, created_at, updated_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                 ON CONFLICT(id) DO UPDATE SET
                   component_type = excluded.component_type,
                   label = excluded.label,
                   topic_suffix = excluded.topic_suffix,
                   cmd_suffix = excluded.cmd_suffix,
                   config = excluded.config,
                   grid_x = excluded.grid_x,
                   grid_y = excluded.grid_y,
                   grid_w = excluded.grid_w,
                   grid_h = excluded.grid_h,
                   updated_at = excluded.updated_at",
            )
            .bind::<diesel::sql_types::Text, _>(&c.id)
            .bind::<diesel::sql_types::Text, _>(&c.template_id)
            .bind::<diesel::sql_types::Text, _>(&c.component_type)
            .bind::<diesel::sql_types::Text, _>(&c.label)
            .bind::<diesel::sql_types::Text, _>(&c.topic_suffix)
            .bind::<diesel::sql_types::Nullable<diesel::sql_types::Text>, _>(&c.cmd_suffix)
            .bind::<diesel::sql_types::Text, _>(&c.config)
            .bind::<diesel::sql_types::Integer, _>(c.grid_x)
            .bind::<diesel::sql_types::Integer, _>(c.grid_y)
            .bind::<diesel::sql_types::Integer, _>(c.grid_w)
            .bind::<diesel::sql_types::Integer, _>(c.grid_h)
            .bind::<diesel::sql_types::Timestamp, _>(now)
            .bind::<diesel::sql_types::Timestamp, _>(now)
            .execute(conn)?;
        }

        for d in &payload.devices {
            diesel::sql_query(
                "INSERT INTO managed_devices (id, user_id, name, template_id, created_at, updated_at)
                 VALUES (?, ?, ?, ?, ?, ?)
                 ON CONFLICT(id) DO UPDATE SET
                   name = excluded.name,
                   template_id = excluded.template_id,
                   updated_at = excluded.updated_at
                 WHERE user_id = ?",
            )
            .bind::<diesel::sql_types::Text, _>(&d.id)
            .bind::<diesel::sql_types::Text, _>(user_id)
            .bind::<diesel::sql_types::Text, _>(&d.name)
            .bind::<diesel::sql_types::Nullable<diesel::sql_types::Text>, _>(&d.template_id)
            .bind::<diesel::sql_types::Timestamp, _>(now)
            .bind::<diesel::sql_types::Timestamp, _>(now)
            .bind::<diesel::sql_types::Text, _>(user_id)
            .execute(conn)?;
        }

        for cmd in &payload.commands {
            diesel::sql_query(
                "INSERT INTO commands (id, user_id, name, icon, color, actions, show_on_home, created_at, updated_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                 ON CONFLICT(id) DO UPDATE SET
                   name = excluded.name,
                   icon = excluded.icon,
                   color = excluded.color,
                   actions = excluded.actions,
                   show_on_home = excluded.show_on_home,
                   updated_at = excluded.updated_at
                 WHERE user_id = ?",
            )
            .bind::<diesel::sql_types::Text, _>(&cmd.id)
            .bind::<diesel::sql_types::Text, _>(user_id)
            .bind::<diesel::sql_types::Text, _>(&cmd.name)
            .bind::<diesel::sql_types::Text, _>(&cmd.icon)
            .bind::<diesel::sql_types::Text, _>(&cmd.color)
            .bind::<diesel::sql_types::Text, _>(&cmd.actions)
            .bind::<diesel::sql_types::Bool, _>(cmd.show_on_home)
            .bind::<diesel::sql_types::Timestamp, _>(now)
            .bind::<diesel::sql_types::Timestamp, _>(now)
            .bind::<diesel::sql_types::Text, _>(user_id)
            .execute(conn)?;
        }

        Ok(())
    })
}
