//! The Android home-screen widget's cloud path. The widget shows the lights
//! and commands a member picked in the app and sends them straight over the
//! home Wi-Fi when it can; these endpoints are what it falls back to anywhere
//! else, and where it reads the lights' current state from.

use std::collections::HashMap;

use actix_web::{HttpRequest, HttpResponse, web};
use diesel::prelude::*;
use diesel::sqlite::SqliteConnection;
use rumqttc::{AsyncClient, QoS};
use serde::{Deserialize, Serialize};
use serde_json::json;

use crate::automations::execute::{plan_component, run_actions};
use crate::automations::models::{Action, Power, Target};
use crate::db::{DbPool, db_conn};
use crate::homes::db::Topology;
use crate::homes::{HomeCtx, Level, NOT_ALLOWED_DEVICE, forbidden, require_home};
use crate::schema::{commands, device_states, template_components, templates};
use crate::templates::models::TemplateComponent;

/// Component types the widget switches: the ones with a plain on/off.
pub const LIGHT_TYPES: [&str; 2] = ["toggle", "dimmer"];
/// Component types the widget shows a reading for.
pub const READING_TYPES: [&str; 2] = ["gauge", "sensor"];
/// Most tiles one request may ask about (the widget shows eight).
const MAX_IDS: usize = 12;

#[derive(Deserialize)]
pub struct LightsQuery {
    /// Comma-separated component ids, in the order the widget shows them.
    #[serde(default)]
    ids: String,
    /// Comma-separated command ids the widget shows.
    #[serde(default)]
    commands: String,
}

