use chrono::Utc;
use diesel::dsl::max;
use diesel::prelude::*;
use diesel::sqlite::SqliteConnection;
use uuid::Uuid;

use super::models::{
    ManagedDevice, NewManagedDevice, NewTemplate, NewTemplateComponent, Template, TemplateComponent,
};
use crate::schema::{managed_devices, template_components, templates, users};
use crate::sync::db::record_tombstone;

// ── Templates ─────────────────────────────────────────────────────────────────

pub fn create_template(
    conn: &mut SqliteConnection,
    user_id: &str,
    name: &str,
) -> QueryResult<Template> {
    let now = Utc::now().naive_utc();
    // Append new rooms at the end of the user's current order.
    let next_pos = templates::table
        .filter(templates::user_id.eq(user_id))
        .select(max(templates::position))
        .first::<Option<i32>>(conn)?
        .map_or(0, |m| m + 1);
    let new = NewTemplate {
        id: Uuid::new_v4().to_string(),
        user_id: user_id.to_string(),
        name: name.to_string(),
        position: next_pos,
        updated_at: now,
    };
    diesel::insert_into(templates::table)
        .values(&new)
        .execute(conn)?;
    templates::table.find(&new.id).first(conn)
}

pub fn list_templates(conn: &mut SqliteConnection, user_id: &str) -> QueryResult<Vec<Template>> {
    templates::table
        .filter(templates::user_id.eq(user_id))
        .order((templates::position.asc(), templates::created_at.desc()))
        .load(conn)
}

/// Persist a new home-screen order. `ids` is the ordered list of home items:
/// template ids plus an optional `"commands"` sentinel for the custom-commands
/// block. Rooms get a contiguous position by their order among rooms; the
/// commands block's slot (its index in `ids`) is stored on the user.
pub fn reorder_home(conn: &mut SqliteConnection, user_id: &str, ids: &[String]) -> QueryResult<()> {
    conn.transaction(|conn| {
        let mut room_idx: i32 = 0;
        let mut commands_pos: Option<i32> = None;
        for (i, id) in ids.iter().enumerate() {
            if id == "commands" {
                commands_pos = Some(i as i32);
            } else {
                diesel::update(
                    templates::table
                        .filter(templates::id.eq(id).and(templates::user_id.eq(user_id))),
                )
                .set((
                    templates::position.eq(room_idx),
                    templates::updated_at.eq(Utc::now().naive_utc()),
                ))
                .execute(conn)?;
                room_idx += 1;
            }
        }
        if let Some(pos) = commands_pos {
            diesel::update(users::table.filter(users::id.eq(user_id)))
                .set(users::home_commands_position.eq(pos))
                .execute(conn)?;
        }
        Ok(())
    })
}

pub fn get_template(
    conn: &mut SqliteConnection,
    id: &str,
    user_id: &str,
) -> QueryResult<Option<Template>> {
    templates::table
        .filter(templates::id.eq(id).and(templates::user_id.eq(user_id)))
        .first(conn)
        .optional()
}

pub fn update_template(
    conn: &mut SqliteConnection,
    id: &str,
    user_id: &str,
    name: &str,
) -> QueryResult<usize> {
    diesel::update(
        templates::table.filter(templates::id.eq(id).and(templates::user_id.eq(user_id))),
    )
    .set((templates::name.eq(name), templates::updated_at.eq(Utc::now().naive_utc())))
    .execute(conn)
}

pub fn delete_template(conn: &mut SqliteConnection, id: &str, user_id: &str) -> QueryResult<usize> {
    conn.transaction(|conn| {
        let now = Utc::now().naive_utc();
        // Unassign (not delete) devices referencing this room first — the FK has
        // no ON DELETE action, so a straight delete would fail while devices are
        // attached. Bumping updated_at lets clients pick up the unassignment.
        let none: Option<&str> = None;
        diesel::update(
            managed_devices::table.filter(
                managed_devices::template_id
                    .eq(id)
                    .and(managed_devices::user_id.eq(user_id)),
            ),
        )
        .set((
            managed_devices::template_id.eq(none),
            managed_devices::updated_at.eq(now),
        ))
        .execute(conn)?;
        // Integration devices also reference the room; keep them, drop the link.
        crate::integrations::db::unassign_integration_devices_from_room(conn, id, user_id)?;

        let deleted = diesel::delete(
            templates::table.filter(templates::id.eq(id).and(templates::user_id.eq(user_id))),
        )
        .execute(conn)?;
        if deleted > 0 {
            record_tombstone(conn, user_id, "templates", id, now)?;
        }
        Ok(deleted)
    })
}

