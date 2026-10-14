//! HTTP surface for pairing and configuring presence detection.

use actix_web::{HttpRequest, HttpResponse, web};
use serde::Deserialize;
use serde_json::json;
use std::net::Ipv4Addr;

use super::db::{self, AutomationInput};
use super::probe::Resolution;
use super::{PresenceConfig, Prober, oui};
use crate::db::DbPool;
use crate::users::require_auth;
use nexora_types::presence::{DEFAULT_SUBJECT, PresenceAutomation, PresenceState};

/// Shown whenever pairing cannot see the phone. One message for every cause —
/// wrong network, VPN, mobile data — because the app cannot tell them apart and
/// a guess that names the wrong cause sends the user down the wrong path.
const NOT_FOUND_MSG: &str = "We couldn't find your phone on the home network — make sure you're \
                             connected to home WiFi and not using a VPN or mobile data, then try \
                             again.";

/// Shown when no node answered at all.
///
/// Deliberately not the message above. Silence is evidence about the nodes, not
/// about the phone, and telling someone to check their WiFi when every device
/// in the house is offline or on firmware that predates presence detection
/// costs them the evening.
const NO_NODES_MSG: &str = "None of your Nexora devices answered. They need to be online and \
                            running firmware that supports presence detection — check they're \
                            powered on and up to date, then try again.";

/// Bounds on the away delay, in seconds.
///
/// The floor matters: a delay short enough to resolve to a single miss would
/// turn one power-save blip into a departure, which is the exact failure the
/// debounce exists to prevent.
const MIN_AWAY_DELAY_SECS: u32 = 60;
const MAX_AWAY_DELAY_SECS: u32 = 3600;

// ── Read ──────────────────────────────────────────────────────────────────────

pub async fn get_presence_api(pool: web::Data<DbPool>, req: HttpRequest) -> HttpResponse {
    let conn = &mut pool.get().expect("db");
    let user = match require_auth(&req, conn) {
        Ok(u) => u,
        Err(r) => return r,
    };

    let subject = match db::get_subject(conn, &user.id, DEFAULT_SUBJECT) {
        Ok(s) => s,
        Err(e) => {
            log::error!("[presence] {e}");
            return HttpResponse::InternalServerError().finish();
        }
    };
    let automation = match db::get_automation(conn, &user.id, DEFAULT_SUBJECT) {
        Ok(a) => a,
        Err(e) => {
            log::error!("[presence] {e}");
            return HttpResponse::InternalServerError().finish();
        }
    };

    // A subject row whose stored address will not parse is reported as unpaired
    // rather than as a broken pairing: the app's response to "not paired" is to
    // offer setup, which is exactly the recovery needed.
    let subject_json = subject.as_ref().and_then(|s| match s.to_wire() {
        Ok(w) => Some(w),
        Err(e) => {
            log::error!("[presence] stored pairing is unreadable: {e}");
            None
        }
    });

    HttpResponse::Ok().json(json!({
        "subject": subject_json,
        "automation": automation
            .as_ref()
            .map(|a| a.to_wire())
            .unwrap_or_else(PresenceAutomation::default),
        "location": automation.as_ref().and_then(|a| a.location()).map(|(lat, lon)| {
            json!({ "latitude": lat, "longitude": lon })
        }),
    }))
}

// ── Pairing ───────────────────────────────────────────────────────────────────

#[derive(Deserialize)]
pub struct PairBody {
    /// The app's own address on the home network. An Android app cannot read
    /// its own MAC — `getMacAddress()` has returned a constant since Android 6 —
    /// so it reports the one thing it can see, and the nodes resolve it.
    pub ip: String,
}

/// True for RFC1918 space.
///
/// A public or link-local address means the phone is not on the home LAN — on
/// mobile data, behind a VPN, or on a guest network — and no amount of probing
/// will find it. Rejecting here gives a fast, clear failure instead of a
/// mysterious empty ARP result several seconds later.
fn is_private(ip: Ipv4Addr) -> bool {
    ip.is_private()
}

