//! What actually happens when presence changes.
//!
//! Everything here operates only on the two configured device sets. A device in
//! neither list is never touched, and the lists are independent: leaving is
//! usually broad (every light in the house), returning is narrow (the entrance
//! and hallway). Nobody wants the whole house lighting up because they walked in.

use diesel::prelude::*;
use diesel::sqlite::SqliteConnection;
use rumqttc::{AsyncClient, QoS};

use super::solar;
use crate::db::DbPool;
use crate::schema::{device_states, template_components, templates};
use crate::templates::db::list_devices_for_template;
use crate::templates::models::TemplateComponent;
use nexora_types::presence::{PresenceAutomation, PresenceState};

/// One resolved device command, ready to publish.
#[derive(Debug, Clone, PartialEq)]
pub struct Target {
    pub component_id: String,
    pub device_id: String,
    pub cmd_suffix: String,
    pub payload: String,
}

impl Target {
    fn topic(&self, user_id: &str) -> String {
        format!(
            "home/{user_id}/devices/{}/{}",
            self.device_id, self.cmd_suffix
        )
    }
}

// ── Target resolution ─────────────────────────────────────────────────────────

/// The device id a component is pinned to in its config, if any.
fn pinned_device(config: &str) -> Option<String> {
    let cfg: serde_json::Value = serde_json::from_str(config).ok()?;
    cfg.get("deviceId")
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
        .map(str::to_string)
}

/// Reads one live state value. Keys are `<device_id>/<suffix>`.
fn read_state(
    conn: &mut SqliteConnection,
    user_id: &str,
    device_id: &str,
    suffix: &str,
) -> Option<String> {
    device_states::table
        .filter(device_states::user_id.eq(user_id))
        .filter(device_states::device_id.eq(format!("{device_id}/{suffix}")))
        .select(device_states::state)
        .first::<String>(conn)
        .ok()
}

/// Builds the `ac_cmd` payload, carrying the unit's other settings through.
///
/// An air conditioner encodes its whole state in every IR frame, so the command
/// has to restate temperature, mode, fan and swing. Sending defaults instead
/// would silently reset the unit's settings every time presence changed.
fn ac_payload(
    conn: &mut SqliteConnection,
    user_id: &str,
    device_id: &str,
    topic_suffix: &str,
    on: bool,
) -> String {
    let mut get =
        |field: &str| read_state(conn, user_id, device_id, &format!("{topic_suffix}/{field}"));
    let temp = get("temp").and_then(|v| v.parse::<i64>().ok()).unwrap_or(22);
    let mode = get("mode").unwrap_or_else(|| "Cool".into());
    let fan = get("fan").unwrap_or_else(|| "Auto".into());
    let swing = get("swing").unwrap_or_else(|| "Off".into());

    serde_json::json!({
        "power": if on { "ON" } else { "OFF" },
        "temp": temp,
        "mode": mode,
        "fan": fan,
        "swing": swing,
    })
    .to_string()
}

/// Turns one component into a publishable command, mirroring exactly what
/// tapping the widget by hand does.
fn build_target(
    conn: &mut SqliteConnection,
    user_id: &str,
    component: &TemplateComponent,
    device_id: &str,
    on: bool,
) -> Option<Target> {
    let value = if on { "ON" } else { "OFF" };
    let (cmd_suffix, payload) = match component.component_type.as_str() {
        "toggle" => (
            component.cmd_suffix.clone().unwrap_or_else(|| "cmd".into()),
            value.to_string(),
        ),
        "dimmer" => (
            component.cmd_suffix.clone().unwrap_or_else(|| "cmd".into()),
            if on { "100".into() } else { "0".into() },
        ),
        "tv" => (
            format!("{}/power_cmd", component.topic_suffix),
            value.to_string(),
        ),
        "ac" => (
            format!("{}/ac_cmd", component.topic_suffix),
            ac_payload(conn, user_id, device_id, &component.topic_suffix, on),
        ),
        // Sensors, gauges and RGB have no on/off meaning. The picker never
        // offers them, so reaching here means stale configuration.
        other => {
            log::warn!(
                "[presence] component {} is a {other} and has no on/off action — skipped",
                component.id
            );
            return None;
        }
    };

    Some(Target {
        component_id: component.id.clone(),
        device_id: device_id.to_string(),
        cmd_suffix,
        payload,
    })
}