// ── Components ────────────────────────────────────────────────────────────────

pub fn list_components(
    conn: &mut SqliteConnection,
    template_id: &str,
) -> QueryResult<Vec<TemplateComponent>> {
    template_components::table
        .filter(template_components::template_id.eq(template_id))
        .order(template_components::created_at.asc())
        .load(conn)
}

pub fn create_component(
    conn: &mut SqliteConnection,
    template_id: &str,
    component_type: &str,
    label: &str,
    topic_suffix: &str,
    cmd_suffix: Option<&str>,
    config: &str,
    x: i32,
    y: i32,
    w: i32,
    h: i32,
) -> QueryResult<TemplateComponent> {
    let now = Utc::now().naive_utc();
    let new = NewTemplateComponent {
        id: Uuid::new_v4().to_string(),
        template_id: template_id.to_string(),
        component_type: component_type.to_string(),
        label: label.to_string(),
        topic_suffix: topic_suffix.to_string(),
        cmd_suffix: cmd_suffix.map(str::to_string),
        config: config.to_string(),
        grid_x: x,
        grid_y: y,
        grid_w: w,
        grid_h: h,
        updated_at: now,
    };
    diesel::insert_into(template_components::table)
        .values(&new)
        .execute(conn)?;
    template_components::table.find(&new.id).first(conn)
}

/// Verify that a component belongs to a template owned by the given user.
/// Returns the component if ownership is confirmed.
pub fn get_component_for_user(
    conn: &mut SqliteConnection,
    component_id: &str,
    user_id: &str,
) -> QueryResult<Option<TemplateComponent>> {
    template_components::table
        .inner_join(templates::table.on(template_components::template_id.eq(templates::id)))
        .filter(
            template_components::id
                .eq(component_id)
                .and(templates::user_id.eq(user_id)),
        )
        .select(template_components::all_columns)
        .first(conn)
        .optional()
}

pub fn update_component(
    conn: &mut SqliteConnection,
    id: &str,
    component_type: &str,
    label: &str,
    topic_suffix: &str,
    cmd_suffix: Option<&str>,
    config: &str,
    x: i32,
    y: i32,
    w: i32,
    h: i32,
) -> QueryResult<usize> {
    diesel::update(template_components::table.find(id))
        .set((
            template_components::component_type.eq(component_type),
            template_components::label.eq(label),
            template_components::topic_suffix.eq(topic_suffix),
            template_components::cmd_suffix.eq(cmd_suffix),
            template_components::config.eq(config),
            template_components::grid_x.eq(x),
            template_components::grid_y.eq(y),
            template_components::grid_w.eq(w),
            template_components::grid_h.eq(h),
            template_components::updated_at.eq(Utc::now().naive_utc()),
        ))
        .execute(conn)
}

pub fn delete_component(conn: &mut SqliteConnection, id: &str) -> QueryResult<usize> {
    diesel::delete(template_components::table.find(id)).execute(conn)
}

// ── Managed devices ───────────────────────────────────────────────────────────

pub fn create_managed_device(
    conn: &mut SqliteConnection,
    user_id: &str,
    template_id: Option<&str>,
    name: &str,
) -> QueryResult<ManagedDevice> {
    let now = Utc::now().naive_utc();
    let new = NewManagedDevice {
        id: Uuid::new_v4().to_string(),
        user_id: user_id.to_string(),
        template_id: template_id.map(str::to_string),
        name: name.to_string(),
        updated_at: now,
    };
    diesel::insert_into(managed_devices::table)
        .values(&new)
        .execute(conn)?;
    // Nothing reports a device that never connects; the health monitor learns
    // its "hasn't connected yet" deadline from evaluating the home.
    crate::health::schedule::mark_changed(user_id);
    managed_devices::table.find(&new.id).first(conn)
}