pub async fn pair_api(
    pool: web::Data<DbPool>,
    prober: web::Data<Prober>,
    cfg: web::Data<PresenceConfig>,
    req: HttpRequest,
    body: web::Json<PairBody>,
) -> HttpResponse {
    let conn = &mut pool.get().expect("db");
    let user = match require_auth(&req, conn) {
        Ok(u) => u,
        Err(r) => return r,
    };

    let ip: Ipv4Addr = match body.ip.trim().parse() {
        Ok(ip) if is_private(ip) => ip,
        _ => return HttpResponse::BadRequest().json(json!({ "error": NOT_FOUND_MSG })),
    };

    let nodes = match db::probe_nodes(conn, &user.id) {
        Ok(n) => n,
        Err(e) => {
            log::error!("[presence] {e}");
            return HttpResponse::InternalServerError().finish();
        }
    };
    if nodes.is_empty() {
        return HttpResponse::UnprocessableEntity().json(json!({
            "error": "No Nexora devices are set up yet — add one before pairing your phone."
        }));
    }

    // The ARP reply for the app's own address *is* the phone, by construction.
    // No device list, no vendor guessing, no disambiguation.
    // Nothing is persisted on failure. A half-written pairing would make the
    // settings screen claim a phone is paired when nothing can find it.
    let entry = match prober
        .resolve(&user.id, &nodes, ip, cfg.arp_timeout_ms, cfg.max_nodes)
        .await
    {
        Resolution::Found(entry) => entry,
        Resolution::NotFound => {
            log::info!(
                "[presence] pairing failed for {} — nodes answered, {ip} was not among them",
                user.id
            );
            return HttpResponse::UnprocessableEntity().json(json!({ "error": NOT_FOUND_MSG }));
        }
        Resolution::Silent => {
            log::warn!(
                "[presence] pairing failed for {} — none of {} node(s) answered",
                user.id,
                nodes.len()
            );
            return HttpResponse::UnprocessableEntity().json(json!({ "error": NO_NODES_MSG }));
        }
    };

    if let Err(e) = db::upsert_subject(conn, &user.id, DEFAULT_SUBJECT, entry.mac, ip) {
        log::error!("[presence] {e}");
        return HttpResponse::InternalServerError().finish();
    }

    // Make sure a row exists so the settings screen has something to edit, but
    // leave it disabled and controlling nothing.
    if let Ok(None) = db::get_automation(conn, &user.id, DEFAULT_SUBJECT) {
        let d = PresenceAutomation::default();
        let _ = db::upsert_automation(
            conn,
            &user.id,
            DEFAULT_SUBJECT,
            &AutomationInput {
                enabled: false,
                turn_off_on_away: d.turn_off_on_away,
                turn_on_on_home: d.turn_on_on_home,
                away_delay_secs: d.away_delay_secs,
                require_dark: d.require_dark,
                require_room_empty: d.require_room_empty,
                latitude: None,
                longitude: None,
            },
        );
    }

    log::info!("[presence] paired {} at {ip} ({})", user.id, entry.mac);
    HttpResponse::Ok().json(json!({
        "mac": entry.mac.to_string(),
        "ip": ip.to_string(),
        "state": PresenceState::Home.as_str(),
    }))
}

/// Silent re-resolution, called whenever the app opens on home WiFi.
///
/// This is what keeps the pairing alive across Android MAC rotation, a factory
/// reset, or a new phone — the user never encounters a feature that quietly
/// stopped working.
pub async fn refresh_api(
    pool: web::Data<DbPool>,
    prober: web::Data<Prober>,
    cfg: web::Data<PresenceConfig>,
    req: HttpRequest,
    body: web::Json<PairBody>,
) -> HttpResponse {
    let conn = &mut pool.get().expect("db");
    let user = match require_auth(&req, conn) {
        Ok(u) => u,
        Err(r) => return r,
    };

    let Ok(ip) = body.ip.trim().parse::<Ipv4Addr>() else {
        return HttpResponse::NoContent().finish();
    };
    if !is_private(ip) {
        return HttpResponse::NoContent().finish();
    }

    let existing = match db::get_subject(conn, &user.id, DEFAULT_SUBJECT) {
        Ok(Some(s)) => s,
        // Nothing paired yet — refresh must not pair implicitly, because the
        // user has not confirmed they are on the home network.
        Ok(None) => return HttpResponse::NoContent().finish(),
        Err(e) => {
            log::error!("[presence] {e}");
            return HttpResponse::InternalServerError().finish();
        }
    };

    // The guard from §5. If the backend believes the resident is away, then
    // whatever is reporting an address on the LAN is not their phone, and
    // overwriting the stored MAC with it would permanently break detection.
    if existing.state() != PresenceState::Home {
        log::info!("[presence] refresh ignored for {} — state is away", user.id);
        return HttpResponse::NoContent().finish();
    }

    let nodes = db::probe_nodes(conn, &user.id).unwrap_or_default();
    if nodes.is_empty() {
        return HttpResponse::NoContent().finish();
    }

    // Refresh is silent by design — it runs in the background and has no screen
    // to report to, so every outcome other than a resolved address is a no-op.
    let Resolution::Found(entry) = prober
        .resolve(&user.id, &nodes, ip, cfg.arp_timeout_ms, cfg.max_nodes)
        .await
    else {
        return HttpResponse::NoContent().finish();
    };

    let changed = existing.mac().map(|m| m != entry.mac).unwrap_or(true);
    if let Err(e) = db::upsert_subject(conn, &user.id, DEFAULT_SUBJECT, entry.mac, ip) {
        log::error!("[presence] {e}");
        return HttpResponse::InternalServerError().finish();
    }
    if changed {
        log::info!("[presence] refreshed pairing for {} → {}", user.id, entry.mac);
    }
    HttpResponse::NoContent().finish()
}

