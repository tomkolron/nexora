use actix_web::{HttpRequest, HttpResponse, web};
use chrono::Utc;
use rumqttc::AsyncClient;
use serde::{Deserialize, Serialize};

use super::db::{self, PushCommand, PushComponent, PushDelete, PushDevice, PushPayload, PushTemplate};
use super::notify::publish_sync_available;
use crate::db::{DbPool, db_conn};
use crate::homes::require_home;

// ── GET /sync/snapshot ────────────────────────────────────────────────────────

#[derive(Serialize)]
pub struct SnapshotResponse<'a> {
    pub server_time: String,
    pub templates: &'a Vec<crate::templates::models::Template>,
    pub components: &'a Vec<crate::templates::models::TemplateComponent>,
    pub devices: &'a Vec<crate::templates::models::ManagedDevice>,
    pub commands: &'a Vec<crate::commands::models::Command>,
    pub device_states: &'a Vec<crate::devices::models::DeviceState>,
}

pub async fn snapshot_api(pool: web::Data<DbPool>, req: HttpRequest) -> HttpResponse {
    let conn = &mut db_conn!(pool);
    let home = match require_home(&req, conn) {
        Ok(h) => h,
        Err(r) => return r,
    };
    let read_started = Utc::now().naive_utc();
    match db::snapshot(conn, &home.home_id).and_then(|mut snap| {
        hide_restricted(&home, conn, &mut snap.templates, &mut snap.components, &mut snap.devices, &mut snap.device_states)?;
        Ok(snap)
    }) {
        Ok(snap) => {
            let server_time = db::cursor_for(read_started).and_utc().to_rfc3339();
            HttpResponse::Ok().json(SnapshotResponse {
                server_time: server_time.clone(),
                templates: &snap.templates,
                components: &snap.components,
                devices: &snap.devices,
                commands: &snap.commands,
                device_states: &snap.device_states,
            })
        }
        Err(e) => {
            log::error!("sync snapshot: {e}");
            HttpResponse::InternalServerError().finish()
        }
    }
}

// ── GET /sync/changes?since=<rfc3339> ────────────────────────────────────────

fn is_command(kind: &str) -> bool {
    matches!(kind, "command" | "commands")
}

/// Leaves out the rooms, devices, components and states a member can't see.
fn hide_restricted(
    home: &crate::homes::HomeCtx,
    conn: &mut diesel::SqliteConnection,
    templates: &mut Vec<crate::templates::models::Template>,
    components: &mut Vec<crate::templates::models::TemplateComponent>,
    devices: &mut Vec<crate::templates::models::ManagedDevice>,
    states: &mut Vec<crate::devices::models::DeviceState>,
) -> diesel::QueryResult<()> {
    let Some(topo) = home.topology(conn)? else {
        return Ok(());
    };
    templates.retain(|t| home.room_level(&t.id).visible());
    components.retain(|c| home.component_level(&topo, &c.template_id, &c.config).visible());
    devices.retain(|d| home.device_level(&d.id, d.template_id.as_deref()).visible());
    // State keys are "<device id>/<topic>".
    states.retain(|st| {
        let device = st.device_id.split('/').next().unwrap_or_default();
        home.device_level(device, topo.room_of_device(device)).visible()
    });
    Ok(())
}

/// Whether to resend everything the member can see instead of a diff:
/// - always for someone with limits: a device moving into a room they can't
///   see, or out of one, changes what they see without touching what they
///   had (a diff would leave it behind, or never bring its tiles);
/// - for anyone else in the home, when their role or limits changed after
///   `since`: nothing in the home changed then either.
fn needs_full_resend(
    home: &crate::homes::HomeCtx,
    conn: &mut diesel::SqliteConnection,
    since: chrono::NaiveDateTime,
) -> diesel::QueryResult<bool> {
    // The home's own account; an owner by handover is a member row whose
    // change (the handover) needs a full resend like any other.
    if home.user.id == home.home_id {
        return Ok(false);
    }
    if !home.unrestricted() {
        return Ok(true);
    }
    Ok(crate::homes::db::membership(conn, &home.user.id)?.is_some_and(|m| m.updated_at > since))
}

/// Everything the member can see, as changes, plus a tombstone for each room,
/// device and component they can't and for everything deleted since `since`:
/// both clients keep what they have and apply tombstones, so this needs no
/// fresh snapshot.
fn resend_visible(
    home: &crate::homes::HomeCtx,
    conn: &mut diesel::SqliteConnection,
    since: chrono::NaiveDateTime,
    now: chrono::NaiveDateTime,
) -> diesel::QueryResult<db::Changes> {
    let mut snap = db::snapshot(conn, &home.home_id)?;
    let everything: Vec<(&str, String)> = snap
        .templates
        .iter()
        .map(|t| ("templates", t.id.clone()))
        .chain(snap.components.iter().map(|c| ("components", c.id.clone())))
        .chain(snap.devices.iter().map(|d| ("devices", d.id.clone())))
        .collect();
    hide_restricted(home, conn, &mut snap.templates, &mut snap.components, &mut snap.devices, &mut snap.device_states)?;
    let visible: std::collections::HashSet<&str> = snap
        .templates
        .iter()
        .map(|t| t.id.as_str())
        .chain(snap.components.iter().map(|c| c.id.as_str()))
        .chain(snap.devices.iter().map(|d| d.id.as_str()))
        .collect();
    let mut tombstones: Vec<db::Tombstone> = everything
        .into_iter()
        .filter(|(_, id)| !visible.contains(id.as_str()))
        .map(|(kind, entity_id)| db::Tombstone { kind: kind.to_string(), entity_id, deleted_at: now })
        .collect();
    tombstones.extend(db::tombstones_since(conn, &home.home_id, since)?);
    Ok(db::Changes {
        templates: snap.templates,
        components: snap.components,
        devices: snap.devices,
        commands: snap.commands,
        device_states: snap.device_states,
        tombstones,
    })
}