#[derive(Serialize, Debug, PartialEq)]
pub struct WidgetCommand {
    id: String,
    name: String,
    icon: String,
    color: String,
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
    /// Lights: None when the device hasn't reported a state yet.
    on: Option<bool>,
    /// Gauges and sensors: the last reading as the app's tile shows it.
    value: Option<String>,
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

/// A gauge's reading with its unit, exactly as the dashboard labels it
/// (DeviceWidget.tsx resolveGauge): one decimal, "°C" and "%" stuck to the
/// number, any other unit after a space.
fn gauge_label(config: &str, state: &str) -> Option<String> {
    let value = state.trim().parse::<f64>().ok().filter(|v| v.is_finite())?;
    let cfg = serde_json::from_str::<serde_json::Value>(config).unwrap_or_default();
    let unit = match cfg.get("preset").and_then(|p| p.as_str()).unwrap_or("percentage") {
        "temperature" if cfg.get("scale").and_then(|s| s.as_str()) == Some("F") => "°F".to_string(),
        "temperature" => "°C".to_string(),
        "range" => cfg.get("unit").and_then(|u| u.as_str()).unwrap_or("").to_string(),
        _ => "%".to_string(),
    };
    let sep = if unit.is_empty() || unit == "%" || unit.starts_with('°') { "" } else { " " };
    Some(format!("{value:.1}{sep}{unit}"))
}

/// What a reading tile shows for a reported state.
fn reading(kind: &str, config: &str, state: &str) -> Option<String> {
    match kind {
        "gauge" => gauge_label(config, state),
        _ => Some(state.to_string()).filter(|s| !s.is_empty()),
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

/// GET /api/widget/lights?ids=a,b,c — the asked-for lights, gauges and
/// sensors this member can see, in the order asked, with their last reported
/// state. Ids that are gone
/// or hidden are left out, which is how the widget learns to drop them.
pub async fn widget_lights_api(pool: web::Data<DbPool>, req: HttpRequest, query: web::Query<LightsQuery>) -> HttpResponse {
    let conn = &mut db_conn!(pool);
    let home = match require_home(&req, conn) {
        Ok(h) => h,
        Err(r) => return r,
    };
    let ids = parse_ids(&query.ids);
    let command_ids = parse_ids(&query.commands);
    let loaded = load_lights(conn, &home, &ids).and_then(|lights| Ok((lights, load_commands(conn, &home, &command_ids)?)));
    match loaded {
        Ok((lights, commands)) => HttpResponse::Ok().json(json!({ "lights": lights, "commands": commands })),
        Err(e) => {
            log::error!("[widget] loading lights: {e}");
            HttpResponse::InternalServerError().finish()
        }
    }
}

/// The asked-for commands that still exist, for their current name and look.
fn load_commands(conn: &mut SqliteConnection, home: &HomeCtx, ids: &[String]) -> QueryResult<Vec<WidgetCommand>> {
    if ids.is_empty() {
        return Ok(Vec::new());
    }
    let mut found: Vec<WidgetCommand> = commands::table
        .filter(commands::user_id.eq(&home.home_id))
        .filter(commands::id.eq_any(ids))
        .select((commands::id, commands::name, commands::icon, commands::color))
        .load::<(String, String, String, String)>(conn)?
        .into_iter()
        .map(|(id, name, icon, color)| WidgetCommand { id, name, icon, color })
        .collect();
    found.sort_by_key(|c| ids.iter().position(|i| *i == c.id));
    Ok(found)
}

/// The on/off actions a command's stored JSON names (component id → "on"/"off").
fn command_actions(raw: &str) -> Vec<Action> {
    let Ok(serde_json::Value::Object(map)) = serde_json::from_str::<serde_json::Value>(raw) else {
        return Vec::new();
    };
    map.into_iter()
        .filter_map(|(id, v)| {
            let state = match v.as_str()? {
                "on" => Power::On,
                "off" => Power::Off,
                _ => return None,
            };
            Some(Action { target: Target::Component { id }, state })
        })
        .collect()
}

/// POST /api/widget/commands/{id} — run a command, as tapping it in the app
/// does. Anyone in the home may run one: saving a command already checks it
/// stays inside its author's limits (commands::db::controls_all).
pub async fn widget_run_command_api(
    pool: web::Data<DbPool>,
    mqtt: web::Data<AsyncClient>,
    req: HttpRequest,
    path: web::Path<String>,
) -> HttpResponse {
    let id = path.into_inner();
    let (home_id, actions) = {
        let conn = &mut db_conn!(pool);
        let home = match require_home(&req, conn) {
            Ok(h) => h,
            Err(r) => return r,
        };
        let stored: Option<String> = match commands::table
            .find(&id)
            .filter(commands::user_id.eq(&home.home_id))
            .select(commands::actions)
            .first(conn)
            .optional()
        {
            Ok(s) => s,
            Err(e) => {
                log::error!("[widget] loading command {id}: {e}");
                return HttpResponse::InternalServerError().finish();
            }
        };
        let Some(raw) = stored else {
            return HttpResponse::NotFound().finish();
        };
        (home.home_id, command_actions(&raw))
    };
    let sent = run_actions(&pool, &mqtt, &home_id, &actions).await;
    if sent == 0 && !actions.is_empty() {
        return HttpResponse::ServiceUnavailable().json(json!({ "error": "couldn't reach the devices right now" }));
    }
    HttpResponse::Ok().json(json!({ "sent": sent, "total": actions.len() }))
}

fn load_lights(conn: &mut SqliteConnection, home: &HomeCtx, ids: &[String]) -> QueryResult<Vec<WidgetLight>> {
    let rows: Vec<(TemplateComponent, String)> = template_components::table
        .inner_join(templates::table)
        .filter(templates::user_id.eq(&home.home_id))
        .filter(template_components::id.eq_any(ids))
        .filter(template_components::component_type.eq_any(LIGHT_TYPES.iter().chain(READING_TYPES.iter())))
        .select((TemplateComponent::as_select(), templates::name))
        .load(conn)?;
    let topo = Topology::load(conn, &home.home_id)?;

    // Each visible tile, with the device_states key its state is kept under
    // (and, for gauges, the config that says how to label it).
    let mut found: Vec<(WidgetLight, Option<String>, String)> = Vec::new();
    for (c, room) in rows {
        let lvl = level(home, &topo, &c);
        if !lvl.visible() {
            continue;
        }
        let device_id = topo.component_device(&c.template_id, &c.config).map(str::to_string);
        let state_key = device_id.as_ref().map(|d| format!("{d}/{}", c.topic_suffix));
        let switchable = lvl == Level::Control && LIGHT_TYPES.contains(&c.component_type.as_str());
        let light = WidgetLight {
            id: c.id,
            name: c.label,
            room,
            kind: c.component_type,
            device_id,
            cmd_key: c.cmd_suffix.unwrap_or_else(|| "cmd".to_string()),
            on: None,
            value: None,
            can_control: switchable,
        };
        found.push((light, state_key, c.config));
    }

    let keys: Vec<&String> = found.iter().filter_map(|(_, k, _)| k.as_ref()).collect();
    let states: HashMap<String, String> = device_states::table
        .filter(device_states::user_id.eq(&home.home_id))
        .filter(device_states::device_id.eq_any(keys))
        .select((device_states::device_id, device_states::state))
        .load::<(String, String)>(conn)?
        .into_iter()
        .collect();

    let mut lights: Vec<WidgetLight> = found
        .into_iter()
        .map(|(mut light, key, config)| {
            if let Some(state) = key.and_then(|k| states.get(&k)) {
                if READING_TYPES.contains(&light.kind.as_str()) {
                    light.value = reading(&light.kind, &config, state);
                } else {
                    light.on = Some(is_on(&light.kind, state));
                }
            }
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
    fn gauges_read_like_the_dashboard() {
        assert_eq!(gauge_label("{}", "48").as_deref(), Some("48.0%"));
        assert_eq!(gauge_label(r#"{"preset":"temperature"}"#, "23.46").as_deref(), Some("23.5°C"));
        assert_eq!(gauge_label(r#"{"preset":"temperature","scale":"F"}"#, "71").as_deref(), Some("71.0°F"));
        assert_eq!(gauge_label(r#"{"preset":"range","unit":"kPa"}"#, "101.3").as_deref(), Some("101.3 kPa"));
        assert_eq!(gauge_label("{}", "nan?"), None);
        assert_eq!(reading("sensor", "{}", "open").as_deref(), Some("open"));
    }

    #[test]
    fn command_actions_keep_on_and_off_only() {
        let mut a = command_actions(r#"{"x":"on","y":"off","z":"dim"}"#);
        a.sort_by_key(|a| format!("{:?}", a.target));
        assert_eq!(a.len(), 2);
        assert_eq!(a[0].state, Power::On);
        assert_eq!(a[1].state, Power::Off);
        assert!(command_actions("not json").is_empty());
    }

    #[test]
    fn ids_are_trimmed_deduplicated_and_capped() {
        assert_eq!(parse_ids(" a, b,,a ,c"), vec!["a", "b", "c"]);
        assert!(parse_ids("").is_empty());
        let many = (0..20).map(|i| i.to_string()).collect::<Vec<_>>().join(",");
        assert_eq!(parse_ids(&many).len(), MAX_IDS);
    }
}
