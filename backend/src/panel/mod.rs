//! Wall panels (docs/plan-wall-panel.md): a touchscreen device that shows the
//! home's commands and up to 8 rooms, and switches their devices.
//!
//! A panel is an ordinary device (its own login, its own topics) that the
//! owner or an admin marked as a panel. Two things follow:
//!
//! - **Access** (`acl`): its login may also read the state of every device in
//!   its home and publish their commands (`…_cmd`) and pings. Never the
//!   server-only topics (keys, settings) and never updates (`ota/cmd`).
//! - **Layout**: the server publishes, retained, on
//!   `home/<home>/devices/<panel>/layout`, what the panel shows: its rooms (up
//!   to 8, scrolled on the panel) and
//!   their components (each resolved to the device it lives on), and the
//!   home-screen commands as the messages they send. `publisher` rebuilds it
//!   every few seconds and sends it only when its rev changes, so edits in the
//!   app reach the panel without hooks in every editor.

pub mod icons;

use std::collections::{BTreeMap, HashMap};

use actix_web::{HttpRequest, HttpResponse, web};
use chrono::Utc;
use diesel::prelude::*;
use diesel::sqlite::SqliteConnection;
use rumqttc::{AsyncClient, QoS};
use serde::Deserialize;
use serde_json::{Value, json};

use crate::automations::execute::{command_actions, component_command, home_component, resolve_device};
use crate::db::{DbPool, db_conn};
use crate::homes::require_home;
use crate::schema::{commands, panels, templates};

pub const MAX_ROOMS: usize = 8;
pub const LAYOUT: &str = "layout";
/// The panel's MQTT buffer is 32 KB; keep the layout inside it with room for
/// the topic.
pub const MAX_LAYOUT_BYTES: usize = 31 * 1024;
const REFRESH: std::time::Duration = std::time::Duration::from_secs(10);

pub fn layout_topic(home_id: &str, device_id: &str) -> String {
    format!("home/{home_id}/devices/{device_id}/{LAYOUT}")
}

// ── Storage ─────────────────────────────────────────────────────────────────

pub fn is_panel(conn: &mut SqliteConnection, home_id: &str, device_id: &str) -> QueryResult<bool> {
    diesel::select(diesel::dsl::exists(
        panels::table.filter(panels::device_id.eq(device_id)).filter(panels::home_id.eq(home_id)),
    ))
    .get_result(conn)
}

/// The rooms a panel shows, as stored (empty: the home's first 8).
pub fn rooms_of(conn: &mut SqliteConnection, home_id: &str, device_id: &str) -> QueryResult<Option<Vec<String>>> {
    let raw: Option<String> = panels::table
        .find(device_id)
        .filter(panels::home_id.eq(home_id))
        .select(panels::rooms)
        .first(conn)
        .optional()?;
    Ok(raw.map(|r| serde_json::from_str(&r).unwrap_or_default()))
}

/// Makes the device a panel showing the home's first rooms (a claimed Wall
/// Panel; the app's Wall panel card changes the rooms). Leaves an existing
/// panel's rooms alone.
pub fn mark(conn: &mut SqliteConnection, home_id: &str, device_id: &str) -> QueryResult<()> {
    diesel::insert_into(panels::table)
        .values((panels::device_id.eq(device_id), panels::home_id.eq(home_id), panels::updated_at.eq(Utc::now().naive_utc())))
        .on_conflict(panels::device_id)
        .do_nothing()
        .execute(conn)
        .map(|_| ())
}

fn all_panels(conn: &mut SqliteConnection) -> QueryResult<Vec<(String, String)>> {
    panels::table.select((panels::home_id, panels::device_id)).load(conn)
}

// ── Access ──────────────────────────────────────────────────────────────────