#[derive(Deserialize)]
pub struct ChangesQuery {
    pub since: String,
}

pub async fn changes_api(
    pool: web::Data<DbPool>,
    req: HttpRequest,
    query: web::Query<ChangesQuery>,
) -> HttpResponse {
    let conn = &mut db_conn!(pool);
    let home = match require_home(&req, conn) {
        Ok(h) => h,
        Err(r) => return r,
    };
    let since = match chrono::DateTime::parse_from_rfc3339(&query.since) {
        Ok(dt) => dt.naive_utc(),
        Err(_) => {
            return HttpResponse::BadRequest()
                .json(serde_json::json!({"error": "since must be an RFC3339 timestamp"}))
        }
    };
    let read_started = Utc::now().naive_utc();
    let changes = match needs_full_resend(&home, conn, since) {
        Ok(true) => resend_visible(&home, conn, since, read_started),
        Ok(false) => db::changes_since(conn, &home.home_id, since),
        Err(e) => Err(e),
    };
    match changes.and_then(|mut c| {
        hide_restricted(&home, conn, &mut c.templates, &mut c.components, &mut c.devices, &mut c.device_states)?;
        Ok(c)
    }) {
        Ok(changes) => HttpResponse::Ok().json(serde_json::json!({
            "server_time": db::cursor_for(read_started).and_utc().to_rfc3339(),
            "templates": changes.templates,
            "components": changes.components,
            "devices": changes.devices,
            "commands": changes.commands,
            "device_states": changes.device_states,
            "tombstones": changes.tombstones,
        })),
        Err(e) => {
            log::error!("sync changes: {e}");
            HttpResponse::InternalServerError().finish()
        }
    }
}

// ── POST /sync/push ───────────────────────────────────────────────────────────

#[derive(Deserialize)]
pub struct PushRequest {
    #[serde(default)]
    pub templates: Vec<PushTemplate>,
    #[serde(default)]
    pub components: Vec<PushComponent>,
    #[serde(default)]
    pub devices: Vec<PushDevice>,
    #[serde(default)]
    pub commands: Vec<PushCommand>,
    #[serde(default)]
    pub deletes: Vec<PushDelete>,
}

pub async fn push_api(
    pool: web::Data<DbPool>,
    mqtt: web::Data<AsyncClient>,
    req: HttpRequest,
    body: web::Json<PushRequest>,
) -> HttpResponse {
    let conn = &mut db_conn!(pool);
    let home = match require_home(&req, conn) {
        Ok(h) => h,
        Err(r) => return r,
    };
    // Same rights as the matching REST endpoints: rooms, components and
    // devices are for the owner and admins; commands for anyone but guests.
    let body = body.into_inner();
    let layout = !body.templates.is_empty()
        || !body.components.is_empty()
        || !body.devices.is_empty()
        || body.deletes.iter().any(|d| !is_command(&d.kind));
    if layout {
        if let Err(r) = home.require_manage() {
            return r;
        }
    }
    if !body.commands.is_empty() || body.deletes.iter().any(|d| is_command(&d.kind)) {
        if let Err(r) = home.require_author() {
            return r;
        }
        // Same per-device limits as the commands endpoints.
        let changes = body.commands.iter().map(|c| (c.id.as_str(), Some(c.actions.as_str())));
        let deletes = body.deletes.iter().filter(|d| is_command(&d.kind)).map(|d| (d.id.as_str(), None));
        for (id, actions) in changes.chain(deletes) {
            match crate::commands::db::controls_all(conn, &home, Some(id), actions) {
                Ok(true) => {}
                Ok(false) => {
                    return crate::homes::forbidden("A command switches a device you can't control.");
                }
                Err(e) => {
                    log::error!("sync push: {e}");
                    return HttpResponse::InternalServerError().finish();
                }
            }
        }
    }
    // A device deleted on a client is taken out of the home the same way as
    // DELETE /devices/{id}: told to wipe itself and go back into setup mode,
    // its unit released. Without this it kept its settings and a login that
    // no longer exists, and couldn't be set up again.
    for d in body.deletes.iter().filter(|d| matches!(d.kind.as_str(), "device" | "devices")) {
        let found = crate::templates::db::get_managed_device(conn, &d.id, &home.home_id);
        let removed = match found {
            Ok(Some(_)) => crate::templates::web::remove_device(conn, mqtt.get_ref(), &home.home_id, &d.id).await,
            Ok(None) => Ok(()),
            Err(e) => Err(e),
        };
        if let Err(e) = removed {
            log::error!("sync push: removing device {}: {e}", d.id);
            return HttpResponse::InternalServerError().finish();
        }
    }
    let now = Utc::now().naive_utc();
    let payload = PushPayload {
        templates: body.templates,
        components: body.components,
        devices: body.devices,
        commands: body.commands,
        deletes: body.deletes,
    };
    match db::push(conn, &home.home_id, payload, now) {
        Ok(()) => {
            publish_sync_available(mqtt.get_ref(), &home.home_id).await;
            HttpResponse::Ok().json(serde_json::json!({
                "server_time": Utc::now().to_rfc3339(),
            }))
        }
        Err(e) => {
            log::error!("sync push: {e}");
            HttpResponse::InternalServerError().finish()
        }
    }
}