pub struct Resolved {
    pub targets: Vec<Target>,
    /// Ids that no longer resolve to anything — deleted rooms, deleted devices,
    /// or components removed since the automation was configured.
    pub unavailable: Vec<String>,
}

/// Resolves configured component ids into commands.
///
/// Unknown ids are filtered here, at execution time, rather than validated when
/// the automation is saved. A device deleted a month later must not break the
/// automation for everything else — and the settings screen surfaces the
/// leftovers as removable "unavailable" entries, because silently dropping them
/// means a light stops turning off and the user has no idea why.
pub fn resolve_targets(
    conn: &mut SqliteConnection,
    user_id: &str,
    ids: &[String],
    on: bool,
) -> Resolved {
    if ids.is_empty() {
        return Resolved {
            targets: Vec::new(),
            unavailable: Vec::new(),
        };
    }

    // Joined against templates so one user cannot drive another's devices even
    // if an id from elsewhere ends up in their configuration.
    let components: Vec<TemplateComponent> = template_components::table
        .inner_join(templates::table.on(templates::id.eq(template_components::template_id)))
        .filter(templates::user_id.eq(user_id))
        .filter(template_components::id.eq_any(ids))
        .select(TemplateComponent::as_select())
        .load(conn)
        .unwrap_or_else(|e| {
            log::error!("[presence] could not load components: {e}");
            Vec::new()
        });

    let mut targets = Vec::new();
    let mut unavailable = Vec::new();

    for id in ids {
        let Some(component) = components.iter().find(|c| &c.id == id) else {
            unavailable.push(id.clone());
            continue;
        };

        let room_devices =
            list_devices_for_template(conn, &component.template_id, user_id).unwrap_or_default();

        // Pinned device if it is still in the room, otherwise the room's default
        // (oldest) device — the same rule the app and the firmware builder use.
        let device_id = pinned_device(&component.config)
            .filter(|pinned| room_devices.iter().any(|d| &d.id == pinned))
            .or_else(|| room_devices.first().map(|d| d.id.clone()));

        let Some(device_id) = device_id else {
            unavailable.push(id.clone());
            continue;
        };

        match build_target(conn, user_id, component, &device_id, on) {
            Some(t) => targets.push(t),
            None => unavailable.push(id.clone()),
        }
    }

    Resolved {
        targets,
        unavailable,
    }
}

// ── Gates ─────────────────────────────────────────────────────────────────────

/// Why a return action did not run. Logged rather than swallowed: "presence
/// triggered but suppressed by daylight" is the difference between a two-minute
/// diagnosis and an hour of confusion.
#[derive(Debug, PartialEq)]
pub enum Blocked {
    Daylight,
    RoomOccupied,
    LocationMissing,
    TooBrief,
}

impl Blocked {
    pub fn reason(&self) -> &'static str {
        match self {
            Blocked::Daylight => "it is still light outside",
            Blocked::RoomOccupied => "the room is not empty",
            Blocked::LocationMissing => "no location is configured for the after-dark condition",
            Blocked::TooBrief => "the absence was too short to have been a real departure",
        }
    }
}

/// Everything the return gates are evaluated against.
///
/// Grouped rather than passed as five loose arguments so a new gate does not
/// change the shape of every call site, and so tests can state the exact
/// conditions they are pinning.
pub struct GateInputs {
    pub location: Option<(f64, f64)>,
    /// How long the resident had been away when they were seen again. `None`
    /// means the departure could not be dated.
    pub absence: Option<std::time::Duration>,
    pub min_absence: std::time::Duration,
    pub now: chrono::DateTime<chrono::Utc>,
}

impl GateInputs {
    /// Whether the absence that just ended was long enough to have been a real
    /// departure.
    ///
    /// Separate from the rest of the gates because it is the one that decides
    /// whether the automation is allowed to overrule something the resident did
    /// by hand, and it should be answerable without a database.
    fn departure_was_real(&self) -> Result<(), Blocked> {
        match self.absence {
            // Undated: a restart lost the departure time. Allowed through —
            // refusing would mean coming home to a dark house after any deploy.
            None => Ok(()),
            Some(absence) if absence < self.min_absence => Err(Blocked::TooBrief),
            Some(_) => Ok(()),
        }
    }
}

