//! Diagnosis rules: turn what the backend has observed about a device or an
//! integration into plain-language issues. Pure functions over plain facts so
//! every threshold is unit-tested without a database.

use chrono::{Duration, NaiveDateTime};
use serde::Serialize;

// ── Thresholds ────────────────────────────────────────────────────────────────

/// A device that hasn't been heard from for this long is considered offline
/// even without a last-will message (old firmware, a broker that missed it).
/// The monitor pings quiet devices every minute, so a live one answers well
/// within this.
pub const OFFLINE_AFTER: Duration = Duration::minutes(3);
/// Offline for this long → a warning. Shorter drops are routine (router
/// reboot, firmware update) and only show in the reconnect count.
pub const OFFLINE_WARN_AFTER: Duration = Duration::minutes(10);
/// Offline for this long → critical.
pub const OFFLINE_CRITICAL_AFTER: Duration = Duration::hours(2);
/// Window that connection and reboot counts are taken over.
pub const COUNT_WINDOW: Duration = Duration::hours(24);
/// MQTT (re)connections in the window that make a device "flapping". A healthy
/// device connects once per boot; a broker restart or an update adds one or two.
pub const FLAP_WARN_CONNECTS: i64 = 6;
pub const FLAP_CRITICAL_CONNECTS: i64 = 20;
/// Wi-Fi signal (dBm) at or below which the link is unreliable.
pub const RSSI_WEAK: i32 = -75;
/// At or below this, drops are near certain.
pub const RSSI_VERY_WEAK: i32 = -85;
/// Unexpected restarts (crash / watchdog) in the window.
pub const CRASH_WARN: usize = 2;
pub const CRASH_CRITICAL: usize = 5;
/// Brownouts in the window: the supply sagged below what the chip needs.
pub const BROWNOUT_CRITICAL: usize = 3;
/// Lowest free heap since boot below which the firmware risks running out.
pub const LOW_HEAP_BYTES: i32 = 16 * 1024;
/// Sensors publish every 15 s; this much silence from an online device means
/// the sensor itself stopped answering.
pub const SENSOR_STALE_AFTER: Duration = Duration::minutes(15);
/// A failing AC cloud link this old is reported (shorter blips self-heal).
pub const CLOUD_ERROR_AFTER: Duration = Duration::minutes(10);
/// "Connecting" / "session expired" are normal for a moment; this long isn't.
pub const CLOUD_TRANSIENT_AFTER: Duration = Duration::minutes(30);
/// An integration device whose state hasn't refreshed for this long while its
/// integration is connected has stopped answering.
pub const INTEGRATION_DEVICE_STALE_AFTER: Duration = Duration::minutes(30);
/// A device created this long ago that has never connected gets a nudge.
pub const NEVER_CONNECTED_AFTER: Duration = Duration::hours(1);

/// Reset reasons (as the firmware names them) that mean the device restarted
/// on its own because something went wrong.
const CRASH_REASONS: [&str; 4] = ["crash", "interrupt watchdog", "task watchdog", "watchdog"];
const BROWNOUT_REASON: &str = "brownout";

// ── Types ─────────────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Severity {
    Info,
    Warning,
    Critical,
}

impl Severity {
    pub fn as_str(self) -> &'static str {
        match self {
            Severity::Info => "info",
            Severity::Warning => "warning",
            Severity::Critical => "critical",
        }
    }
}

/// What the UI can offer as a one-tap fix. Each maps to an existing action.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Action {
    /// POST /devices/{id}/restart (firmware with the health heartbeat).
    Restart,
    /// Push the newest build (POST /devices/{id}/ota).
    UpdateFirmware,
    /// Poll the integration now (POST /integrations/{id}/sync).
    RetryIntegration,
    /// Re-enter credentials on the integrations page.
    ReconnectIntegration,
    /// Open the devices page (set up / re-provision).
    OpenDevices,
    /// Open the room the component lives in (its settings hold the credentials).
    OpenRoom,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum SubjectKind {
    Device,
    Integration,
    IntegrationDevice,
}