pub fn list_managed_devices(
    conn: &mut SqliteConnection,
    user_id: &str,
) -> QueryResult<Vec<ManagedDevice>> {
    managed_devices::table
        .filter(managed_devices::user_id.eq(user_id))
        .order(managed_devices::created_at.desc())
        .load(conn)
}

/// Devices assigned to a template, oldest first. The first entry is the room's
/// default firmware target: components without an explicit `deviceId` in their
/// config build into it.
pub fn list_devices_for_template(
    conn: &mut SqliteConnection,
    template_id: &str,
    user_id: &str,
) -> QueryResult<Vec<ManagedDevice>> {
    managed_devices::table
        .filter(
            managed_devices::template_id
                .eq(template_id)
                .and(managed_devices::user_id.eq(user_id)),
        )
        .order(managed_devices::created_at.asc())
        .load(conn)
}

pub fn get_managed_device(
    conn: &mut SqliteConnection,
    id: &str,
    user_id: &str,
) -> QueryResult<Option<ManagedDevice>> {
    managed_devices::table
        .filter(
            managed_devices::id
                .eq(id)
                .and(managed_devices::user_id.eq(user_id)),
        )
        .first(conn)
        .optional()
}

pub fn update_managed_device(
    conn: &mut SqliteConnection,
    id: &str,
    user_id: &str,
    name: &str,
    template_id: Option<&str>,
) -> QueryResult<usize> {
    diesel::update(
        managed_devices::table.filter(
            managed_devices::id
                .eq(id)
                .and(managed_devices::user_id.eq(user_id)),
        ),
    )
    .set((
        managed_devices::name.eq(name),
        managed_devices::template_id.eq(template_id),
        managed_devices::updated_at.eq(Utc::now().naive_utc()),
    ))
    .execute(conn)
}

pub fn decommission_managed_device(
    conn: &mut SqliteConnection,
    id: &str,
    user_id: &str,
) -> QueryResult<usize> {
    let none: Option<&str> = None;
    diesel::update(
        managed_devices::table.filter(
            managed_devices::id
                .eq(id)
                .and(managed_devices::user_id.eq(user_id)),
        ),
    )
    .set((
        managed_devices::template_id.eq(none),
        managed_devices::updated_at.eq(Utc::now().naive_utc()),
    ))
    .execute(conn)
}

/// Removes the rows that reference `managed_devices(id)` with no ON DELETE
/// action (firmware_builds, device_firmware, device_sketch). Without this a
/// device that ever had an OTA build or an opened sketch fails to delete with
/// FOREIGN KEY constraint failed, and through sync wedges the client's push.
/// Only touches rows of a device `user_id` owns.
pub fn delete_device_dependents(
    conn: &mut SqliteConnection,
    id: &str,
    user_id: &str,
) -> QueryResult<()> {
    diesel::sql_query("DELETE FROM firmware_builds WHERE device_id = ? AND user_id = ?")
        .bind::<diesel::sql_types::Text, _>(id)
        .bind::<diesel::sql_types::Text, _>(user_id)
        .execute(conn)?;
    for table in ["device_firmware", "device_sketch"] {
        diesel::sql_query(format!(
            "DELETE FROM {table} WHERE device_id = ?
               AND device_id IN (SELECT id FROM managed_devices WHERE user_id = ?)"
        ))
        .bind::<diesel::sql_types::Text, _>(id)
        .bind::<diesel::sql_types::Text, _>(user_id)
        .execute(conn)?;
    }
    crate::health::db::delete_device(conn, user_id, id)?;
    Ok(())
}

pub fn delete_managed_device(
    conn: &mut SqliteConnection,
    id: &str,
    user_id: &str,
) -> QueryResult<usize> {
    conn.transaction(|conn| {
        delete_device_dependents(conn, id, user_id)?;
        let deleted = diesel::delete(
            managed_devices::table.filter(
                managed_devices::id
                    .eq(id)
                    .and(managed_devices::user_id.eq(user_id)),
            ),
        )
        .execute(conn)?;
        if deleted > 0 {
            record_tombstone(conn, user_id, "devices", id, Utc::now().naive_utc())?;
        }
        Ok(deleted)
    })
}