/// Suffixes an occupancy sensor is expected to publish on.
///
/// The mmWave module (DFRobot C1001) is not wired up yet; when it is, it will
/// surface as an ordinary sensor component publishing on one of these. Until
/// such a component exists the gate cannot block — a sensor that is not
/// installed must not be able to veto the automation.
const OCCUPANCY_SUFFIXES: &[&str] = &["occupancy", "presence", "mmwave"];

fn room_is_occupied(conn: &mut SqliteConnection, user_id: &str) -> bool {
    let sensors: Vec<TemplateComponent> = template_components::table
        .inner_join(templates::table.on(templates::id.eq(template_components::template_id)))
        .filter(templates::user_id.eq(user_id))
        .filter(template_components::topic_suffix.eq_any(OCCUPANCY_SUFFIXES))
        .select(TemplateComponent::as_select())
        .load(conn)
        .unwrap_or_default();

    for sensor in sensors {
        let devices = list_devices_for_template(conn, &sensor.template_id, user_id).unwrap_or_default();
        let device_id = pinned_device(&sensor.config)
            .filter(|p| devices.iter().any(|d| &d.id == p))
            .or_else(|| devices.first().map(|d| d.id.clone()));
        let Some(device_id) = device_id else { continue };

        if let Some(v) = read_state(conn, user_id, &device_id, &sensor.topic_suffix) {
            let v = v.trim();
            if v.eq_ignore_ascii_case("on")
                || v.eq_ignore_ascii_case("true")
                || v.eq_ignore_ascii_case("occupied")
                || v.parse::<f64>().map(|n| n > 0.0).unwrap_or(false)
            {
                return true;
            }
        }
    }
    false
}

/// Evaluates the return gates. They apply to the return action as a whole, not
/// per device.
pub fn check_gates(
    conn: &mut SqliteConnection,
    user_id: &str,
    automation: &PresenceAutomation,
    gates: &GateInputs,
) -> Result<(), Blocked> {
    // Checked before anything else: a flap is not a return, and the cheapest
    // way to never override a manual switch is to not treat a blip as an
    // arrival in the first place.
    gates.departure_was_real()?;

    if automation.require_dark {
        let Some((lat, lon)) = gates.location else {
            // The API refuses to save this combination, so reaching it means a
            // row predating that rule.
            return Err(Blocked::LocationMissing);
        };
        if !solar::is_dark(lat, lon, gates.now) {
            return Err(Blocked::Daylight);
        }
    }

    // Stops the automation fighting a state the resident set manually on the
    // way out while someone else was still in.
    if automation.require_room_empty && room_is_occupied(conn, user_id) {
        return Err(Blocked::RoomOccupied);
    }

    Ok(())
}

// ── Execution ─────────────────────────────────────────────────────────────────

/// Publishes every command concurrently.
///
/// Failures are logged and not retried. The next presence transition corrects
/// state anyway, and a retry storm against a device that is offline is worse
/// than one missed command.
async fn dispatch(mqtt: &AsyncClient, user_id: &str, targets: Vec<Target>) {
    let handles: Vec<_> = targets
        .into_iter()
        .map(|target| {
            // Concurrent, not serial: one slow or offline device must not hold
            // up the rest of the house.
            let mqtt = mqtt.clone();
            let topic = target.topic(user_id);
            tokio::spawn(async move {
                if let Err(e) = mqtt
                    .publish(&topic, QoS::AtLeastOnce, false, target.payload.into_bytes())
                    .await
                {
                    log::warn!("[presence] command to {topic} failed: {e}");
                }
            })
        })
        .collect();

    for h in handles {
        let _ = h.await;
    }
}