impl SubjectKind {
    pub fn as_str(self) -> &'static str {
        match self {
            SubjectKind::Device => "device",
            SubjectKind::Integration => "integration",
            SubjectKind::IntegrationDevice => "integration_device",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Finding {
    pub subject_kind: SubjectKind,
    pub subject_id: String,
    pub subject_name: String,
    /// Stable identifier of the rule ("offline", "flapping", …). One open issue
    /// per (subject, code).
    pub code: &'static str,
    pub severity: Severity,
    pub title: String,
    /// The observed facts ("Last seen 2 h ago.").
    pub detail: String,
    /// What to do about it, in plain language.
    pub suggestion: &'static str,
    pub action: Option<Action>,
    /// The id the action applies to (device, integration or room).
    pub action_target: Option<String>,
}

/// Coarse Wi-Fi quality buckets for display.
pub fn signal_label(rssi: i32) -> &'static str {
    match rssi {
        r if r >= -55 => "excellent",
        r if r >= -67 => "good",
        r if r > RSSI_WEAK => "fair",
        r if r > RSSI_VERY_WEAK => "weak",
        _ => "very weak",
    }
}

/// "3 min", "2 h", "4 days" — for detail lines.
pub fn human_duration(d: Duration) -> String {
    let mins = d.num_minutes().max(0);
    if mins < 1 {
        "less than a minute".into()
    } else if mins < 60 {
        format!("{mins} min")
    } else if mins < 48 * 60 {
        format!("{} h", mins / 60)
    } else {
        format!("{} days", mins / (24 * 60))
    }
}

// ── Single rules ──────────────────────────────────────────────────────────────

/// Severity of a device being offline since `since`, or None while the outage
/// is still short enough to be routine.
pub fn offline_severity(since: NaiveDateTime, now: NaiveDateTime) -> Option<Severity> {
    let down = now - since;
    if down >= OFFLINE_CRITICAL_AFTER {
        Some(Severity::Critical)
    } else if down >= OFFLINE_WARN_AFTER {
        Some(Severity::Warning)
    } else {
        None
    }
}

/// Severity for `connects` MQTT (re)connections within COUNT_WINDOW.
pub fn flapping_severity(connects: i64) -> Option<Severity> {
    if connects >= FLAP_CRITICAL_CONNECTS {
        Some(Severity::Critical)
    } else if connects >= FLAP_WARN_CONNECTS {
        Some(Severity::Warning)
    } else {
        None
    }
}

pub fn weak_signal_severity(rssi: i32) -> Option<Severity> {
    // 0 and positive values are what the radio reports when it has no reading.
    if rssi >= 0 {
        None
    } else if rssi <= RSSI_VERY_WEAK {
        Some(Severity::Critical)
    } else if rssi <= RSSI_WEAK {
        Some(Severity::Warning)
    } else {
        None
    }
}

pub fn crash_severity(crashes: usize) -> Option<Severity> {
    match crashes {
        0 => None,
        n if n >= CRASH_CRITICAL => Some(Severity::Critical),
        n if n >= CRASH_WARN => Some(Severity::Warning),
        _ => Some(Severity::Info),
    }
}

pub fn brownout_severity(brownouts: usize) -> Option<Severity> {
    match brownouts {
        0 => None,
        n if n >= BROWNOUT_CRITICAL => Some(Severity::Critical),
        _ => Some(Severity::Warning),
    }
}

pub fn is_crash_reason(reason: &str) -> bool {
    CRASH_REASONS.contains(&reason)
}

pub fn is_abnormal_reset(reason: &str) -> bool {
    is_crash_reason(reason) || reason == BROWNOUT_REASON
}

/// Whether an integration error reads like rejected credentials rather than an
/// outage. Plugins surface the vendor's message, so this matches on wording.
pub fn looks_like_auth_error(error: &str) -> bool {
    let e = error.to_ascii_lowercase();
    [
        "401",
        "403",
        "unauthor",
        "forbidden",
        "auth",
        "credential",
        "password",
        "token",
        "api key",
        "apikey",
        "login",
        "sign in",
        "expired",
        "permission",
    ]
    .iter()
    .any(|k| e.contains(k))
}

// ── Devices ───────────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Default)]
pub struct FirmwareFacts {
    pub current_version: Option<String>,
    pub ota_status: String,
    pub target_version: Option<String>,
    pub last_error: Option<String>,
    /// Version of the newest successful build for this device, if any.
    pub latest_build: Option<String>,
}

#[derive(Debug, Clone)]
pub struct SensorFacts {
    pub label: String,
    /// When the sensor last published (device_states.updated_at).
    pub last_report: Option<NaiveDateTime>,
}

#[derive(Debug, Clone)]
pub struct CloudFacts {
    pub label: String,
    pub room_id: Option<String>,
    /// "ok" or "<reason>: <detail>" as the firmware reports it.
    pub status: String,
    /// When that status was published (it is retained and only sent on change).
    pub since: NaiveDateTime,
}

#[derive(Debug, Clone)]
pub struct DeviceFacts {
    pub id: String,
    pub name: String,
    pub created_at: NaiveDateTime,
    /// "unknown" | "online" | "offline"
    pub status: String,
    pub status_changed_at: NaiveDateTime,
    pub last_seen_at: Option<NaiveDateTime>,
    pub rssi: Option<i32>,
    pub min_free_heap: Option<i32>,
    /// The firmware reports the periodic heartbeat (and so takes `restart`).
    pub has_heartbeat: bool,
    pub connects_24h: i64,
    /// Reset reasons of the reboots seen in the last 24 h.
    pub reboots_24h: Vec<String>,
    pub firmware: FirmwareFacts,
    pub sensors: Vec<SensorFacts>,
    pub cloud: Vec<CloudFacts>,
}

impl DeviceFacts {
    fn finding(
        &self,
        code: &'static str,
        severity: Severity,
        title: String,
        detail: String,
    ) -> Finding {
        Finding {
            subject_kind: SubjectKind::Device,
            subject_id: self.id.clone(),
            subject_name: self.name.clone(),
            code,
            severity,
            title,
            detail,
            suggestion: suggestion(code),
            action: None,
            action_target: None,
        }
    }

