use chrono::Utc;
use diesel::prelude::*;
use diesel::sqlite::SqliteConnection;
use uuid::Uuid;

use super::models::{Command, NewCommand};
use crate::schema::commands;
use crate::sync::db::record_tombstone;

pub fn list_commands(conn: &mut SqliteConnection, user_id: &str) -> QueryResult<Vec<Command>> {
    commands::table
        .filter(commands::user_id.eq(user_id))
        .order(commands::created_at.asc())
        .load(conn)
}

pub fn create_command(
    conn: &mut SqliteConnection,
    user_id: &str,
    name: &str,
    icon: &str,
    color: &str,
    actions: &str,
    show_on_home: bool,
) -> QueryResult<Command> {
    let now = Utc::now().naive_utc();
    let new = NewCommand {
        id: Uuid::new_v4().to_string(),
        user_id: user_id.to_string(),
        name: name.to_string(),
        icon: icon.to_string(),
        color: color.to_string(),
        actions: actions.to_string(),
        show_on_home,
        updated_at: now,
    };
    diesel::insert_into(commands::table)
        .values(&new)
        .execute(conn)?;
    commands::table.find(&new.id).first(conn)
}

pub fn update_command(
    conn: &mut SqliteConnection,
    id: &str,
    user_id: &str,
    name: &str,
    icon: &str,
    color: &str,
    actions: &str,
    show_on_home: bool,
) -> QueryResult<usize> {
    diesel::update(commands::table.filter(commands::id.eq(id).and(commands::user_id.eq(user_id))))
        .set((
            commands::name.eq(name),
            commands::icon.eq(icon),
            commands::color.eq(color),
            commands::actions.eq(actions),
            commands::show_on_home.eq(show_on_home),
            commands::updated_at.eq(Utc::now().naive_utc()),
        ))
        .execute(conn)
}

pub fn delete_command(conn: &mut SqliteConnection, id: &str, user_id: &str) -> QueryResult<usize> {
    conn.transaction(|conn| {
        let deleted = diesel::delete(commands::table.filter(commands::id.eq(id).and(commands::user_id.eq(user_id))))
            .execute(conn)?;
        if deleted > 0 {
            record_tombstone(conn, user_id, "commands", id, Utc::now().naive_utc())?;
        }
        Ok(deleted)
    })
}

/// Whether `home`'s user controls every device a command switches: the one
/// stored as `existing_id` (when changing or deleting it) and `new_actions`
/// (when saving). Anyone in the home can run a command, so a member with a
/// limit must not be able to aim one past it. Keys are component ids; ones
/// that no longer exist switch nothing and are let through.
pub fn controls_all(
    conn: &mut SqliteConnection,
    home: &crate::homes::HomeCtx,
    existing_id: Option<&str>,
    new_actions: Option<&str>,
) -> QueryResult<bool> {
    let Some(topo) = home.topology(conn)? else {
        return Ok(true);
    };
    let mut keys: Vec<String> = Vec::new();
    let mut add = |actions: &str| {
        if let Ok(serde_json::Value::Object(map)) = serde_json::from_str::<serde_json::Value>(actions) {
            keys.extend(map.keys().cloned());
        }
    };
    if let Some(id) = existing_id {
        let stored: Option<String> = commands::table
            .find(id)
            .filter(commands::user_id.eq(&home.home_id))
            .select(commands::actions)
            .first(conn)
            .optional()?;
        if let Some(a) = stored {
            add(&a);
        }
    }
    if let Some(a) = new_actions {
        add(a);
    }
    for key in keys {
        if let Some(c) = crate::templates::db::get_component_for_user(conn, &key, &home.home_id)? {
            if home.component_level(&topo, &c.template_id, &c.config) != crate::homes::Level::Control {
                return Ok(false);
            }
        }
    }
    Ok(true)
}
