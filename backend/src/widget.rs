//! The Android home-screen widget's cloud path. The widget shows the lights a
//! member picked in the app and switches them straight over the home Wi-Fi
//! when it can; these endpoints are what it falls back to anywhere else, and
//! where it reads the lights' current state from.

use std::collections::HashMap;

use actix_web::{HttpRequest, HttpResponse, web};
use diesel::prelude::*;
use diesel::sqlite::SqliteConnection;
use rumqttc::{AsyncClient, QoS};
use serde::{Deserialize, Serialize};
use serde_json::json;

use crate::automations::execute::plan_component;
use crate::automations::models::Power;
use crate::db::{DbPool, db_conn};
use crate::homes::db::Topology;
use crate::homes::{HomeCtx, Level, NOT_ALLOWED_DEVICE, forbidden, require_home};
use crate::schema::{device_states, template_components, templates};
use crate::templates::models::TemplateComponent;

/// Component types the widget offers: the ones with a plain on/off.
pub const LIGHT_TYPES: [&str; 2] = ["toggle", "dimmer"];
/// Most lights one request may ask about (the widget shows six).
const MAX_IDS: usize = 12;

#[derive(Deserialize)]
pub struct LightsQuery {
    /// Comma-separated component ids, in the order the widget shows them.
    ids: String,
}

#[derive(Serialize, Debug, PartialEq)]
pub struct WidgetLight {
    id: String,
    name: String,
    room: String,
    kind: String,
    /// The ESP32 it runs on, so the widget can reach it over the LAN.
    device_id: Option<String>,
    /// The command key the device listens on (LAN `key`, MQTT topic suffix).
    cmd_key: String,
    /// None when the device hasn't reported a state yet.
    on: Option<bool>,
    can_control: bool,
}

#[derive(Deserialize)]
pub struct SetLight {
    on: bool,
}

/// Whether a reported state means "on", as the dashboard reads it.
fn is_on(kind: &str, state: &str) -> bool {
    match kind {
        "dimmer" => state.trim().parse::<i64>().map(|v| v > 0).unwrap_or(false),
        _ => state == "ON",
    }
}

fn parse_ids(raw: &str) -> Vec<String> {
    let mut ids: Vec<String> = Vec::new();
    for id in raw.split(',').map(str::trim).filter(|s| !s.is_empty()) {
        if !ids.iter().any(|i| i == id) {
            ids.push(id.to_string());
        }
    }
    ids.truncate(MAX_IDS);
    ids
}

fn level(home: &HomeCtx, topo: &Topology, c: &TemplateComponent) -> Level {
    if home.unrestricted() { Level::Control } else { home.component_level(topo, &c.template_id, &c.config) }
}

/// GET /api/widget/lights?ids=a,b,c — the asked-for lights this member can
/// see, in the order asked, with their last reported state. Ids that are gone
/// or hidden are left out, which is how the widget learns to drop them.
pub async fn widget_lights_api(pool: web::Data<DbPool>, req: HttpRequest, query: web::Query<LightsQuery>) -> HttpResponse {
    let conn = &mut db_conn!(pool);
    let home = match require_home(&req, conn) {
        Ok(h) => h,
        Err(r) => return r,
    };
    let ids = parse_ids(&query.ids);
    if ids.is_empty() {
        return HttpResponse::Ok().json(json!({ "lights": [] }));
    }
    match load_lights(conn, &home, &ids) {
        Ok(lights) => HttpResponse::Ok().json(json!({ "lights": lights })),
        Err(e) => {
            log::error!("[widget] loading lights: {e}");
            HttpResponse::InternalServerError().finish()
        }
    }
}