    fn restart_if_supported(&self, f: Finding) -> Finding {
        if self.has_heartbeat {
            with_action(f, Action::Restart, &self.id)
        } else {
            f
        }
    }
}

fn with_action(mut f: Finding, action: Action, target: &str) -> Finding {
    f.action = Some(action);
    f.action_target = Some(target.to_string());
    f
}

/// Plain-language advice per rule.
pub fn suggestion(code: &str) -> &'static str {
    match code {
        "offline" => {
            "Check that it has power and is within Wi-Fi range. If it stays offline, unplug it for 10 seconds and plug it back in."
        }
        "never_connected" => {
            "Finish setting it up: send it your Wi-Fi details from the Devices page and flash its firmware."
        }
        "flapping" => {
            "It keeps dropping off and reconnecting. Usually that's a weak Wi-Fi signal or an unstable power supply — move it closer to the router or try a different USB power adapter."
        }
        "weak_signal" => {
            "Move the device or the router closer together, avoid metal enclosures, or add a Wi-Fi extender nearby."
        }
        "crashes" => {
            "Something on the device keeps crashing it. Check the wiring of attached sensors, and update its firmware."
        }
        "brownouts" => {
            "The power supply can't keep up. Use a better USB power adapter (at least 1 A) and a shorter, thicker cable."
        }
        "low_memory" => {
            "The firmware is close to running out of memory. A restart clears it for now; if it keeps happening, remove unused components from the room."
        }
        "firmware_update" => {
            "A newer firmware build is ready for this device. Update to get the latest changes."
        }
        "ota_failed" => {
            "The last firmware update didn't complete. Make sure the device stays online and try again."
        }
        "ota_rolled_back" => {
            "The new firmware didn't start, so the device went back to its previous version. Review the room's components or sketch, rebuild, and try again."
        }
        "sensor_stale" => {
            "The device is online but this sensor stopped reporting. Check its wiring, then restart the device."
        }
        "ac_cloud_auth" => {
            "The AC cloud account rejected its sign-in. Re-enter the email and password in the AC's settings."
        }
        "ac_cloud" => {
            "The AC can't reach its cloud service. It usually recovers by itself; if it doesn't, check the AC is powered and on Wi-Fi in its vendor app."
        }
        "integration_auth" => {
            "The service rejected Nexora's sign-in. Reconnect the integration with fresh credentials."
        }
        "integration_unreachable" => {
            "Nexora can't reach this service right now. It retries automatically; if it keeps failing, check the hub or account is online."
        }
        "integration_device_stale" => {
            "This device stopped answering through its integration. Check it's powered and online in the vendor's app."
        }
        _ => "",
    }
}

pub fn diagnose_device(d: &DeviceFacts, now: NaiveDateTime) -> Vec<Finding> {
    let mut out = Vec::new();

    // Connectivity.
    match d.status.as_str() {
        "offline" => {
            if let Some(sev) = offline_severity(d.status_changed_at, now) {
                let since = d.last_seen_at.unwrap_or(d.status_changed_at);
                let f = d.finding(
                    "offline",
                    sev,
                    format!("{} is offline", d.name),
                    format!("Last seen {} ago.", human_duration(now - since)),
                );
                out.push(with_action(f, Action::OpenDevices, &d.id));
            }
        }
        "unknown" if d.last_seen_at.is_none() && now - d.created_at >= NEVER_CONNECTED_AFTER => {
            let f = d.finding(
                "never_connected",
                Severity::Info,
                format!("{} hasn't connected yet", d.name),
                "Nexora has never heard from this device.".into(),
            );
            out.push(with_action(f, Action::OpenDevices, &d.id));
        }
        _ => {}
    }
    let online = d.status == "online";

    if let Some(sev) = flapping_severity(d.connects_24h) {
        let f = d.finding(
            "flapping",
            sev,
            format!("{} has an unstable connection", d.name),
            format!("Reconnected {} times in the last 24 h.", d.connects_24h),
        );
        out.push(d.restart_if_supported(f));
    }

    if let Some(rssi) = d.rssi
        && let Some(sev) = weak_signal_severity(rssi)
    {
        out.push(d.finding(
            "weak_signal",
            sev,
            format!("{} has a {} Wi-Fi signal", d.name, signal_label(rssi)),
            format!("Signal strength is {rssi} dBm (above {RSSI_WEAK} dBm is reliable)."),
        ));
    }

    let crashes: Vec<&String> = d
        .reboots_24h
        .iter()
        .filter(|r| is_crash_reason(r))
        .collect();
    if let Some(sev) = crash_severity(crashes.len()) {
        let what = if crashes.len() == 1 {
            format!(
                "Restarted unexpectedly once in the last 24 h ({}).",
                crashes[0]
            )
        } else {
            format!(
                "Restarted unexpectedly {} times in the last 24 h (last: {}).",
                crashes.len(),
                crashes[crashes.len() - 1]
            )
        };
        let f = d.finding("crashes", sev, format!("{} keeps restarting", d.name), what);
        let f = if d.firmware.latest_build.is_some() {
            with_action(f, Action::UpdateFirmware, &d.id)
        } else {
            f
        };
        out.push(f);
    }
    let brownouts = d
        .reboots_24h
        .iter()
        .filter(|r| r.as_str() == BROWNOUT_REASON)
        .count();
    if let Some(sev) = brownout_severity(brownouts) {
        out.push(d.finding(
            "brownouts",
            sev,
            format!("{} is losing power", d.name),
            format!("The supply voltage dropped too low {brownouts} time(s) in the last 24 h."),
        ));
    }

    if let Some(heap) = d.min_free_heap
        && online
        && heap > 0
        && heap < LOW_HEAP_BYTES
    {
        let f = d.finding(
            "low_memory",
            Severity::Warning,
            format!("{} is low on memory", d.name),
            format!(
                "Free memory dropped to {} KB since its last restart.",
                heap / 1024
            ),
        );
        out.push(d.restart_if_supported(f));
    }

    out.extend(diagnose_firmware(d));

    // Sensors and cloud links only mean something while the device itself is
    // up (otherwise "offline" already says it all).
    let online_for = now - d.status_changed_at;
    if online {
        for s in &d.sensors {
            let silent = match s.last_report {
                Some(t) => now - t >= SENSOR_STALE_AFTER,
                None => online_for >= SENSOR_STALE_AFTER,
            };
            if silent {
                let detail = match s.last_report {
                    Some(t) => format!("No reading for {}.", human_duration(now - t)),
                    None => "It hasn't sent a reading since the device came online.".into(),
                };
                let f = d.finding(
                    "sensor_stale",
                    Severity::Warning,
                    format!("{} on {} isn't reporting", s.label, d.name),
                    detail,
                );
                out.push(d.restart_if_supported(f));
                // One issue per device: the open-issue key is (device, code).
                break;
            }
        }
        for c in &d.cloud {
            if let Some(f) = diagnose_cloud(d, c, now) {
                out.push(f);
                break;
            }
        }
    }
    out
}

