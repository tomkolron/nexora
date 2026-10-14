//! The polling loop that drives the state machine.
//!
//! One task per paired subject, supervised by a loop that starts and stops them
//! as the master toggle changes. A disabled automation has no task at all — no
//! probes, no state machine, no publishing — rather than a task that runs and
//! discards its results.

use rumqttc::{AsyncClient, QoS};
use std::collections::HashMap;
use std::net::Ipv4Addr;
use tokio::task::JoinHandle;

use super::config::PresenceConfig;
use super::probe::{CycleOutcome, Prober};
use super::state::Presence;
use super::{actions, db};
use crate::db::DbPool;
use nexora_types::presence::{PresenceState, presence_state_topic};

/// How often the supervisor reconciles running tasks against the database.
/// Short enough that toggling the automation feels immediate.
const SUPERVISE_INTERVAL: std::time::Duration = std::time::Duration::from_secs(15);

type SubjectKey = (String, String);

pub fn start(pool: DbPool, prober: Prober, mqtt: AsyncClient, cfg: PresenceConfig) {
    tokio::spawn(supervise(pool, prober, mqtt, cfg));
}

async fn supervise(pool: DbPool, prober: Prober, mqtt: AsyncClient, cfg: PresenceConfig) {
    let mut running: HashMap<SubjectKey, JoinHandle<()>> = HashMap::new();

    loop {
        running.retain(|_, h| !h.is_finished());

        let active: Vec<SubjectKey> = match pool.get() {
            Ok(mut conn) => db::active_subjects(&mut conn).unwrap_or_else(|e| {
                log::error!("[presence] could not list active subjects: {e}");
                Vec::new()
            }),
            Err(e) => {
                log::error!("[presence] no database connection: {e}");
                Vec::new()
            }
        };

        // Stop anything that was switched off or unpaired. Aborting is safe:
        // the loop only ever holds a connection between awaits, never across.
        let active_set: std::collections::HashSet<&SubjectKey> = active.iter().collect();
        running.retain(|key, handle| {
            if active_set.contains(key) {
                true
            } else {
                log::info!("[presence] stopping loop for {}/{}", key.0, key.1);
                handle.abort();
                false
            }
        });

        for key in active {
            if running.contains_key(&key) {
                continue;
            }
            log::info!("[presence] starting loop for {}/{}", key.0, key.1);
            let handle = tokio::spawn(run_subject(
                pool.clone(),
                prober.clone(),
                mqtt.clone(),
                cfg.clone(),
                key.0.clone(),
                key.1.clone(),
            ));
            running.insert(key, handle);
        }

        tokio::time::sleep(SUPERVISE_INTERVAL).await;
    }
}

/// Everything one cycle needs, read in a single short-lived borrow of the pool.
struct CycleInput {
    mac: nexora_types::presence::MacAddr,
    ip: Ipv4Addr,
    stored_state: PresenceState,
    /// When the stored state was last written. While away this is the moment of
    /// departure: the row is only touched again by a hit, and the first hit is
    /// what ends the absence. Read here, before this cycle's probe, so it is
    /// still the departure time when the arrival is acted on.
    state_since: chrono::NaiveDateTime,
    nodes: Vec<String>,
    threshold: u32,
    automation: nexora_types::presence::PresenceAutomation,
    location: Option<(f64, f64)>,
}

/// Loads a cycle's inputs. `None` means this subject should stop running —
/// unpaired, disabled, or its stored data is unreadable.
fn load(pool: &DbPool, cfg: &PresenceConfig, user_id: &str, subject: &str) -> Option<CycleInput> {
    let mut conn = pool
        .get()
        .map_err(|e| log::error!("[presence] no database connection: {e}"))
        .ok()?;

    let row = db::get_subject(&mut conn, user_id, subject).ok().flatten()?;
    let auto = db::get_automation(&mut conn, user_id, subject)
        .ok()
        .flatten()?;
    if !auto.enabled {
        return None;
    }

    let mac = row
        .mac()
        .map_err(|e| log::error!("[presence] unreadable stored address: {e}"))
        .ok()?;
    let ip = row
        .ip()
        .map_err(|e| log::error!("[presence] unreadable stored address: {e}"))
        .ok()?;

    let automation = auto.to_wire();
    Some(CycleInput {
        mac,
        ip,
        stored_state: row.state(),
        state_since: row.updated_at,
        nodes: db::probe_nodes(&mut conn, user_id).unwrap_or_default(),
        threshold: cfg.miss_threshold(automation.away_delay_secs),
        automation,
        location: auto.location(),
    })
}