/// What a panel's login may do on another device's topic in its own home
/// (its own topics are `login::acl`'s). `acc`: 1 read, 2 write, 3 both,
/// 4 subscribe. Subscriptions with wildcards are checked as written; the
/// broker checks read access again for each message it delivers.
pub fn acl(home_id: &str, topic: &str, acc: i32) -> bool {
    let Some(rest) = topic.strip_prefix(&format!("home/{home_id}/devices/")) else { return false };
    let Some((_device, sub)) = rest.split_once('/') else { return false };
    if sub == "keys" || sub.starts_with("keys/") || sub == crate::ota::settings::SUFFIX {
        return false;
    }
    let is_ota = sub == "ota/cmd" || sub.starts_with("ota/");
    match acc {
        1 | 4 => !is_ota,
        2 | 3 => !is_ota && (sub.ends_with("_cmd") || sub == "ping"),
        _ => false,
    }
}

// ── Layout ──────────────────────────────────────────────────────────────────

/// Settings from a component's config the panel uses to draw it.
const CONFIG_KEYS: [&str; 6] = ["unit", "min", "max", "icon", "decimals", "acModes"];

fn rooms_for(conn: &mut SqliteConnection, home_id: &str, chosen: &[String]) -> QueryResult<Vec<(String, String)>> {
    let mut all: Vec<(String, String, i32)> = templates::table
        .filter(templates::user_id.eq(home_id))
        .select((templates::id, templates::name, templates::position))
        .load(conn)?;
    all.sort_by_key(|t| t.2);
    let out = if chosen.is_empty() {
        all.into_iter().take(MAX_ROOMS).map(|(id, name, _)| (id, name)).collect()
    } else {
        chosen
            .iter()
            .filter_map(|id| all.iter().find(|t| &t.0 == id).map(|t| (t.0.clone(), t.1.clone())))
            .take(MAX_ROOMS)
            .collect()
    };
    Ok(out)
}

fn tile(conn: &mut SqliteConnection, home_id: &str, c: &crate::templates::models::TemplateComponent) -> QueryResult<Option<Value>> {
    let Some(device) = resolve_device(conn, home_id, c)? else { return Ok(None) };
    let cfg: Value = serde_json::from_str(&c.config).unwrap_or(json!({}));
    let mut extra = serde_json::Map::new();
    for k in CONFIG_KEYS {
        if let Some(v) = cfg.get(k) {
            extra.insert(k.to_string(), v.clone());
        }
    }
    Ok(Some(json!({
        "id": c.id,
        "d": device,
        "t": c.component_type,
        "i": icons::tile_icon(&c.component_type, &c.label),
        "n": c.label,
        "s": c.topic_suffix,
        "c": c.cmd_suffix.clone().unwrap_or_else(|| "cmd".into()),
        "cfg": extra,
    })))
}

/// A command as the panel runs it: the plain messages it sends (`send`, as
/// `[device, suffix, payload]`), and its ACs (`ac`, as `[device, suffix,
/// "ON"|"OFF"]`), whose whole state the panel fills in from what the unit last
/// reported, like the app's `applyCommand`.
fn command(conn: &mut SqliteConnection, home_id: &str, id: &str) -> QueryResult<(Vec<Value>, Vec<Value>)> {
    let mut send = vec![];
    let mut ac = vec![];
    for (component_id, state) in command_actions(conn, home_id, id)?.unwrap_or_default() {
        let Some(c) = home_component(conn, home_id, &component_id)? else { continue };
        let Some(device) = resolve_device(conn, home_id, &c)? else { continue };
        if c.component_type == "ac" {
            ac.push(json!([device, c.topic_suffix, state.as_payload()]));
        } else if let Some((suffix, payload)) = component_command(&c.component_type, &c.topic_suffix, c.cmd_suffix.as_deref(), state) {
            send.push(json!([device, suffix, payload]));
        }
    }
    Ok((send, ac))
}

