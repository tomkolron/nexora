use chrono::NaiveDateTime;
use diesel::prelude::*;
use serde::{Deserialize, Serialize};

#[derive(Queryable, Selectable, Serialize, Debug, Clone)]
#[diesel(table_name = crate::schema::templates)]
pub struct Template {
    pub id: String,
    pub user_id: String,
    pub name: String,
    pub created_at: NaiveDateTime,
    pub position: i32,
    pub updated_at: NaiveDateTime,
}

#[derive(Insertable)]
#[diesel(table_name = crate::schema::templates)]
pub struct NewTemplate {
    pub id: String,
    pub user_id: String,
    pub name: String,
    pub position: i32,
    pub updated_at: NaiveDateTime,
}

#[derive(Queryable, Selectable, Serialize, Deserialize, Debug, Clone)]
#[diesel(table_name = crate::schema::template_components)]
pub struct TemplateComponent {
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
    pub created_at: NaiveDateTime,
    pub updated_at: NaiveDateTime,
}

#[derive(Insertable)]
#[diesel(table_name = crate::schema::template_components)]
pub struct NewTemplateComponent {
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
    pub updated_at: NaiveDateTime,
}

#[derive(Queryable, Selectable, Serialize, Debug, Clone)]
#[diesel(table_name = crate::schema::managed_devices)]
pub struct ManagedDevice {
    pub id: String,
    pub user_id: String,
    pub template_id: Option<String>,
    pub name: String,
    pub created_at: NaiveDateTime,
    pub updated_at: NaiveDateTime,
}

#[derive(Insertable)]
#[diesel(table_name = crate::schema::managed_devices)]
pub struct NewManagedDevice {
    pub id: String,
    pub user_id: String,
    pub template_id: Option<String>,
    pub name: String,
    pub updated_at: NaiveDateTime,
}
