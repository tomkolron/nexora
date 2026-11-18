//! Carrying out an automation's actions: the server-side twin of the app's
//! `applyActions` (shared/ui/src/lib/commands.ts). ESP32 components get the
//! same MQTT command the dashboard publishes; integration devices go through
//! the sidecar exactly like `send_device_command_api`.

use diesel::prelude::*;
use diesel::sqlite::SqliteConnection;
use rumqttc::{AsyncClient, QoS};

use super::models::{Action, Power, Target};
use crate::db::DbPool;
use crate::schema::{commands, device_states, integration_devices, integrations, template_components, templates};
use crate::templates::models::TemplateComponent;

/// Component types an automation can switch. AC is left out on purpose: its
/// command is a whole IR frame (mode, setpoint, fan…) that the server does not
/// track, so "on" would mean guessing the rest of the unit's settings.
pub const SWITCHABLE_COMPONENTS: [&str; 3] = ["toggle", "dimmer", "tv"];
/// Integration device types with an on/off command.
pub const SWITCHABLE_INTEGRATION_TYPES: [&str; 2] = ["light", "switch"];

/// The MQTT topic suffix + payload that switch a component, as DeviceWidget
/// would send them. None for types without an on/off meaning.
pub fn component_command(component_type: &str, topic_suffix: &str, cmd_suffix: Option<&str>, state: Power) -> Option<(String, String)> {
    let cmd = cmd_suffix.unwrap_or("cmd").to_string();
    match component_type {
        "toggle" => Some((cmd, state.as_payload().to_string())),
        "dimmer" => Some((cmd, if state == Power::On { "100" } else { "0" }.to_string())),
        "tv" => Some((format!("{topic_suffix}/power_cmd"), state.as_payload().to_string())),
        _ => None,
    }
}

/// The managed device a component's commands go to — the device its config
/// pins it to, else the room's oldest device (the default firmware target).
pub(crate) fn resolve_device(conn: &mut SqliteConnection, user_id: &str, c: &TemplateComponent) -> QueryResult<Option<String>> {
    let devices = crate::templates::db::list_devices_for_template(conn, &c.template_id, user_id)?;
    let pinned = serde_json::from_str::<serde_json::Value>(&c.config)
        .ok()
        .and_then(|v| v.get("deviceId").and_then(|d| d.as_str()).map(str::to_string));
    if let Some(p) = pinned {
        if devices.iter().any(|d| d.id == p) {
            return Ok(Some(p));
        }
    }
    Ok(devices.first().map(|d| d.id.clone()))
}

pub(crate) fn home_component(conn: &mut SqliteConnection, user_id: &str, component_id: &str) -> QueryResult<Option<TemplateComponent>> {
    template_components::table
        .inner_join(templates::table)
        .filter(template_components::id.eq(component_id))
        .filter(templates::user_id.eq(user_id))
        .select(TemplateComponent::as_select())
        .first::<TemplateComponent>(conn)
        .optional()
}

/// The MQTT topic + payload that switch one of the home's room components.
/// Ok(None) when the component is gone, isn't the home's, can't be switched,
/// or its room has no device to send to.
pub fn plan_component(conn: &mut SqliteConnection, user_id: &str, component_id: &str, state: Power) -> QueryResult<Option<(String, String)>> {
    let Some(c) = home_component(conn, user_id, component_id)? else {
        return Ok(None);
    };
    let Some((suffix, payload)) = component_command(&c.component_type, &c.topic_suffix, c.cmd_suffix.as_deref(), state) else {
        return Ok(None);
    };
    let Some(device_id) = resolve_device(conn, user_id, &c)? else {
        return Ok(None);
    };
    Ok(Some((format!("home/{user_id}/devices/{device_id}/{suffix}"), payload)))
}

/// An AC's whole state with `power` changed, as one `ac_cmd` (one IR frame):
/// the rest is what the unit last reported, like the app's `readAcState`.
/// Only commands switch ACs; a plain automation action doesn't offer them.
fn plan_ac(conn: &mut SqliteConnection, user_id: &str, c: &TemplateComponent, state: Power) -> QueryResult<Option<(String, String)>> {
    let Some(device_id) = resolve_device(conn, user_id, c)? else {
        return Ok(None);
    };
    let base = format!("{device_id}/{}", c.topic_suffix);
    let mut field = |name: &str| -> QueryResult<Option<String>> {
        device_states::table
            .filter(device_states::user_id.eq(user_id))
            .filter(device_states::device_id.eq(format!("{base}/{name}")))
            .select(device_states::state)
            .first::<String>(conn)
            .optional()
    };
    let payload = ac_payload(state, field("temp")?, field("mode")?, field("fan")?, field("swing")?);
    Ok(Some((format!("home/{user_id}/devices/{device_id}/{}/ac_cmd", c.topic_suffix), payload)))
}

