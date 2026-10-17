use chrono::{Duration, NaiveDateTime};
use diesel::prelude::*;
use diesel::sqlite::SqliteConnection;
use std::collections::HashSet;

use crate::schema::{commands, device_states, managed_devices, sync_tombstones, template_components, templates};
use crate::templates::models::{ManagedDevice, Template, TemplateComponent};
use crate::commands::models::Command;
use crate::devices::models::DeviceState;

/// How far the returned sync cursor lags the moment the read began.
///
/// The cursor a client stores as `since` has to be no later than the start of
/// the read it came from: a write stamped before that point but committed after
/// it (e.g. a push transaction that waited on busy_timeout) is invisible to the
/// read, and a cursor taken after the read would skip it forever. Re-sending a
/// few seconds of rows is harmless because clients upsert.
pub const CURSOR_OVERLAP_SECS: i64 = 10;

/// The cursor to hand back for a read that started at `read_started`.
pub fn cursor_for(read_started: NaiveDateTime) -> NaiveDateTime {
    read_started - Duration::seconds(CURSOR_OVERLAP_SECS)
}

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

    let device_ids: Vec<&str> = devices.iter().map(|d| d.id.as_str()).collect();
    let device_states = device_states::table
        .filter(
            device_states::user_id
                .eq(user_id)
                .and(device_states::device_id.eq_any(device_ids)),
        )
        .load::<DeviceState>(conn)?;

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
    pub tombstones: Vec<Tombstone>,
}

#[derive(Queryable, serde::Serialize)]
pub struct Tombstone {
    pub kind: String,
    pub entity_id: String,
    pub deleted_at: NaiveDateTime,
}

pub fn record_tombstone(
    conn: &mut SqliteConnection,
    user_id: &str,
    kind: &str,
    entity_id: &str,
    deleted_at: NaiveDateTime,
) -> QueryResult<()> {
    diesel::sql_query(
        "INSERT INTO sync_tombstones (id, user_id, kind, entity_id, deleted_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET deleted_at = excluded.deleted_at",
    )
    .bind::<diesel::sql_types::Text, _>(format!("{kind}:{entity_id}"))
    .bind::<diesel::sql_types::Text, _>(user_id)
    .bind::<diesel::sql_types::Text, _>(kind)
    .bind::<diesel::sql_types::Text, _>(entity_id)
    .bind::<diesel::sql_types::Timestamp, _>(deleted_at)
    .execute(conn)?;
    Ok(())
}

pub fn changes_since(
    conn: &mut SqliteConnection,
    user_id: &str,
    since: NaiveDateTime,
) -> QueryResult<Changes> {
    let mut templates = templates::table
        .filter(
            templates::user_id
                .eq(user_id)
                .and(templates::updated_at.gt(since)),
        )
        .order(templates::updated_at.asc())
        .load::<Template>(conn)?;

    let template_ids: Vec<String> = templates.iter().map(|t| t.id.clone()).collect();

    // Components changed directly, plus all components of any changed template, scoped to this user.
    let components = template_components::table
        .inner_join(templates::table.on(template_components::template_id.eq(templates::id)))
        .filter(
            templates::user_id.eq(user_id).and(
                template_components::updated_at
                    .gt(since)
                    .or(template_components::template_id.eq_any(&template_ids)),
            ),
        )
        .select(template_components::all_columns)
        .order(template_components::updated_at.asc())
        .load::<TemplateComponent>(conn)?;

    // A component can change while its template does not (editing a widget
    // doesn't touch the room row). The client stores components with a foreign
    // key onto the room, so a response carrying a component without its parent
    // is unapplyable — and because a failed pull never advances last_synced_at,
    // it would fail identically on every future sync. Backfill those parents so
    // every incremental response is self-consistent on its own.
    let missing_parents: Vec<String> = {
        let known: HashSet<&str> = templates.iter().map(|t| t.id.as_str()).collect();
        components
            .iter()
            .map(|c| c.template_id.as_str())
            .filter(|id| !known.contains(id))
            .map(str::to_string)
            .collect::<HashSet<String>>()
            .into_iter()
            .collect()
    };
    if !missing_parents.is_empty() {
        let parents = templates::table
            .filter(
                templates::user_id
                    .eq(user_id)
                    .and(templates::id.eq_any(&missing_parents)),
            )
            .load::<Template>(conn)?;
        templates.extend(parents);
    }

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

    let tombstones = sync_tombstones::table
        .filter(
            sync_tombstones::user_id
                .eq(user_id)
                .and(sync_tombstones::deleted_at.gt(since)),
        )
        .select((sync_tombstones::kind, sync_tombstones::entity_id, sync_tombstones::deleted_at))
        .order(sync_tombstones::deleted_at.asc())
        .load::<Tombstone>(conn)?;

    Ok(Changes {
        templates,
        components,
        devices,
        commands,
        device_states,
        tombstones,
    })
}

