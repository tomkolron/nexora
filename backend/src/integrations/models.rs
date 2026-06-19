use chrono::NaiveDateTime;
use diesel::prelude::*;
use serde::{Deserialize, Serialize};

#[derive(Queryable, Selectable, Debug, Clone)]
#[diesel(table_name = crate::schema::integrations)]
pub struct Integration {
    pub id: String,
    pub user_id: String,
    pub kind: String,
    pub name: String,
    pub config: String,
    pub status: String,
    pub error: Option<String>,
    pub created_at: NaiveDateTime,
}

/// API response shape for listing integrations — config (credentials) intentionally excluded.
#[derive(Serialize, Debug)]
pub struct IntegrationSummary {
    pub id: String,
    pub kind: String,
    pub name: String,
    pub status: String,
    pub error: Option<String>,
    pub created_at: NaiveDateTime,
}

impl From<Integration> for IntegrationSummary {
    fn from(i: Integration) -> Self {
        IntegrationSummary {
            id: i.id,
            kind: i.kind,
            name: i.name,
            status: i.status,
            error: i.error,
            created_at: i.created_at,
        }
    }
}

#[derive(Insertable)]
#[diesel(table_name = crate::schema::integrations)]
pub struct NewIntegration {
    pub id: String,
    pub user_id: String,
    pub kind: String,
    pub name: String,
    pub config: String,
}

#[derive(Queryable, Selectable, Serialize, Debug, Clone)]
#[diesel(table_name = crate::schema::integration_devices)]
pub struct IntegrationDevice {
    pub id: String,
    pub integration_id: String,
    pub external_id: String,
    pub name: String,
    pub device_type: String,
    pub state: Option<String>,
    pub updated_at: Option<NaiveDateTime>,
    pub room_id: Option<String>,
    pub position: i32,
}

#[derive(Insertable, AsChangeset)]
#[diesel(table_name = crate::schema::integration_devices)]
pub struct UpsertIntegrationDevice {
    pub id: String,
    pub integration_id: String,
    pub external_id: String,
    pub name: String,
    pub device_type: String,
}

#[derive(Deserialize)]
pub struct CreateIntegrationBody {
    pub kind: String,
    pub name: String,
    pub config: serde_json::Value,
}

#[derive(Deserialize)]
pub struct SendCommandBody {
    pub command: String,
    pub params: Option<serde_json::Value>,
}

#[derive(Deserialize)]
pub struct AssignRoomBody {
    pub room_id: Option<String>,
}

#[derive(Deserialize)]
pub struct ReorderDevicesBody {
    pub ids: Vec<String>,
}