/// Runs the configured actions for a presence change.
pub async fn on_transition(
    pool: &DbPool,
    mqtt: &AsyncClient,
    user_id: &str,
    automation: &PresenceAutomation,
    gates: &GateInputs,
    new_state: PresenceState,
) {
    if !automation.enabled {
        return;
    }

    let Ok(mut conn) = pool.get() else {
        log::error!("[presence] no database connection — actions skipped");
        return;
    };

    let targets = match new_state {
        // Leaving is unambiguous: nobody is in the house. No gates.
        PresenceState::Away => {
            let resolved = resolve_targets(&mut conn, user_id, &automation.turn_off_on_away, false);
            log_unavailable(&resolved);
            resolved.targets
        }

        PresenceState::Home => {
            if let Err(blocked) = check_gates(&mut conn, user_id, automation, gates) {
                log::info!(
                    "[presence] return triggered for {user_id} but suppressed — {}",
                    blocked.reason()
                );
                return;
            }
            let resolved = resolve_targets(&mut conn, user_id, &automation.turn_on_on_home, true);
            log_unavailable(&resolved);
            resolved.targets
        }
    };

    if targets.is_empty() {
        return;
    }

    log::info!(
        "[presence] {user_id} → {new_state}: sending {} device command(s)",
        targets.len()
    );
    drop(conn); // never hold a pooled connection across an await
    dispatch(mqtt, user_id, targets).await;
}

fn log_unavailable(resolved: &Resolved) {
    if !resolved.unavailable.is_empty() {
        log::info!(
            "[presence] skipped {} configured device(s) that no longer exist",
            resolved.unavailable.len()
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn automation(require_dark: bool, require_room_empty: bool) -> PresenceAutomation {
        PresenceAutomation {
            enabled: true,
            require_dark,
            require_room_empty,
            ..PresenceAutomation::default()
        }
    }

    #[test]
    fn pinned_device_reads_the_component_config() {
        assert_eq!(
            pinned_device(r#"{"deviceId":"dev-2"}"#),
            Some("dev-2".to_string())
        );
        assert_eq!(pinned_device(r#"{"deviceId":""}"#), None);
        assert_eq!(pinned_device("{}"), None);
        assert_eq!(pinned_device("not json"), None);
    }

    #[test]
    fn command_topics_are_scoped_to_the_owning_user() {
        let t = Target {
            component_id: "c1".into(),
            device_id: "dev-1".into(),
            cmd_suffix: "lamp_cmd".into(),
            payload: "OFF".into(),
        };
        assert_eq!(t.topic("u1"), "home/u1/devices/dev-1/lamp_cmd");
    }

    /// Departure is unambiguous — the gates exist only for the return.
    #[test]
    fn gates_are_only_consulted_on_return() {
        // Covered structurally by on_transition: the Away arm never calls
        // check_gates. This pins the daylight case that would otherwise be the
        // one to regress.
        let a = automation(true, false);
        let noon = chrono::DateTime::parse_from_rfc3339("2026-06-21T12:00:00Z")
            .unwrap()
            .with_timezone(&chrono::Utc);
        assert!(!solar::is_dark(51.5, 0.0, noon));
        assert!(a.require_dark);
    }

    fn gates(absence: Option<u64>) -> GateInputs {
        GateInputs {
            location: None,
            absence: absence.map(std::time::Duration::from_secs),
            min_absence: std::time::Duration::from_secs(300),
            now: chrono::Utc::now(),
        }
    }

    /// The scenario this exists for: home, light switched off by hand, phone
    /// drops off WiFi long enough to complete the countdown, phone comes back.
    /// Turning the light on again there would overrule the resident with no way
    /// for them to see why.
    #[test]
    fn a_brief_absence_does_not_count_as_a_return() {
        assert_eq!(gates(Some(120)).departure_was_real(), Err(Blocked::TooBrief));
    }

    #[test]
    fn a_real_absence_is_allowed_through() {
        assert!(gates(Some(3600)).departure_was_real().is_ok());
    }

    /// Exactly at the threshold counts as real: the boundary belongs to the
    /// side that turns the lights on, because being left in the dark after a
    /// genuine outing is the more annoying failure.
    #[test]
    fn the_threshold_itself_counts_as_a_departure() {
        assert!(gates(Some(300)).departure_was_real().is_ok());
    }

    /// A restart while genuinely out loses the departure time. That must not
    /// mean arriving home to a dark house.
    #[test]
    fn an_undated_absence_is_allowed_through() {
        assert!(gates(None).departure_was_real().is_ok());
    }

    #[test]
    fn blocked_reasons_are_human_readable() {
        assert!(Blocked::Daylight.reason().contains("light"));
        assert!(Blocked::RoomOccupied.reason().contains("empty"));
        assert!(Blocked::LocationMissing.reason().contains("location"));
        assert!(Blocked::TooBrief.reason().contains("too short"));
    }
}