pub async fn unpair_api(pool: web::Data<DbPool>, req: HttpRequest) -> HttpResponse {
    let conn = &mut pool.get().expect("db");
    let user = match require_auth(&req, conn) {
        Ok(u) => u,
        Err(r) => return r,
    };
    match db::delete_subject(conn, &user.id, DEFAULT_SUBJECT) {
        Ok(_) => HttpResponse::NoContent().finish(),
        Err(e) => {
            log::error!("[presence] {e}");
            HttpResponse::InternalServerError().finish()
        }
    }
}

// ── Automation ────────────────────────────────────────────────────────────────

#[derive(Deserialize)]
pub struct AutomationBody {
    pub enabled: bool,
    #[serde(default)]
    pub turn_off_on_away: Vec<String>,
    #[serde(default)]
    pub turn_on_on_home: Vec<String>,
    pub away_delay_secs: u32,
    pub require_dark: bool,
    pub require_room_empty: bool,
    #[serde(default)]
    pub latitude: Option<f64>,
    #[serde(default)]
    pub longitude: Option<f64>,
}

pub async fn save_automation_api(
    pool: web::Data<DbPool>,
    req: HttpRequest,
    body: web::Json<AutomationBody>,
) -> HttpResponse {
    let conn = &mut pool.get().expect("db");
    let user = match require_auth(&req, conn) {
        Ok(u) => u,
        Err(r) => return r,
    };
    let body = body.into_inner();

    // An enabled automation that controls nothing looks broken and generates a
    // support question, so it is refused rather than saved.
    if body.enabled && body.turn_off_on_away.is_empty() && body.turn_on_on_home.is_empty() {
        return HttpResponse::BadRequest().json(json!({
            "error": "Choose at least one device to control before turning this on."
        }));
    }

    // Refusing this combination is what keeps the "no location" case out of the
    // gate logic entirely: without coordinates the gate could only either block
    // forever (the automation silently never fires) or pass always (lights come
    // on at noon), and both are worse than not accepting the setting.
    if body.enabled && body.require_dark && (body.latitude.is_none() || body.longitude.is_none()) {
        return HttpResponse::BadRequest().json(json!({
            "error": "Set your location to use the \"only after dark\" condition."
        }));
    }

    if let Some(lat) = body.latitude {
        if !(-90.0..=90.0).contains(&lat) {
            return HttpResponse::BadRequest().json(json!({ "error": "Invalid latitude." }));
        }
    }
    if let Some(lon) = body.longitude {
        if !(-180.0..=180.0).contains(&lon) {
            return HttpResponse::BadRequest().json(json!({ "error": "Invalid longitude." }));
        }
    }

    let delay = body
        .away_delay_secs
        .clamp(MIN_AWAY_DELAY_SECS, MAX_AWAY_DELAY_SECS);

    let input = AutomationInput {
        enabled: body.enabled,
        turn_off_on_away: body.turn_off_on_away,
        turn_on_on_home: body.turn_on_on_home,
        away_delay_secs: delay,
        require_dark: body.require_dark,
        require_room_empty: body.require_room_empty,
        latitude: body.latitude,
        longitude: body.longitude,
    };

    match db::upsert_automation(conn, &user.id, DEFAULT_SUBJECT, &input) {
        Ok(_) => match db::get_automation(conn, &user.id, DEFAULT_SUBJECT) {
            Ok(Some(a)) => HttpResponse::Ok().json(a.to_wire()),
            _ => HttpResponse::NoContent().finish(),
        },
        Err(e) => {
            log::error!("[presence] {e}");
            HttpResponse::InternalServerError().finish()
        }
    }
}