/// What the panel shows, without its rev.
pub fn build(conn: &mut SqliteConnection, home_id: &str, panel_id: &str) -> QueryResult<Value> {
    let chosen = rooms_of(conn, home_id, panel_id)?.unwrap_or_default();
    let tz: String = panels::table
        .find(panel_id)
        .select(panels::tz)
        .first::<String>(conn)
        .optional()?
        .filter(|t| !t.is_empty())
        .unwrap_or_else(|| "UTC0".into());
    let mut rooms = vec![];
    for (room_id, name) in rooms_for(conn, home_id, &chosen)? {
        let mut comps = crate::templates::db::list_components(conn, &room_id)?;
        comps.sort_by_key(|c| (c.grid_y, c.grid_x));
        let mut tiles = vec![];
        for c in &comps {
            tiles.extend(tile(conn, home_id, c)?);
        }
        rooms.push(json!({ "id": room_id, "name": name, "tiles": tiles }));
    }

    let home_cmds: Vec<(String, String, String, String)> = commands::table
        .filter(commands::user_id.eq(home_id))
        .filter(commands::show_on_home.eq(true))
        .order(commands::created_at.asc())
        .select((commands::id, commands::name, commands::icon, commands::color))
        .load(conn)?;
    let mut cmds = vec![];
    // Each icon the commands use, drawn once (icons.rs).
    let mut glyphs = BTreeMap::new();
    for (id, name, icon, color) in home_cmds {
        let (send, ac) = command(conn, home_id, &id)?;
        if !glyphs.contains_key(&icon) {
            if let Some(mask) = icons::encoded(&icon, icons::SIZE) {
                glyphs.insert(icon.clone(), mask);
            }
        }
        cmds.push(json!({ "id": id, "name": name, "icon": icon, "color": color, "send": send, "ac": ac }));
    }
    // Each tile icon the rooms use, drawn once, smaller.
    let mut tile_glyphs = BTreeMap::new();
    for room in &rooms {
        for t in room["tiles"].as_array().into_iter().flatten() {
            let name = t["i"].as_str().unwrap_or_default().to_string();
            if !tile_glyphs.contains_key(&name) {
                if let Some(mask) = icons::encoded(&name, icons::TILE_SIZE) {
                    tile_glyphs.insert(name, mask);
                }
            }
        }
    }
    Ok(json!({
        "v": 1,
        "tz": tz,
        "rooms": rooms,
        "commands": cmds,
        "icons": { "size": icons::SIZE, "a8": glyphs, "tileSize": icons::TILE_SIZE, "tile": tile_glyphs },
    }))
}

/// The layout on the wire, with its rev. Err when the panel couldn't hold it.
pub fn payload(layout: &Value) -> Result<(String, String), String> {
    let rev = crate::ota::settings::rev(layout);
    let mut out = layout.clone();
    out["rev"] = json!(rev);
    let s = out.to_string();
    if s.len() > MAX_LAYOUT_BYTES {
        return Err(format!("the panel's layout is {} bytes, more than the {MAX_LAYOUT_BYTES} it can hold", s.len()));
    }
    Ok((rev, s))
}

async fn publish(pool: &DbPool, mqtt: &AsyncClient, home_id: &str, panel_id: &str) -> Result<String, String> {
    let layout = {
        let mut conn = pool.get().map_err(|e| e.to_string())?;
        build(&mut conn, home_id, panel_id).map_err(|e| e.to_string())?
    };
    let (rev, body) = payload(&layout)?;
    mqtt.publish(layout_topic(home_id, panel_id), QoS::AtLeastOnce, true, body.into_bytes())
        .await
        .map_err(|e| e.to_string())?;
    Ok(rev)
}

/// Keeps every panel's retained layout current: rebuilt every few seconds,
/// sent when it changed (and once for each panel after the server starts).
pub fn start(pool: DbPool, mqtt: AsyncClient) {
    tokio::spawn(async move {
        let mut sent: HashMap<String, String> = HashMap::new();
        let mut tick = tokio::time::interval(REFRESH);
        tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        loop {
            tick.tick().await;
            let built: Vec<(String, String, Result<(String, String), String>)> = {
                let Ok(mut conn) = pool.get() else { continue };
                let list = all_panels(&mut conn).unwrap_or_else(|e| {
                    log::error!("[panel] listing panels: {e}");
                    vec![]
                });
                list.into_iter()
                    .map(|(home, panel)| {
                        let p = build(&mut conn, &home, &panel).map_err(|e| e.to_string()).and_then(|l| payload(&l));
                        (home, panel, p)
                    })
                    .collect()
            };
            sent.retain(|panel, _| built.iter().any(|(_, p, _)| p == panel));
            for (home, panel, result) in built {
                match result {
                    Ok((rev, body)) if sent.get(&panel) != Some(&rev) => {
                        if mqtt.publish(layout_topic(&home, &panel), QoS::AtLeastOnce, true, body.into_bytes()).await.is_ok() {
                            log::info!("[panel] layout for {panel}: rev {rev}");
                            sent.insert(panel, rev);
                        }
                    }
                    Ok(_) => {}
                    Err(e) => log::warn!("[panel] layout for {panel}: {e}"),
                }
            }
        }
    });
}