/// `acCommandPayload(readAcState(...))` in shared/ui/src/lib/ac.ts.
fn ac_payload(state: Power, temp: Option<String>, mode: Option<String>, fan: Option<String>, swing: Option<String>) -> String {
    let temp = temp.and_then(|t| t.parse::<i64>().ok()).filter(|t| *t != 0).unwrap_or(22);
    format!(
        r#"{{"power":{},"temp":{temp},"mode":{},"fan":{},"swing":{}}}"#,
        serde_json::json!(state.as_payload()),
        serde_json::json!(mode.unwrap_or_else(|| "Cool".into())),
        serde_json::json!(fan.unwrap_or_else(|| "Auto".into())),
        serde_json::json!(swing.unwrap_or_else(|| "Off".into())),
    )
}

/// What a command does: each device it sets, as on or off.
pub(crate) fn command_actions(conn: &mut SqliteConnection, user_id: &str, command_id: &str) -> QueryResult<Option<Vec<(String, Power)>>> {
    let Some(json) = commands::table
        .filter(commands::id.eq(command_id))
        .filter(commands::user_id.eq(user_id))
        .select(commands::actions)
        .first::<String>(conn)
        .optional()?
    else {
        return Ok(None);
    };
    let map: std::collections::HashMap<String, String> = serde_json::from_str(&json).unwrap_or_default();
    let mut out: Vec<(String, Power)> = map
        .into_iter()
        .filter_map(|(id, s)| match s.as_str() {
            "on" => Some((id, Power::On)),
            "off" => Some((id, Power::Off)),
            _ => None,
        })
        .collect();
    out.sort_by(|a, b| a.0.cmp(&b.0));
    Ok(Some(out))
}

/// The components a command sets (None if it isn't the home's).
pub fn command_component_ids(conn: &mut SqliteConnection, user_id: &str, command_id: &str) -> QueryResult<Option<Vec<String>>> {
    Ok(command_actions(conn, user_id, command_id)?.map(|a| a.into_iter().map(|(id, _)| id).collect()))
}

/// The MQTT messages a command sends, as the app's `applyCommand` would.
/// Devices since removed from the home are skipped.
pub fn plan_command(conn: &mut SqliteConnection, user_id: &str, command_id: &str) -> QueryResult<Option<Vec<(String, String)>>> {
    let Some(actions) = command_actions(conn, user_id, command_id)? else {
        return Ok(None);
    };
    let mut out = vec![];
    for (component_id, state) in actions {
        let Some(c) = home_component(conn, user_id, &component_id)? else {
            continue;
        };
        let planned = if c.component_type == "ac" {
            plan_ac(conn, user_id, &c, state)?
        } else {
            plan_component(conn, user_id, &component_id, state)?
        };
        out.extend(planned);
    }
    Ok(Some(out))
}