fn diagnose_firmware(d: &DeviceFacts) -> Option<Finding> {
    let fw = &d.firmware;
    let current = fw.current_version.as_deref()?;
    match fw.ota_status.as_str() {
        "failed" => {
            // The target is unknown when the update wasn't sent from here
            // (or predates target tracking); say so rather than "v?".
            let update = match fw.target_version.as_deref() {
                Some(v) => format!("Update to v{v}"),
                None => "The update".to_string(),
            };
            let detail = match fw.last_error.as_deref() {
                Some(e) if !e.is_empty() => format!("{update} failed: {e}"),
                _ => format!("{update} failed."),
            };
            let f = d.finding(
                "ota_failed",
                Severity::Warning,
                format!("Firmware update failed on {}", d.name),
                detail,
            );
            Some(with_action(f, Action::UpdateFirmware, &d.id))
        }
        s if s == crate::ota::auto::ROLLED_BACK => {
            let detail = fw
                .last_error
                .clone()
                .unwrap_or_else(|| format!("The device went back to v{current}."));
            let f = d.finding(
                "ota_rolled_back",
                Severity::Warning,
                format!("Firmware update on {} was rolled back", d.name),
                detail,
            );
            Some(with_action(f, Action::OpenDevices, &d.id))
        }
        // An update is under way; nothing to say until it settles.
        "pending" | "downloading" | "applied" => None,
        _ => {
            let latest = fw.latest_build.as_deref()?;
            (latest != current).then(|| {
                let f = d.finding(
                    "firmware_update",
                    Severity::Info,
                    format!("Firmware update ready for {}", d.name),
                    format!("Running v{current}; v{latest} is built and ready."),
                );
                with_action(f, Action::UpdateFirmware, &d.id)
            })
        }
    }
}

/// (code, severity, how long the status must last before it is reported).
fn cloud_rule(status: &str) -> (&'static str, Severity, Duration) {
    match status.split(':').next().unwrap_or("").trim() {
        "bad_credentials" => ("ac_cloud_auth", Severity::Critical, Duration::zero()),
        "not_ready" | "session_expired" => ("ac_cloud", Severity::Warning, CLOUD_TRANSIENT_AFTER),
        _ => ("ac_cloud", Severity::Warning, CLOUD_ERROR_AFTER),
    }
}

fn diagnose_cloud(d: &DeviceFacts, c: &CloudFacts, now: NaiveDateTime) -> Option<Finding> {
    if c.status == "ok" {
        return None;
    }
    let age = now - c.since;
    let (code, severity, min_age) = cloud_rule(&c.status);
    if age < min_age {
        return None;
    }
    let title = if code == "ac_cloud_auth" {
        format!("{} can't sign in to the AC cloud", c.label)
    } else {
        format!("{} can't reach the AC cloud", c.label)
    };
    let mut f = d.finding(
        code,
        severity,
        title,
        format!("Reported \"{}\" for {}.", c.status, human_duration(age)),
    );
    if let Some(room) = &c.room_id {
        f = with_action(f, Action::OpenRoom, room);
    }
    Some(f)
}

// ── Integrations ──────────────────────────────────────────────────────────────

#[derive(Debug, Clone)]
pub struct IntegrationFacts {
    pub id: String,
    pub name: String,
    /// "pending" | "connected" | "error"
    pub status: String,
    pub error: Option<String>,
}