fn load_lights(conn: &mut SqliteConnection, home: &HomeCtx, ids: &[String]) -> QueryResult<Vec<WidgetLight>> {
    let rows: Vec<(TemplateComponent, String)> = template_components::table
        .inner_join(templates::table)
        .filter(templates::user_id.eq(&home.home_id))
        .filter(template_components::id.eq_any(ids))
        .filter(template_components::component_type.eq_any(LIGHT_TYPES))
        .select((TemplateComponent::as_select(), templates::name))
        .load(conn)?;
    let topo = Topology::load(conn, &home.home_id)?;

    // Each visible light, with the device_states key its state is kept under.
    let mut found: Vec<(WidgetLight, Option<String>)> = Vec::new();
    for (c, room) in rows {
        let lvl = level(home, &topo, &c);
        if !lvl.visible() {
            continue;
        }
        let device_id = topo.component_device(&c.template_id, &c.config).map(str::to_string);
        let state_key = device_id.as_ref().map(|d| format!("{d}/{}", c.topic_suffix));
        let light = WidgetLight {
            id: c.id,
            name: c.label,
            room,
            kind: c.component_type,
            device_id,
            cmd_key: c.cmd_suffix.unwrap_or_else(|| "cmd".to_string()),
            on: None,
            can_control: lvl == Level::Control,
        };
        found.push((light, state_key));
    }

    let keys: Vec<&String> = found.iter().filter_map(|(_, k)| k.as_ref()).collect();
    let states: HashMap<String, String> = device_states::table
        .filter(device_states::user_id.eq(&home.home_id))
        .filter(device_states::device_id.eq_any(keys))
        .select((device_states::device_id, device_states::state))
        .load::<(String, String)>(conn)?
        .into_iter()
        .collect();

    let mut lights: Vec<WidgetLight> = found
        .into_iter()
        .map(|(mut light, key)| {
            light.on = key.and_then(|k| states.get(&k)).map(|s| is_on(&light.kind, s));
            light
        })
        .collect();
    lights.sort_by_key(|l| ids.iter().position(|i| *i == l.id));
    Ok(lights)
}

/// POST /api/widget/lights/{id} {"on": bool} — switch one light through the
/// broker, exactly as the dashboard would over MQTT.
pub async fn widget_set_light_api(
    pool: web::Data<DbPool>,
    mqtt: web::Data<AsyncClient>,
    req: HttpRequest,
    path: web::Path<String>,
    body: web::Json<SetLight>,
) -> HttpResponse {
    let id = path.into_inner();
    let state = if body.on { Power::On } else { Power::Off };
    let planned = {
        let conn = &mut db_conn!(pool);
        let home = match require_home(&req, conn) {
            Ok(h) => h,
            Err(r) => return r,
        };
        match plan_light(conn, &home, &id, state) {
            Ok(Ok(p)) => p,
            Ok(Err(r)) => return r,
            Err(e) => {
                log::error!("[widget] planning {id}: {e}");
                return HttpResponse::InternalServerError().finish();
            }
        }
    };
    let (topic, payload) = planned;
    match mqtt.publish(&topic, QoS::AtLeastOnce, false, payload).await {
        Ok(()) => HttpResponse::Ok().json(json!({ "ok": true })),
        Err(e) => {
            log::error!("[widget] publish {topic}: {e}");
            HttpResponse::ServiceUnavailable().json(json!({ "error": "couldn't reach the device right now" }))
        }
    }
}

/// The topic + payload for switching a light, or the response refusing it.
fn plan_light(
    conn: &mut SqliteConnection,
    home: &HomeCtx,
    id: &str,
    state: Power,
) -> QueryResult<Result<(String, String), HttpResponse>> {
    let Some(c) = template_components::table
        .inner_join(templates::table)
        .filter(templates::user_id.eq(&home.home_id))
        .filter(template_components::id.eq(id))
        .filter(template_components::component_type.eq_any(LIGHT_TYPES))
        .select(TemplateComponent::as_select())
        .first::<TemplateComponent>(conn)
        .optional()?
    else {
        return Ok(Err(HttpResponse::NotFound().finish()));
    };
    if let Some(topo) = home.topology(conn)? {
        match home.component_level(&topo, &c.template_id, &c.config) {
            Level::Control => {}
            Level::View => return Ok(Err(forbidden(NOT_ALLOWED_DEVICE))),
            Level::None => return Ok(Err(HttpResponse::NotFound().finish())),
        }
    }
    Ok(match plan_component(conn, &home.home_id, id, state)? {
        Some(p) => Ok(p),
        None => Err(HttpResponse::Conflict().json(json!({ "error": "this light has no device to send to" }))),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_state_like_the_dashboard() {
        assert!(is_on("toggle", "ON"));
        assert!(!is_on("toggle", "OFF"));
        assert!(!is_on("toggle", "on"));
        assert!(is_on("dimmer", "40"));
        assert!(!is_on("dimmer", "0"));
        assert!(!is_on("dimmer", "garbage"));
    }

    #[test]
    fn ids_are_trimmed_deduplicated_and_capped() {
        assert_eq!(parse_ids(" a, b,,a ,c"), vec!["a", "b", "c"]);
        assert!(parse_ids("").is_empty());
        let many = (0..20).map(|i| i.to_string()).collect::<Vec<_>>().join(",");
        assert_eq!(parse_ids(&many).len(), MAX_IDS);
    }
}