// ── API ─────────────────────────────────────────────────────────────────────

/// GET /devices/{id}/panel: whether the device is a panel, and its rooms.
pub async fn get_api(pool: web::Data<DbPool>, path: web::Path<String>, req: HttpRequest) -> HttpResponse {
    let device_id = path.into_inner();
    let conn = &mut db_conn!(pool);
    let home = match require_home(&req, conn) {
        Ok(h) => h,
        Err(r) => return r,
    };
    if let Err(r) = home.require_manage() {
        return r;
    }
    if crate::templates::db::get_managed_device(conn, &device_id, &home.home_id).ok().flatten().is_none() {
        return HttpResponse::NotFound().json(json!({"error": "device not found"}));
    }
    match rooms_of(conn, &home.home_id, &device_id) {
        Ok(Some(rooms)) => HttpResponse::Ok().json(json!({ "panel": true, "rooms": rooms })),
        Ok(None) => HttpResponse::Ok().json(json!({ "panel": false, "rooms": [] })),
        Err(e) => {
            log::error!("[panel] get {device_id}: {e}");
            HttpResponse::InternalServerError().finish()
        }
    }
}

#[derive(Deserialize)]
pub struct PanelBody {
    #[serde(default)]
    pub rooms: Vec<String>,
    /// POSIX TZ for the panel's clock; empty keeps the stored one.
    #[serde(default)]
    pub tz: String,
}

/// PUT /devices/{id}/panel {rooms}: make the device a panel showing these
/// rooms (up to 8, in order; none = the home's first 8).
pub async fn put_api(
    pool: web::Data<DbPool>,
    mqtt: web::Data<AsyncClient>,
    body: web::Json<PanelBody>,
    path: web::Path<String>,
    req: HttpRequest,
) -> HttpResponse {
    let device_id = path.into_inner();
    let home_id = {
        let conn = &mut db_conn!(pool);
        let home = match require_home(&req, conn) {
            Ok(h) => h,
            Err(r) => return r,
        };
        if let Err(r) = home.require_manage() {
            return r;
        }
        if crate::templates::db::get_managed_device(conn, &device_id, &home.home_id).ok().flatten().is_none() {
            return HttpResponse::NotFound().json(json!({"error": "device not found"}));
        }
        if body.rooms.len() > MAX_ROOMS {
            return HttpResponse::BadRequest().json(json!({"error": format!("a panel shows at most {MAX_ROOMS} rooms")}));
        }
        let known = match rooms_for(conn, &home.home_id, &body.rooms) {
            Ok(r) => r,
            Err(e) => {
                log::error!("[panel] rooms for {device_id}: {e}");
                return HttpResponse::InternalServerError().finish();
            }
        };
        if !body.rooms.is_empty() && known.len() != body.rooms.len() {
            return HttpResponse::BadRequest().json(json!({"error": "unknown room"}));
        }
        let rooms = json!(body.rooms).to_string();
        let tz = body.tz.chars().filter(|c| !c.is_control()).take(64).collect::<String>();
        let now = Utc::now().naive_utc();
        let saved = diesel::insert_into(panels::table)
            .values((
                panels::device_id.eq(&device_id),
                panels::home_id.eq(&home.home_id),
                panels::rooms.eq(&rooms),
                panels::tz.eq(&tz),
                panels::updated_at.eq(now),
            ))
            .on_conflict(panels::device_id)
            .do_update()
            .set((panels::rooms.eq(&rooms), panels::updated_at.eq(now)))
            .execute(conn)
            .and_then(|_| {
                if tz.is_empty() {
                    return Ok(0);
                }
                diesel::update(panels::table.find(&device_id)).set(panels::tz.eq(&tz)).execute(conn)
            });
        if let Err(e) = saved {
            log::error!("[panel] save {device_id}: {e}");
            return HttpResponse::InternalServerError().finish();
        }
        home.home_id
    };
    match publish(&pool, &mqtt, &home_id, &device_id).await {
        Ok(rev) => HttpResponse::Ok().json(json!({ "panel": true, "rooms": body.rooms, "rev": rev })),
        Err(e) => HttpResponse::BadRequest().json(json!({ "error": e })),
    }
}

