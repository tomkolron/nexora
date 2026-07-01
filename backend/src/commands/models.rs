use chrono::NaiveDateTime;
use diesel::prelude::*;
use serde::Serialize;

#[derive(Queryable, Selectable, Serialize, Debug, Clone)]
#[diesel(table_name = crate::schema::commands)]
pub struct Command {
    pub id: String,
    pub user_id: String,
    pub name: String,
    pub icon: String,
    pub color: String,
    /// JSON string: map of device key → "on" | "off".
    pub actions: String,
    pub created_at: NaiveDateTime,
    pub show_on_home: bool,
    pub updated_at: NaiveDateTime,
}

#[derive(Insertable)]
#[diesel(table_name = crate::schema::commands)]
pub struct NewCommand {
    pub id: String,
    pub user_id: String,
    pub name: String,
    pub icon: String,
    pub color: String,
    pub actions: String,
    pub show_on_home: bool,
    pub updated_at: NaiveDateTime,
}