async fn run_subject(
    pool: DbPool,
    prober: Prober,
    mqtt: AsyncClient,
    cfg: PresenceConfig,
    user_id: String,
    subject: String,
) {
    // Resume from what was persisted rather than assuming home. Coming back up
    // after a restart and immediately "returning" would turn the lights on in an
    // empty house.
    let Some(initial) = load(&pool, &cfg, &user_id, &subject) else {
        return;
    };
    let mut presence = Presence::restore(initial.stored_state);

    publish_discovery(&mqtt, &user_id, &subject).await;
    // Re-assert the retained state so subscribers that connected during the
    // outage see the truth. Publishing is not an action: no device is touched.
    publish_state(&mqtt, &user_id, &subject, presence.external()).await;

    log::info!(
        "[presence] {user_id}/{subject} resumed as {} (threshold {} misses)",
        presence.external(),
        initial.threshold
    );

    loop {
        tokio::time::sleep(presence.poll_interval(&cfg)).await;

        let Some(input) = load(&pool, &cfg, &user_id, &subject) else {
            log::info!("[presence] {user_id}/{subject} no longer active — stopping");
            return;
        };

        if input.nodes.is_empty() {
            // Nothing to probe from. Staying put is the safe reading: absence of
            // evidence here is absence of *probes*, not absence of the resident.
            log::warn!("[presence] {user_id}/{subject} has no devices to probe from");
            continue;
        }

        let outcome = prober
            .arp_cycle(
                &user_id,
                &input.nodes,
                input.ip,
                input.mac,
                cfg.arp_timeout_ms,
                cfg.max_nodes,
            )
            .await;

        if let CycleOutcome::Hit { node, entry } = &outcome {
            log::debug!(
                "[presence] {user_id}/{subject} seen at {} via {node}",
                entry.ip
            );
            if let Ok(mut conn) = pool.get() {
                let _ = db::record_hit(
                    &mut conn,
                    &user_id,
                    &subject,
                    entry.ip,
                    chrono::Utc::now().naive_utc(),
                );
            }
        }

        let (next, change) = presence.on_cycle(outcome.is_hit(), input.threshold);

        // Before letting the countdown run out, check whether the address simply
        // moved. Done here — after the state advances but before acting on it —
        // so a relocation cancels the countdown instead of merely pausing it.
        if next.should_check_relocation(&cfg) {
            if let Some(new_ip) =
                relocation_check(&prober, &cfg, &user_id, &input.nodes, input.mac).await
            {
                log::info!(
                    "[presence] {user_id}/{subject} moved to {new_ip} — countdown cancelled"
                );
                if let Ok(mut conn) = pool.get() {
                    let _ = db::record_hit(
                        &mut conn,
                        &user_id,
                        &subject,
                        new_ip,
                        chrono::Utc::now().naive_utc(),
                    );
                }
                presence = Presence::Home;
                continue;
            }
        }

        presence = next;

        let Some(new_state) = change else {
            continue;
        };

        log::info!("[presence] {user_id}/{subject} → {new_state}");
        if let Ok(mut conn) = pool.get() {
            if let Err(e) = db::set_state(&mut conn, &user_id, &subject, new_state) {
                log::error!("[presence] could not persist state: {e}");
            }
        }

        // Published regardless of what the automation does with it. Presence is
        // useful for heating, notifications and anything added later, and
        // exposing it properly costs nothing here.
        publish_state(&mqtt, &user_id, &subject, new_state).await;

        let gates = actions::GateInputs {
            location: input.location,
            // Only meaningful on a return, and only when the row genuinely
            // recorded a departure — `state_since` on a row that was already
            // home dates something else entirely.
            // A negative delta means the clock moved, not that the resident
            // returned instantly, so it reads as undated rather than as zero.
            absence: if new_state == PresenceState::Home
                && input.stored_state == PresenceState::Away
            {
                (chrono::Utc::now().naive_utc() - input.state_since)
                    .to_std()
                    .ok()
            } else {
                None
            },
            min_absence: cfg.min_absence,
            now: chrono::Utc::now(),
        };

        actions::on_transition(&pool, &mqtt, &user_id, &input.automation, &gates, new_state).await;
    }
}

/// One sweep looking for the subject at a different address.
async fn relocation_check(
    prober: &Prober,
    cfg: &PresenceConfig,
    user_id: &str,
    nodes: &[String],
    mac: nexora_types::presence::MacAddr,
) -> Option<Ipv4Addr> {
    log::info!("[presence] sweeping for a reassigned address for {user_id}");
    let entries = prober
        .sweep(
            user_id,
            nodes,
            cfg.sweep_first,
            cfg.sweep_last,
            cfg.sweep_window,
            cfg.max_nodes,
        )
        .await;
    entries.iter().find(|e| e.mac == mac).map(|e| e.ip)
}

// ── Publishing ────────────────────────────────────────────────────────────────

async fn publish_state(mqtt: &AsyncClient, user_id: &str, subject: &str, state: PresenceState) {
    let topic = presence_state_topic(user_id, subject);
    // Retained: a subscriber connecting later needs the current answer, not to
    // wait for the next transition — which may be hours away.
    if let Err(e) = mqtt
        .publish(&topic, QoS::AtLeastOnce, true, state.as_str().as_bytes())
        .await
    {
        log::warn!("[presence] could not publish state: {e}");
    }
}

/// Retained discovery metadata describing the state topic.
///
/// Shaped as a Home Assistant binary_sensor config so it can be consumed
/// directly, but published inside the per-user tree because the broker ACL
/// authorizes strictly on that prefix.
async fn publish_discovery(mqtt: &AsyncClient, user_id: &str, subject: &str) {
    let topic = format!("home/{user_id}/presence/{subject}/config");
    let payload = serde_json::json!({
        "name": "Presence",
        "unique_id": format!("nexora_presence_{user_id}_{subject}"),
        "state_topic": presence_state_topic(user_id, subject),
        "device_class": "presence",
        "payload_on": PresenceState::Home.as_str(),
        "payload_off": PresenceState::Away.as_str(),
    });
    if let Err(e) = mqtt
        .publish(&topic, QoS::AtLeastOnce, true, payload.to_string().into_bytes())
        .await
    {
        log::warn!("[presence] could not publish discovery metadata: {e}");
    }
}
