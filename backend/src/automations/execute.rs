//! Carrying out an automation's actions: the server-side twin of the app's
//! `applyActions` (shared/ui/src/lib/commands.ts). ESP32 components get the
//! same MQTT command the dashboard publishes; integration devices go through
//! the sidecar exactly like `send_device_command_api`.

use diesel::prelude::*;
use diesel::sqlite::SqliteConnection;
use rumqttc::{AsyncClient, QoS};

use super::models::{Action, Power, Target};
use crate::db::DbPool;
use crate::schema::{integration_devices, integrations, template_components, templates};
use crate::templates::models::TemplateComponent;

/// Component types an automation can switch. AC is left out on purpose: its
/// command is a whole IR frame (mode, setpoint, fan…) that the server does not
/// track, so "on" would mean guessing the rest of the unit's settings.
pub const SWITCHABLE_COMPONENTS: [&str; 3] = ["toggle", "dimmer", "tv"];
/// Integration device types with an on/off command.
pub const SWITCHABLE_INTEGRATION_TYPES: [&str; 2] = ["light", "switch"];

/// The MQTT topic suffix + payload that switch a component, as DeviceWidget
/// would send them. None for types without an on/off meaning.
pub fn component_command(
    component_type: &str,
    topic_suffix: &str,
    cmd_suffix: Option<&str>,
    state: Power,
) -> Option<(String, String)> {
    let cmd = cmd_suffix.unwrap_or("cmd").to_string();
    match component_type {
        "toggle" => Some((cmd, state.as_payload().to_string())),
        "dimmer" => Some((
            cmd,
            if state == Power::On { "100" } else { "0" }.to_string(),
        )),
        "tv" => Some((
            format!("{topic_suffix}/power_cmd"),
            state.as_payload().to_string(),
        )),
        _ => None,
    }
}

/// The managed device a component's commands go to — the device its config
/// pins it to, else the room's oldest device (the default firmware target).
fn resolve_device(
    conn: &mut SqliteConnection,
    user_id: &str,
    c: &TemplateComponent,
) -> QueryResult<Option<String>> {
    let devices = crate::templates::db::list_devices_for_template(conn, &c.template_id, user_id)?;
    let pinned = serde_json::from_str::<serde_json::Value>(&c.config)
        .ok()
        .and_then(|v| {
            v.get("deviceId")
                .and_then(|d| d.as_str())
                .map(str::to_string)
        });
    if let Some(p) = pinned {
        if devices.iter().any(|d| d.id == p) {
            return Ok(Some(p));
        }
    }
    Ok(devices.first().map(|d| d.id.clone()))
}

enum Planned {
    Mqtt {
        topic: String,
        payload: String,
    },
    Integration {
        integration_id: String,
        kind: String,
        config: serde_json::Value,
        external_id: String,
        command: &'static str,
    },
}

/// Resolve one action against the database. Ok(None) when the target is gone
/// (deleted component, removed integration) or can't be switched.
fn plan(conn: &mut SqliteConnection, user_id: &str, a: &Action) -> QueryResult<Option<Planned>> {
    match &a.target {
        Target::Component { id } => {
            let Some(c) = template_components::table
                .inner_join(templates::table)
                .filter(template_components::id.eq(id))
                .filter(templates::user_id.eq(user_id))
                .select(TemplateComponent::as_select())
                .first::<TemplateComponent>(conn)
                .optional()?
            else {
                return Ok(None);
            };
            let Some((suffix, payload)) = component_command(
                &c.component_type,
                &c.topic_suffix,
                c.cmd_suffix.as_deref(),
                a.state,
            ) else {
                return Ok(None);
            };
            let Some(device_id) = resolve_device(conn, user_id, &c)? else {
                return Ok(None);
            };
            Ok(Some(Planned::Mqtt {
                topic: format!("home/{user_id}/devices/{device_id}/{suffix}"),
                payload,
            }))
        }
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
                return Ok(None);
            };
            if !SWITCHABLE_INTEGRATION_TYPES.contains(&device_type.as_str()) {
                return Ok(None);
            }
            let Some(integration) =
                crate::integrations::db::get_integration(conn, &integration_id, user_id)?
            else {
                return Ok(None);
            };
            Ok(Some(Planned::Integration {
                integration_id,
                kind: integration.kind,
                config: serde_json::from_str(&integration.config).unwrap_or_default(),
                external_id,
                command: a.state.as_payload(),
            }))
        }
    }
}

/// Whether an action's target exists, belongs to the user and can be switched.
pub fn target_ok(conn: &mut SqliteConnection, user_id: &str, a: &Action) -> QueryResult<bool> {
    Ok(plan(conn, user_id, a)?.is_some())
}

/// Run every action. Each one is independent: a dead integration doesn't stop
/// the ESP32 lights. Returns how many were sent.
pub async fn run_actions(
    pool: &DbPool,
    mqtt: &AsyncClient,
    user_id: &str,
    actions: &[Action],
) -> usize {
    // Resolve everything first, then release the connection before any await.
    let planned: Vec<Planned> = match pool.get() {
        Ok(mut conn) => actions
            .iter()
            .filter_map(|a| match plan(&mut conn, user_id, a) {
                Ok(p) => p,
                Err(e) => {
                    log::error!("[automations] resolving {:?}: {e}", a.target);
                    None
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
            Planned::Mqtt { topic, payload } => {
                match mqtt.publish(&topic, QoS::AtLeastOnce, false, payload).await {
                    Ok(()) => sent += 1,
                    Err(e) => log::error!("[automations] publish {topic}: {e}"),
                }
            }
            Planned::Integration {
                integration_id,
                kind,
                config,
                external_id,
                command,
            } => {
                match crate::integrations::sidecar::send_command(
                    &kind,
                    &config,
                    &external_id,
                    command,
                    serde_json::json!({}),
                )
                .await
                {
                    Ok(()) => {
                        sent += 1;
                        if let Ok(mut conn) = pool.get() {
                            crate::integrations::db::set_device_state(
                                &mut conn,
                                &integration_id,
                                &external_id,
                                command,
                            )
                            .ok();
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
        assert_eq!(
            component_command("toggle", "led", None, Power::Off),
            Some(("cmd".into(), "OFF".into()))
        );
        assert_eq!(
            component_command("dimmer", "lamp", Some("lamp_cmd"), Power::On),
            Some(("lamp_cmd".into(), "100".into()))
        );
        assert_eq!(
            component_command("dimmer", "lamp", Some("lamp_cmd"), Power::Off),
            Some(("lamp_cmd".into(), "0".into()))
        );
        assert_eq!(
            component_command("tv", "tv", None, Power::On),
            Some(("tv/power_cmd".into(), "ON".into()))
        );
        assert_eq!(component_command("ac", "ac", None, Power::On), None);
        assert_eq!(component_command("sensor", "t", None, Power::On), None);
    }
}
