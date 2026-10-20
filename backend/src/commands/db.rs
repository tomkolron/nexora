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
        let deleted = diesel::delete(
            commands::table.filter(commands::id.eq(id).and(commands::user_id.eq(user_id))),
        )
        .execute(conn)?;
        if deleted > 0 {
            record_tombstone(conn, user_id, "commands", id, Utc::now().naive_utc())?;
        }
        Ok(deleted)
    })
}