// ── Fallback picker ───────────────────────────────────────────────────────────

/// Enumerates the subnet for the manual picker used when the primary flow
/// cannot resolve the app's own address.
pub async fn sweep_api(
    pool: web::Data<DbPool>,
    prober: web::Data<Prober>,
    cfg: web::Data<PresenceConfig>,
    req: HttpRequest,
) -> HttpResponse {
    let conn = &mut pool.get().expect("db");
    let user = match require_auth(&req, conn) {
        Ok(u) => u,
        Err(r) => return r,
    };

    let nodes = db::probe_nodes(conn, &user.id).unwrap_or_default();
    if nodes.is_empty() {
        return HttpResponse::Ok().json(json!({ "entries": [] }));
    }

    // Already ordered with likely phones first: randomized MACs set the
    // locally-administered bit and resolve to no vendor, while the ESPs, router
    // and laptops all carry real burned-in OUIs.
    let entries = prober
        .sweep(
            &user.id,
            &nodes,
            cfg.sweep_first,
            cfg.sweep_last,
            cfg.sweep_window,
            cfg.max_nodes,
        )
        .await;

    let out: Vec<_> = entries
        .iter()
        .map(|e| {
            json!({
                "ip": e.ip.to_string(),
                "mac": e.mac.to_string(),
                "randomized": e.mac.is_locally_administered(),
                "vendor": oui::vendor(e.mac),
            })
        })
        .collect();

    HttpResponse::Ok().json(json!({ "entries": out }))
}

#[derive(Deserialize)]
pub struct PickBody {
    pub mac: String,
    pub ip: String,
}

/// Pairs against an entry the user picked out of the sweep results.
pub async fn pick_api(
    pool: web::Data<DbPool>,
    req: HttpRequest,
    body: web::Json<PickBody>,
) -> HttpResponse {
    let conn = &mut pool.get().expect("db");
    let user = match require_auth(&req, conn) {
        Ok(u) => u,
        Err(r) => return r,
    };

    let Ok(mac) = body.mac.trim().parse::<nexora_types::presence::MacAddr>() else {
        return HttpResponse::BadRequest().json(json!({ "error": "Invalid hardware address." }));
    };
    let ip: Ipv4Addr = match body.ip.trim().parse() {
        Ok(ip) if is_private(ip) => ip,
        _ => return HttpResponse::BadRequest().json(json!({ "error": NOT_FOUND_MSG })),
    };

    match db::upsert_subject(conn, &user.id, DEFAULT_SUBJECT, mac, ip) {
        Ok(_) => HttpResponse::Ok().json(json!({
            "mac": mac.to_string(),
            "ip": ip.to_string(),
            "state": PresenceState::Home.as_str(),
        })),
        Err(e) => {
            log::error!("[presence] {e}");
            HttpResponse::InternalServerError().finish()
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_rfc1918_addresses_are_accepted_for_pairing() {
        assert!(is_private("192.168.1.42".parse().unwrap()));
        assert!(is_private("10.0.0.5".parse().unwrap()));
        assert!(is_private("172.16.4.1".parse().unwrap()));
        // Carrier-grade NAT on mobile data.
        assert!(!is_private("100.64.0.1".parse().unwrap()));
        // Public address — VPN or mobile data.
        assert!(!is_private("8.8.8.8".parse().unwrap()));
        // Link-local: associated but no DHCP lease.
        assert!(!is_private("169.254.1.1".parse().unwrap()));
    }

    #[test]
    fn away_delay_cannot_be_shortened_into_a_single_miss() {
        assert_eq!(0u32.clamp(MIN_AWAY_DELAY_SECS, MAX_AWAY_DELAY_SECS), 60);
        assert_eq!(600u32.clamp(MIN_AWAY_DELAY_SECS, MAX_AWAY_DELAY_SECS), 600);
        assert_eq!(99999u32.clamp(MIN_AWAY_DELAY_SECS, MAX_AWAY_DELAY_SECS), 3600);
    }
}