/// DELETE /devices/{id}/panel: back to an ordinary device.
pub async fn delete_api(
    pool: web::Data<DbPool>,
    mqtt: web::Data<AsyncClient>,
    path: web::Path<String>,
    req: HttpRequest,
) -> HttpResponse {
    let device_id = path.into_inner();
    let home_id = {
        let conn = &mut db_conn!(pool);
        let home = match require_home(&req, conn) {
            Ok(h) => h,
            Err(r) => return r,
        };
        if let Err(r) = home.require_manage() {
            return r;
        }
        if crate::templates::db::get_managed_device(conn, &device_id, &home.home_id).ok().flatten().is_none() {
            return HttpResponse::NotFound().json(json!({"error": "device not found"}));
        }
        let gone = diesel::delete(panels::table.find(&device_id).filter(panels::home_id.eq(&home.home_id))).execute(conn);
        if let Err(e) = gone {
            log::error!("[panel] delete {device_id}: {e}");
            return HttpResponse::InternalServerError().finish();
        }
        home.home_id
    };
    mqtt.publish(layout_topic(&home_id, &device_id), QoS::AtLeastOnce, true, Vec::<u8>::new()).await.ok();
    HttpResponse::NoContent().finish()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::automations::models::Power;

    const H: &str = "home1";

    #[test]
    fn a_panel_reads_its_homes_devices_but_not_their_secrets_or_updates() {
        assert!(acl(H, "home/home1/devices/lamp/relay", 1));
        assert!(acl(H, "home/home1/devices/ac1/ac/temp", 1));
        assert!(acl(H, "home/home1/devices/+/+", 4));
        assert!(acl(H, "home/home1/devices/+/#", 4));
        assert!(!acl(H, "home/home1/devices/lamp/keys", 1));
        assert!(!acl(H, "home/home1/devices/lamp/keys/new", 1));
        assert!(!acl(H, "home/home1/devices/lamp/settings", 1));
        assert!(!acl(H, "home/home1/devices/lamp/ota/cmd", 1));
        assert!(!acl(H, "home/other/devices/lamp/relay", 1));
        assert!(!acl(H, "home/home1/builds/x", 1));
    }

    #[test]
    fn a_panel_publishes_only_commands_and_pings() {
        assert!(acl(H, "home/home1/devices/lamp/relay_cmd", 2));
        assert!(acl(H, "home/home1/devices/ac1/ac/ac_cmd", 2));
        assert!(acl(H, "home/home1/devices/lamp/ping", 2));
        assert!(!acl(H, "home/home1/devices/lamp/relay", 2));
        assert!(!acl(H, "home/home1/devices/lamp/status", 2));
        assert!(!acl(H, "home/home1/devices/lamp/nvs_clear", 2));
        assert!(!acl(H, "home/home1/devices/lamp/restart", 2));
        assert!(!acl(H, "home/home1/devices/lamp/ota/cmd", 2));
        assert!(!acl(H, "home/home1/devices/lamp/settings", 2));
        assert!(!acl(H, "home/other/devices/lamp/relay_cmd", 2));
    }

    #[test]
    fn the_layout_carries_its_rev_and_refuses_what_a_panel_cant_hold() {
        let l = json!({ "v": 1, "rooms": [], "commands": [] });
        let (rev, body) = payload(&l).unwrap();
        assert_eq!(serde_json::from_str::<Value>(&body).unwrap()["rev"], rev);
        let big = json!({ "v": 1, "rooms": [{ "name": "x".repeat(MAX_LAYOUT_BYTES) }], "commands": [] });
        assert!(payload(&big).is_err());
    }

    #[test]
    fn power_payloads_match_the_app() {
        assert_eq!(Power::On.as_payload(), "ON");
    }
}