pub fn diagnose_integration(i: &IntegrationFacts) -> Option<Finding> {
    if i.status != "error" {
        return None;
    }
    let error = i.error.clone().unwrap_or_default();
    let auth = looks_like_auth_error(&error);
    let (code, severity, title, action) = if auth {
        (
            "integration_auth",
            Severity::Critical,
            format!("{} sign-in is failing", i.name),
            Action::ReconnectIntegration,
        )
    } else {
        (
            "integration_unreachable",
            Severity::Warning,
            format!("{} is unreachable", i.name),
            Action::RetryIntegration,
        )
    };
    let detail = if error.is_empty() {
        "The last poll failed.".to_string()
    } else {
        truncate(&error, 200)
    };
    Some(Finding {
        subject_kind: SubjectKind::Integration,
        subject_id: i.id.clone(),
        subject_name: i.name.clone(),
        code,
        severity,
        title,
        detail,
        suggestion: suggestion(code),
        action: Some(action),
        action_target: Some(i.id.clone()),
    })
}

#[derive(Debug, Clone)]
pub struct IntegrationDeviceFacts {
    pub id: String,
    pub name: String,
    pub integration_id: String,
    pub integration_status: String,
    pub updated_at: Option<NaiveDateTime>,
    /// Fallback for a device that never had a state: when it was first listed
    /// is unknown, so the integration's own creation time is used.
    pub integration_created_at: NaiveDateTime,
}

pub fn diagnose_integration_device(
    d: &IntegrationDeviceFacts,
    now: NaiveDateTime,
) -> Option<Finding> {
    // A failing integration is reported once, on the integration itself.
    if d.integration_status != "connected" {
        return None;
    }
    let since = d.updated_at.unwrap_or(d.integration_created_at);
    if now - since < INTEGRATION_DEVICE_STALE_AFTER {
        return None;
    }
    let code = "integration_device_stale";
    let detail = match d.updated_at {
        Some(t) => format!("Its state last refreshed {} ago.", human_duration(now - t)),
        None => "It has never reported a state.".into(),
    };
    Some(Finding {
        subject_kind: SubjectKind::IntegrationDevice,
        subject_id: d.id.clone(),
        subject_name: d.name.clone(),
        code,
        severity: Severity::Warning,
        title: format!("{} isn't responding", d.name),
        detail,
        suggestion: suggestion(code),
        action: Some(Action::RetryIntegration),
        action_target: Some(d.integration_id.clone()),
    })
}

// ── Deadlines ─────────────────────────────────────────────────────────────────
//
// Some findings appear (or escalate) only because time passes: an outage gets
// long enough, a sensor stays silent, a reconnect drops out of the 24 h window.
// The monitor re-evaluates a home only when something changed or when the
// earliest of these deadlines is reached, so each rule that compares a time
// against `now` must be mirrored here.

/// The earliest moment after `now` at which `diagnose_device` could return
/// something different for the same facts. `window_expiry` is when the oldest
/// connection or reboot counted in `d` leaves COUNT_WINDOW.
pub fn device_deadline(
    d: &DeviceFacts,
    window_expiry: Option<NaiveDateTime>,
    now: NaiveDateTime,
) -> Option<NaiveDateTime> {
    let mut times: Vec<NaiveDateTime> = Vec::new();
    match d.status.as_str() {
        "offline" => {
            times.push(d.status_changed_at + OFFLINE_WARN_AFTER);
            times.push(d.status_changed_at + OFFLINE_CRITICAL_AFTER);
        }
        "unknown" if d.last_seen_at.is_none() => times.push(d.created_at + NEVER_CONNECTED_AFTER),
        "online" => {
            for s in &d.sensors {
                times.push(s.last_report.unwrap_or(d.status_changed_at) + SENSOR_STALE_AFTER);
            }
            for c in d.cloud.iter().filter(|c| c.status != "ok") {
                times.push(c.since + cloud_rule(&c.status).2);
            }
        }
        _ => {}
    }
    // Counts only fall as events age out, so they matter only while they
    // currently raise something.
    let counted = flapping_severity(d.connects_24h).is_some()
        || d.reboots_24h.iter().any(|r| is_abnormal_reset(r));
    if counted {
        times.extend(window_expiry);
    }
    times.into_iter().filter(|t| *t > now).min()
}

/// Same for `diagnose_integration_device`. A stale device recovers when its
/// integration refreshes it, which nothing reports, so while it is stale it is
/// re-checked every `recheck`.
pub fn integration_device_deadline(
    d: &IntegrationDeviceFacts,
    now: NaiveDateTime,
    recheck: Duration,
) -> Option<NaiveDateTime> {
    if d.integration_status != "connected" {
        return None;
    }
    let stale_at = d.updated_at.unwrap_or(d.integration_created_at) + INTEGRATION_DEVICE_STALE_AFTER;
    Some(if stale_at > now { stale_at } else { now + recheck })
}

fn truncate(s: &str, max: usize) -> String {
    if s.chars().count() <= max {
        s.to_string()
    } else {
        format!("{}…", s.chars().take(max).collect::<String>())
    }
}