// Push: upsert records that originated locally (dirty=1 on the client).
// Returns the server timestamp applied to each batch for the client to store as last_synced_at.

pub struct PushPayload {
    pub templates: Vec<PushTemplate>,
    pub components: Vec<PushComponent>,
    pub devices: Vec<PushDevice>,
    pub commands: Vec<PushCommand>,
    pub deletes: Vec<PushDelete>,
}

#[derive(serde::Deserialize)]
pub struct PushDelete {
    pub kind: String,
    pub id: String,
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
            let owner_count = templates::table
                .filter(templates::id.eq(&c.template_id).and(templates::user_id.eq(user_id)))
                .count()
                .get_result::<i64>(conn)?;
            if owner_count == 0 {
                continue;
            }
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
                    updated_at = excluded.updated_at
                  WHERE EXISTS (
                    SELECT 1
                    FROM templates owner_templates
                    WHERE owner_templates.id = template_components.template_id
                      AND owner_templates.user_id = ?
                  )",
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
            .bind::<diesel::sql_types::Text, _>(user_id)
            .execute(conn)?;
        }

        for d in &payload.devices {
            // A dangling template_id (room deleted elsewhere, or stale local data)
            // must not be sent to the DB — managed_devices.template_id has no
            // ON DELETE action, so it would throw FOREIGN KEY constraint failed and
            // wedge this client's dirty flag forever (never clears, retried every
            // sync). Drop the room assignment instead, same as the components loop
            // below already does by skipping unowned templates entirely.
            let template_id: Option<&String> = match &d.template_id {
                Some(tid) => {
                    let owner_count = templates::table
                        .filter(templates::id.eq(tid).and(templates::user_id.eq(user_id)))
                        .count()
                        .get_result::<i64>(conn)?;
                    if owner_count > 0 { Some(tid) } else { None }
                }
                None => None,
            };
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
            .bind::<diesel::sql_types::Nullable<diesel::sql_types::Text>, _>(template_id)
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

        for delete in &payload.deletes {
            match delete.kind.as_str() {
                "template" | "templates" => {
                    // Devices/integration devices still referencing the room must be
                    // unassigned first (FK has no ON DELETE action) — otherwise this
                    // delete fails and wedges the entire push transaction.
                    let none: Option<&str> = None;
                    diesel::update(
                        managed_devices::table.filter(
                            managed_devices::template_id
                                .eq(&delete.id)
                                .and(managed_devices::user_id.eq(user_id)),
                        ),
                    )
                    .set((
                        managed_devices::template_id.eq(none),
                        managed_devices::updated_at.eq(now),
                    ))
                    .execute(conn)?;
                    crate::integrations::db::unassign_integration_devices_from_room(conn, &delete.id)?;
                    diesel::delete(templates::table.filter(templates::id.eq(&delete.id).and(templates::user_id.eq(user_id)))).execute(conn)?;
                    record_tombstone(conn, user_id, "templates", &delete.id, now)?;
                }
                "component" | "components" => {
                    let owned = template_components::table
                        .inner_join(templates::table.on(template_components::template_id.eq(templates::id)))
                        .filter(template_components::id.eq(&delete.id).and(templates::user_id.eq(user_id)))
                        .select(template_components::id)
                        .first::<String>(conn)
                        .optional()?;
                    if owned.is_some() {
                        diesel::delete(template_components::table.find(&delete.id)).execute(conn)?;
                        record_tombstone(conn, user_id, "components", &delete.id, now)?;
                    }
                }
                "device" | "devices" => {
                    // firmware_builds.device_id and device_firmware.device_id both
                    // reference managed_devices(id) with no ON DELETE action — a
                    // device that has ever had an OTA build would otherwise throw
                    // FOREIGN KEY constraint failed here and wedge this delete
                    // (and the client's dirty flag) forever.
                    diesel::sql_query("DELETE FROM firmware_builds WHERE device_id = ? AND user_id = ?")
                        .bind::<diesel::sql_types::Text, _>(&delete.id)
                        .bind::<diesel::sql_types::Text, _>(user_id)
                        .execute(conn)?;
                    diesel::sql_query(
                        "DELETE FROM device_firmware WHERE device_id = ?
                           AND device_id IN (SELECT id FROM managed_devices WHERE user_id = ?)",
                    )
                    .bind::<diesel::sql_types::Text, _>(&delete.id)
                    .bind::<diesel::sql_types::Text, _>(user_id)
                    .execute(conn)?;
                    diesel::delete(managed_devices::table.filter(managed_devices::id.eq(&delete.id).and(managed_devices::user_id.eq(user_id)))).execute(conn)?;
                    record_tombstone(conn, user_id, "devices", &delete.id, now)?;
                }
                "command" | "commands" => {
                    diesel::delete(commands::table.filter(commands::id.eq(&delete.id).and(commands::user_id.eq(user_id)))).execute(conn)?;
                    record_tombstone(conn, user_id, "commands", &delete.id, now)?;
                }
                _ => {}
            }
        }

        Ok(())
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use diesel::connection::SimpleConnection;
    use diesel_migrations::MigrationHarness;

    fn test_conn() -> SqliteConnection {
        let mut conn = SqliteConnection::establish(":memory:").unwrap();
        conn.run_pending_migrations(crate::db::MIGRATIONS).unwrap();
        conn.batch_execute(
            "INSERT INTO users (id, name, email, mqtt_secret, created_at)
             VALUES ('u1', 'T', 't@x', 's', '2020-01-01 00:00:00');",
        )
        .unwrap();
        conn
    }

    fn insert_room(conn: &mut SqliteConnection, id: &str, updated_at: NaiveDateTime) {
        diesel::sql_query(
            "INSERT INTO templates (id, user_id, name, position, created_at, updated_at)
             VALUES (?, 'u1', 'Room', 0, ?, ?)",
        )
        .bind::<diesel::sql_types::Text, _>(id)
        .bind::<diesel::sql_types::Timestamp, _>(updated_at)
        .bind::<diesel::sql_types::Timestamp, _>(updated_at)
        .execute(conn)
        .unwrap();
    }

    /// A write can be stamped before a read starts but commit after it (the
    /// writer computed `now`, then waited on the lock). The cursor returned by
    /// that read must still let the next pull see it.
    #[test]
    fn a_write_committed_during_a_read_is_not_skipped() {
        let mut conn = test_conn();
        let since = chrono::NaiveDate::from_ymd_opt(2021, 1, 1)
            .unwrap()
            .and_hms_opt(0, 0, 0)
            .unwrap();

        let read_started = chrono::Utc::now().naive_utc();
        let first = changes_since(&mut conn, "u1", since).unwrap();
        assert!(first.templates.is_empty());
        let cursor = cursor_for(read_started);

        // The late commit, stamped one second before the read began.
        insert_room(&mut conn, "late", read_started - Duration::seconds(1));

        let next = changes_since(&mut conn, "u1", cursor).unwrap();
        assert!(
            next.templates.iter().any(|t| t.id == "late"),
            "the late write must be returned by the next pull"
        );
    }

    #[test]
    fn the_cursor_never_runs_ahead_of_the_read() {
        let t = chrono::Utc::now().naive_utc();
        assert!(cursor_for(t) < t);
    }

    /// A component can be edited without its room being touched. The desktop
    /// app stores components with a foreign key onto the room, so the
    /// incremental response must carry the parent too.
    #[test]
    fn changes_since_includes_parent_of_a_changed_component() {
        let mut conn = test_conn();
        conn.batch_execute(
            "INSERT INTO templates (id, user_id, name, created_at, position, updated_at)
             VALUES ('room1', 'u1', 'Living Room', '2020-01-01 00:00:00', 0, '2020-01-01 00:00:00');
             INSERT INTO template_components
                 (id, template_id, component_type, label, topic_suffix, config,
                  grid_x, grid_y, grid_w, grid_h, created_at, updated_at)
             VALUES ('c1', 'room1', 'toggle', 'Lamp', 'lamp', '{}',
                     0, 0, 2, 2, '2020-01-01 00:00:00', '2030-01-01 00:00:00');",
        )
        .unwrap();
        let since = chrono::NaiveDate::from_ymd_opt(2025, 1, 1)
            .unwrap()
            .and_hms_opt(0, 0, 0)
            .unwrap();
        let changes = changes_since(&mut conn, "u1", since).unwrap();
        assert_eq!(changes.components.len(), 1);
        assert!(changes.templates.iter().any(|t| t.id == "room1"));
    }

    /// The backfill must not duplicate a template that already changed.
    #[test]
    fn changes_since_does_not_duplicate_an_already_changed_parent() {
        let mut conn = test_conn();
        conn.batch_execute(
            "INSERT INTO templates (id, user_id, name, created_at, position, updated_at)
             VALUES ('room1', 'u1', 'Living Room', '2020-01-01 00:00:00', 0, '2030-01-01 00:00:00');
             INSERT INTO template_components
                 (id, template_id, component_type, label, topic_suffix, config,
                  grid_x, grid_y, grid_w, grid_h, created_at, updated_at)
             VALUES ('c1', 'room1', 'toggle', 'Lamp', 'lamp', '{}',
                     0, 0, 2, 2, '2020-01-01 00:00:00', '2030-01-01 00:00:00');",
        )
        .unwrap();
        let since = chrono::NaiveDate::from_ymd_opt(2025, 1, 1)
            .unwrap()
            .and_hms_opt(0, 0, 0)
            .unwrap();
        let changes = changes_since(&mut conn, "u1", since).unwrap();
        assert_eq!(changes.templates.iter().filter(|t| t.id == "room1").count(), 1);
    }
}