enum Planned {
    Mqtt { topic: String, payload: String },
    Integration { integration_id: String, kind: String, config: serde_json::Value, external_id: String, command: &'static str },
}

/// Resolve one action against the database: the messages it sends. Empty
/// when the target is gone (deleted component, removed integration or
/// command) or can't be switched.
fn plan(conn: &mut SqliteConnection, user_id: &str, a: &Action) -> QueryResult<Vec<Planned>> {
    let mqtt = |(topic, payload)| Planned::Mqtt { topic, payload };
    match &a.target {
        Target::Component { id } => Ok(plan_component(conn, user_id, id, a.state)?.map(mqtt).into_iter().collect()),
        Target::Command { id } => Ok(plan_command(conn, user_id, id)?.unwrap_or_default().into_iter().map(mqtt).collect()),
        Target::IntegrationDevice { id } => {
            let Some((integration_id, external_id, device_type)) = integration_devices::table
                .inner_join(integrations::table)
                .filter(integration_devices::id.eq(id))
                .filter(integrations::user_id.eq(user_id))
                .select((
                    integration_devices::integration_id,
                    integration_devices::external_id,
                    integration_devices::device_type,
                ))
                .first::<(String, String, String)>(conn)
                .optional()?
            else {
                return Ok(vec![]);
            };
            if !SWITCHABLE_INTEGRATION_TYPES.contains(&device_type.as_str()) {
                return Ok(vec![]);
            }
            let Some(integration) = crate::integrations::db::get_integration(conn, &integration_id, user_id)? else {
                return Ok(vec![]);
            };
            Ok(vec![Planned::Integration {
                integration_id,
                kind: integration.kind,
                config: serde_json::from_str(&integration.config).unwrap_or_default(),
                external_id,
                command: a.state.as_payload(),
            }])
        }
    }
}

/// Whether an action's target exists, belongs to the user and can be
/// switched. A command only has to exist: what it does can change later.
pub fn target_ok(conn: &mut SqliteConnection, user_id: &str, a: &Action) -> QueryResult<bool> {
    if let Target::Command { id } = &a.target {
        return Ok(command_actions(conn, user_id, id)?.is_some());
    }
    Ok(!plan(conn, user_id, a)?.is_empty())
}

/// Run every action. Each one is independent: a dead integration doesn't stop
/// the ESP32 lights. Returns how many were sent.
pub async fn run_actions(pool: &DbPool, mqtt: &AsyncClient, user_id: &str, actions: &[Action]) -> usize {
    // Resolve everything first, then release the connection before any await.
    let planned: Vec<Planned> = match pool.get() {
        Ok(mut conn) => actions
            .iter()
            .flat_map(|a| match plan(&mut conn, user_id, a) {
                Ok(p) => p,
                Err(e) => {
                    log::error!("[automations] resolving {:?}: {e}", a.target);
                    vec![]
                }
            })
            .collect(),
        Err(e) => {
            log::error!("[automations] no db connection: {e}");
            return 0;
        }
    };

    let mut sent = 0;
    for p in planned {
        match p {
            Planned::Mqtt { topic, payload } => match mqtt.publish(&topic, QoS::AtLeastOnce, false, payload).await {
                Ok(()) => sent += 1,
                Err(e) => log::error!("[automations] publish {topic}: {e}"),
            },
            Planned::Integration { integration_id, kind, config, external_id, command } => {
                match crate::integrations::sidecar::send_command(&kind, &config, &external_id, command, serde_json::json!({})).await {
                    Ok(()) => {
                        sent += 1;
                        if let Ok(mut conn) = pool.get() {
                            crate::integrations::db::set_device_state(&mut conn, &integration_id, &external_id, command).ok();
                        }
                    }
                    Err(e) => log::warn!("[automations] {kind} {external_id} {command}: {e}"),
                }
            }
        }
    }
    sent
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn component_commands_mirror_the_widgets() {
        assert_eq!(
            component_command("toggle", "led", Some("led_cmd"), Power::On),
            Some(("led_cmd".into(), "ON".into()))
        );
        assert_eq!(component_command("toggle", "led", None, Power::Off), Some(("cmd".into(), "OFF".into())));
        assert_eq!(component_command("dimmer", "lamp", Some("lamp_cmd"), Power::On), Some(("lamp_cmd".into(), "100".into())));
        assert_eq!(component_command("dimmer", "lamp", Some("lamp_cmd"), Power::Off), Some(("lamp_cmd".into(), "0".into())));
        assert_eq!(component_command("tv", "tv", None, Power::On), Some(("tv/power_cmd".into(), "ON".into())));
        assert_eq!(component_command("ac", "ac", None, Power::On), None);
        assert_eq!(component_command("sensor", "t", None, Power::On), None);
    }

    #[test]
    fn an_ac_keeps_its_last_reported_settings() {
        let s = |v: &str| Some(v.to_string());
        assert_eq!(
            ac_payload(Power::On, s("19"), s("Heat"), s("High"), s("Both")),
            r#"{"power":"ON","temp":19,"mode":"Heat","fan":"High","swing":"Both"}"#
        );
        assert_eq!(
            ac_payload(Power::Off, None, None, None, None),
            r#"{"power":"OFF","temp":22,"mode":"Cool","fan":"Auto","swing":"Off"}"#,
            "the app's defaults when nothing was reported"
        );
    }
}