/// Most severe first, then by subject name so the list is stable.
pub fn sort_findings(findings: &mut [Finding]) {
    findings.sort_by(|a, b| {
        b.severity
            .cmp(&a.severity)
            .then_with(|| a.subject_name.cmp(&b.subject_name))
            .then_with(|| a.code.cmp(b.code))
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn t(mins: i64) -> NaiveDateTime {
        chrono::DateTime::from_timestamp(1_800_000_000, 0)
            .unwrap()
            .naive_utc()
            + Duration::minutes(mins)
    }

    fn device() -> DeviceFacts {
        DeviceFacts {
            id: "d1".into(),
            name: "Kitchen".into(),
            created_at: t(-10_000),
            status: "online".into(),
            status_changed_at: t(-600),
            last_seen_at: Some(t(0)),
            rssi: Some(-60),
            min_free_heap: Some(100_000),
            has_heartbeat: true,
            connects_24h: 1,
            reboots_24h: vec![],
            firmware: FirmwareFacts {
                current_version: Some("1.0.0".into()),
                ota_status: "idle".into(),
                latest_build: Some("1.0.0".into()),
                ..Default::default()
            },
            sensors: vec![],
            cloud: vec![],
        }
    }

    fn codes(f: &[Finding]) -> Vec<&'static str> {
        f.iter().map(|f| f.code).collect()
    }

    /// (code, severity) of each finding: what the monitor must keep current.
    fn verdict(d: &DeviceFacts, now: NaiveDateTime) -> Vec<(&'static str, Severity)> {
        diagnose_device(d, now).iter().map(|f| (f.code, f.severity)).collect()
    }

    #[test]
    fn nothing_changes_before_the_deadline_and_something_does_at_it() {
        let sensor = |at: Option<i64>| SensorFacts { label: "Temp".into(), last_report: at.map(t) };
        let cloud = |status: &str, since: i64| CloudFacts {
            label: "AC".into(),
            room_id: None,
            status: status.into(),
            since: t(since),
        };
        let cases: Vec<(&str, DeviceFacts)> = vec![
            ("healthy", device()),
            ("just went offline", DeviceFacts { status: "offline".into(), status_changed_at: t(-1), ..device() }),
            ("offline, warned", DeviceFacts { status: "offline".into(), status_changed_at: t(-30), ..device() }),
            ("offline, critical", DeviceFacts { status: "offline".into(), status_changed_at: t(-300), ..device() }),
            ("never connected", DeviceFacts { status: "unknown".into(), last_seen_at: None, created_at: t(-5), ..device() }),
            ("sensor reported", DeviceFacts { sensors: vec![sensor(Some(-3)), sensor(Some(-9))], ..device() }),
            ("sensor never reported", DeviceFacts { status_changed_at: t(-2), sensors: vec![sensor(None)], ..device() }),
            ("cloud error", DeviceFacts { cloud: vec![cloud("http: 500", -4)], ..device() }),
            ("cloud session", DeviceFacts { cloud: vec![cloud("session_expired", -4)], ..device() }),
            ("flapping", DeviceFacts { connects_24h: FLAP_WARN_CONNECTS, ..device() }),
            ("crashing", DeviceFacts { reboots_24h: vec!["crash".into()], ..device() }),
        ];
        for (name, d) in cases {
            // For the counted cases, pretend the oldest event leaves in 40 min.
            let expiry = Some(t(40));
            let now_verdict = verdict(&d, t(0));
            let deadline = device_deadline(&d, expiry, t(0));
            let end = deadline.unwrap_or(t(3 * 24 * 60));
            let mut m = t(0);
            while m < end {
                assert_eq!(verdict(&d, m), now_verdict, "{name}: changed at {m} before deadline {deadline:?}");
                m += Duration::seconds(30);
            }
            if let Some(at) = deadline {
                assert!(at > t(0), "{name}");
                // Counts are fixed in these facts, so expiry can't be checked here.
                if at != t(40) {
                    assert_ne!(verdict(&d, at), now_verdict, "{name}: deadline {at} changes nothing");
                }
            }
        }
    }

    #[test]
    fn a_healthy_device_has_no_issues() {
        assert!(diagnose_device(&device(), t(0)).is_empty());
    }

    #[test]
    fn offline_is_quiet_at_first_then_warns_then_turns_critical() {
        assert_eq!(offline_severity(t(0), t(9)), None);
        assert_eq!(offline_severity(t(0), t(10)), Some(Severity::Warning));
        assert_eq!(offline_severity(t(0), t(119)), Some(Severity::Warning));
        assert_eq!(offline_severity(t(0), t(120)), Some(Severity::Critical));

        let mut d = device();
        d.status = "offline".into();
        d.status_changed_at = t(-30);
        d.last_seen_at = Some(t(-32));
        let f = diagnose_device(&d, t(0));
        assert_eq!(codes(&f), vec!["offline"]);
        assert_eq!(f[0].severity, Severity::Warning);
        assert_eq!(f[0].detail, "Last seen 32 min ago.");
        assert_eq!(f[0].action, Some(Action::OpenDevices));
    }

    #[test]
    fn an_offline_device_does_not_also_report_its_sensors() {
        let mut d = device();
        d.status = "offline".into();
        d.status_changed_at = t(-300);
        d.sensors = vec![SensorFacts {
            label: "Temp".into(),
            last_report: Some(t(-300)),
        }];
        assert_eq!(codes(&diagnose_device(&d, t(0))), vec!["offline"]);
    }

    #[test]
    fn flapping_thresholds() {
        assert_eq!(flapping_severity(0), None);
        assert_eq!(flapping_severity(FLAP_WARN_CONNECTS - 1), None);
        assert_eq!(
            flapping_severity(FLAP_WARN_CONNECTS),
            Some(Severity::Warning)
        );
        assert_eq!(
            flapping_severity(FLAP_CRITICAL_CONNECTS - 1),
            Some(Severity::Warning)
        );
        assert_eq!(
            flapping_severity(FLAP_CRITICAL_CONNECTS),
            Some(Severity::Critical)
        );

        let mut d = device();
        d.connects_24h = 8;
        let f = diagnose_device(&d, t(0));
        assert_eq!(codes(&f), vec!["flapping"]);
        assert_eq!(f[0].detail, "Reconnected 8 times in the last 24 h.");
        assert_eq!(f[0].action, Some(Action::Restart));

        // Old firmware can't take a restart command, so none is offered.
        d.has_heartbeat = false;
        assert_eq!(diagnose_device(&d, t(0))[0].action, None);
    }

    #[test]
    fn rssi_thresholds_and_labels() {
        assert_eq!(weak_signal_severity(-60), None);
        assert_eq!(weak_signal_severity(RSSI_WEAK + 1), None);
        assert_eq!(weak_signal_severity(RSSI_WEAK), Some(Severity::Warning));
        assert_eq!(
            weak_signal_severity(RSSI_VERY_WEAK + 1),
            Some(Severity::Warning)
        );
        assert_eq!(
            weak_signal_severity(RSSI_VERY_WEAK),
            Some(Severity::Critical)
        );
        assert_eq!(weak_signal_severity(0), None, "0 dBm means no reading");

        assert_eq!(signal_label(-50), "excellent");
        assert_eq!(signal_label(-65), "good");
        assert_eq!(signal_label(-72), "fair");
        assert_eq!(signal_label(-80), "weak");
        assert_eq!(signal_label(-90), "very weak");

        let mut d = device();
        d.rssi = Some(-82);
        let f = diagnose_device(&d, t(0));
        assert_eq!(codes(&f), vec!["weak_signal"]);
        assert_eq!(f[0].title, "Kitchen has a weak Wi-Fi signal");
    }

    #[test]
    fn crashes_and_brownouts_are_counted_but_normal_restarts_are_not() {
        assert_eq!(crash_severity(0), None);
        assert_eq!(crash_severity(1), Some(Severity::Info));
        assert_eq!(crash_severity(CRASH_WARN), Some(Severity::Warning));
        assert_eq!(crash_severity(CRASH_CRITICAL), Some(Severity::Critical));

        let mut d = device();
        d.reboots_24h = vec!["software restart".into(), "power-on".into()];
        assert!(
            diagnose_device(&d, t(0)).is_empty(),
            "updates and power cycles are fine"
        );

        d.reboots_24h = vec!["crash".into(), "task watchdog".into(), "brownout".into()];
        let f = diagnose_device(&d, t(0));
        assert_eq!(codes(&f), vec!["crashes", "brownouts"]);
        assert_eq!(f[0].severity, Severity::Warning);
        assert_eq!(f[1].severity, Severity::Warning);
    }

    #[test]
    fn sensors_go_stale_only_while_the_device_is_online() {
        let mut d = device();
        d.sensors = vec![
            SensorFacts {
                label: "Humidity".into(),
                last_report: Some(t(-1)),
            },
            SensorFacts {
                label: "Temp".into(),
                last_report: Some(t(-20)),
            },
        ];
        let f = diagnose_device(&d, t(0));
        assert_eq!(codes(&f), vec!["sensor_stale"]);
        assert_eq!(f[0].title, "Temp on Kitchen isn't reporting");

        // Never reported: only once the device has been up long enough.
        d.sensors = vec![SensorFacts {
            label: "Temp".into(),
            last_report: None,
        }];
        d.status_changed_at = t(-5);
        assert!(diagnose_device(&d, t(0)).is_empty());
        d.status_changed_at = t(-15);
        assert_eq!(codes(&diagnose_device(&d, t(0))), vec!["sensor_stale"]);
    }

    #[test]
    fn firmware_rules() {
        let mut d = device();
        d.firmware.latest_build = Some("1.1.0".into());
        let f = diagnose_device(&d, t(0));
        assert_eq!(codes(&f), vec!["firmware_update"]);
        assert_eq!(f[0].severity, Severity::Info);
        assert_eq!(f[0].action, Some(Action::UpdateFirmware));

        d.firmware.ota_status = "downloading".into();
        assert!(
            diagnose_device(&d, t(0)).is_empty(),
            "an update in progress is not an issue"
        );

        d.firmware.ota_status = "failed".into();
        d.firmware.target_version = Some("1.1.0".into());
        d.firmware.last_error = Some("download timed out".into());
        let f = diagnose_device(&d, t(0));
        assert_eq!(codes(&f), vec!["ota_failed"]);
        assert_eq!(f[0].detail, "Update to v1.1.0 failed: download timed out");

        d.firmware.ota_status = crate::ota::auto::ROLLED_BACK.into();
        assert_eq!(codes(&diagnose_device(&d, t(0))), vec!["ota_rolled_back"]);
    }

    #[test]
    fn ac_cloud_errors_wait_out_blips_but_bad_credentials_do_not() {
        let mut d = device();
        let cloud = |status: &str, since| CloudFacts {
            label: "AC".into(),
            room_id: Some("r1".into()),
            status: status.into(),
            since,
        };
        d.cloud = vec![cloud("network_error: timeout", t(-5))];
        assert!(diagnose_device(&d, t(0)).is_empty());
        d.cloud = vec![cloud("network_error: timeout", t(-11))];
        assert_eq!(codes(&diagnose_device(&d, t(0))), vec!["ac_cloud"]);
        d.cloud = vec![cloud("session_expired: 403", t(-20))];
        assert!(diagnose_device(&d, t(0)).is_empty());
        d.cloud = vec![cloud("bad_credentials: wrong password", t(0))];
        let f = diagnose_device(&d, t(0));
        assert_eq!(codes(&f), vec!["ac_cloud_auth"]);
        assert_eq!(f[0].severity, Severity::Critical);
        assert_eq!(f[0].action_target.as_deref(), Some("r1"));
        d.cloud = vec![cloud("ok", t(-100))];
        assert!(diagnose_device(&d, t(0)).is_empty());
    }

    #[test]
    fn low_memory_and_never_connected() {
        let mut d = device();
        d.min_free_heap = Some(10_000);
        assert_eq!(codes(&diagnose_device(&d, t(0))), vec!["low_memory"]);

        let mut d = device();
        d.status = "unknown".into();
        d.last_seen_at = None;
        d.firmware = FirmwareFacts::default();
        d.created_at = t(-30);
        assert!(diagnose_device(&d, t(0)).is_empty(), "just created");
        d.created_at = t(-61);
        assert_eq!(codes(&diagnose_device(&d, t(0))), vec!["never_connected"]);
    }

    #[test]
    fn integration_errors_are_split_into_auth_and_outage() {
        let i = |status: &str, error: Option<&str>| IntegrationFacts {
            id: "i1".into(),
            name: "Govee".into(),
            status: status.into(),
            error: error.map(str::to_string),
        };
        assert!(diagnose_integration(&i("connected", None)).is_none());
        assert!(diagnose_integration(&i("pending", None)).is_none());

        let f = diagnose_integration(&i(
            "error",
            Some(r#"{"detail":"Unexpected error: 401 Unauthorized"}"#),
        ))
        .unwrap();
        assert_eq!(
            (f.code, f.severity),
            ("integration_auth", Severity::Critical)
        );
        assert_eq!(f.action, Some(Action::ReconnectIntegration));

        let f = diagnose_integration(&i("error", Some("connection timed out"))).unwrap();
        assert_eq!(
            (f.code, f.severity),
            ("integration_unreachable", Severity::Warning)
        );
        assert_eq!(f.action, Some(Action::RetryIntegration));
    }

    #[test]
    fn integration_devices_go_stale_only_under_a_working_integration() {
        let mut d = IntegrationDeviceFacts {
            id: "x1".into(),
            name: "Lamp".into(),
            integration_id: "i1".into(),
            integration_status: "connected".into(),
            updated_at: Some(t(-29)),
            integration_created_at: t(-1000),
        };
        assert!(diagnose_integration_device(&d, t(0)).is_none());
        d.updated_at = Some(t(-31));
        assert_eq!(
            diagnose_integration_device(&d, t(0)).unwrap().code,
            "integration_device_stale"
        );
        d.integration_status = "error".into();
        assert!(diagnose_integration_device(&d, t(0)).is_none());
    }

    #[test]
    fn findings_sort_most_severe_first() {
        let mut d = device();
        d.rssi = Some(-90);
        d.connects_24h = 7;
        d.firmware.latest_build = Some("2.0.0".into());
        let mut f = diagnose_device(&d, t(0));
        sort_findings(&mut f);
        let sev: Vec<Severity> = f.iter().map(|f| f.severity).collect();
        assert_eq!(
            sev,
            vec![Severity::Critical, Severity::Warning, Severity::Info]
        );
    }

    #[test]
    fn auth_error_wording() {
        assert!(looks_like_auth_error("Invalid API key"));
        assert!(looks_like_auth_error("HTTP 403 Forbidden"));
        assert!(!looks_like_auth_error(
            "integration runner unavailable: connection refused"
        ));
        assert!(!looks_like_auth_error("timeout"));
    }

    #[test]
    fn durations_read_naturally() {
        assert_eq!(human_duration(Duration::seconds(20)), "less than a minute");
        assert_eq!(human_duration(Duration::minutes(5)), "5 min");
        assert_eq!(human_duration(Duration::minutes(150)), "2 h");
        assert_eq!(human_duration(Duration::days(3)), "3 days");
    }
}
