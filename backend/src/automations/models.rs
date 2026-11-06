use chrono::{DateTime, NaiveDateTime, Utc};
use diesel::prelude::*;
use serde::{Deserialize, Serialize};

// ── Stored rows ───────────────────────────────────────────────────────────────

#[derive(Queryable, Selectable, Identifiable, Debug, Clone)]
#[diesel(table_name = crate::schema::automations)]
pub struct AutomationRow {
    pub id: String,
    pub user_id: String,
    pub name: String,
    pub enabled: bool,
    /// JSON [`Trigger`].
    pub trigger_json: String,
    /// JSON [`Condition`].
    pub condition_json: String,
    /// JSON array of [`Action`].
    pub actions_json: String,
    pub next_fire_at: Option<NaiveDateTime>,
    pub last_fired_at: Option<NaiveDateTime>,
    pub created_at: NaiveDateTime,
    pub updated_at: NaiveDateTime,
}

#[derive(Insertable)]
#[diesel(table_name = crate::schema::automations)]
pub struct NewAutomationRow {
    pub id: String,
    pub user_id: String,
    pub name: String,
    pub enabled: bool,
    pub trigger_json: String,
    pub condition_json: String,
    pub actions_json: String,
    pub next_fire_at: Option<NaiveDateTime>,
    pub updated_at: NaiveDateTime,
}

#[derive(Queryable, Selectable, Debug, Clone)]
#[diesel(table_name = crate::schema::automation_settings)]
pub struct SettingsRow {
    pub user_id: String,
    /// None until the user (app) sets one; evaluated as UTC meanwhile.
    pub timezone: Option<String>,
    pub away_after_minutes: i32,
    /// JSON array of managed device ids.
    pub scanner_device_ids: String,
    pub last_scan_at: Option<NaiveDateTime>,
    pub updated_at: NaiveDateTime,
    /// Approximate home location for sun automations; both set or neither.
    pub latitude: Option<f64>,
    pub longitude: Option<f64>,
}

impl SettingsRow {
    pub fn geo(&self) -> Option<super::sun::Geo> {
        Some(super::sun::Geo { lat: self.latitude?, lng: self.longitude? })
    }
}

#[derive(Queryable, Selectable, Debug, Clone)]
#[diesel(table_name = crate::schema::presence_people)]
pub struct Person {
    pub id: String,
    pub user_id: String,
    pub name: String,
    pub mac: String,
    pub is_home: bool,
    pub last_seen_at: Option<NaiveDateTime>,
    pub changed_at: Option<NaiveDateTime>,
    pub created_at: NaiveDateTime,
    pub updated_at: NaiveDateTime,
    /// The home member this phone belongs to ("when Dana gets home").
    pub member_user_id: Option<String>,
}

/// API shape of a [`Person`]: timestamps as explicit UTC, so clients don't
/// read a bare "2026-10-19T17:33:00" as their own local time.
#[derive(Serialize, Debug)]
pub struct PersonOut {
    pub id: String,
    pub name: String,
    pub mac: String,
    pub is_home: bool,
    pub last_seen_at: Option<DateTime<Utc>>,
    pub changed_at: Option<DateTime<Utc>>,
    pub created_at: DateTime<Utc>,
    pub member_user_id: Option<String>,
}

impl From<&Person> for PersonOut {
    fn from(p: &Person) -> Self {
        PersonOut {
            id: p.id.clone(),
            name: p.name.clone(),
            mac: p.mac.clone(),
            is_home: p.is_home,
            last_seen_at: p.last_seen_at.map(|t| t.and_utc()),
            changed_at: p.changed_at.map(|t| t.and_utc()),
            created_at: p.created_at.and_utc(),
            member_user_id: p.member_user_id.clone(),
        }
    }
}

#[derive(Queryable, Selectable, Debug, Clone)]
#[diesel(table_name = crate::schema::lan_neighbors)]
pub struct Neighbor {
    pub user_id: String,
    pub mac: String,
    pub ip: String,
    pub reporter_id: String,
    pub first_seen_at: NaiveDateTime,
    pub last_seen_at: NaiveDateTime,
}

// ── Automation documents ──────────────────────────────────────────────────────
// These are the JSON shapes the app sends and the scheduler interprets. Days
// of the week are 0 = Monday … 6 = Sunday (chrono's `num_days_from_monday`);
// clock times are "HH:MM" in the user's timezone.

/// What starts an automation.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum Trigger {
    /// Once, at an absolute instant. Deleted after it runs (or is skipped).
    Once { at: DateTime<Utc> },
    /// Every selected weekday at a local wall-clock time.
    Weekly { time: String, days: Vec<u8> },
    /// Every selected weekday at sunrise, sunset, dawn or dusk at the home's
    /// location, shifted by `offset_min` (negative = before). Needs a location.
    Sun {
        event: super::sun::SunEvent,
        #[serde(default)]
        offset_min: i32,
        days: Vec<u8>,
    },
    /// Someone's phone joined the home Wi-Fi.
    Arrive { who: Who },
    /// Someone's phone has been gone from the home Wi-Fi for the grace period.
    Leave { who: Who },
}

impl Trigger {
    pub fn is_presence(&self) -> bool {
        matches!(self, Trigger::Arrive { .. } | Trigger::Leave { .. })
    }
}

/// Whose arrival / departure a presence trigger reacts to.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Who {
    /// Any registered person. Fires once per scan, however many arrived.
    Anyone,
    /// The household: the first person to arrive at an empty home, or the last
    /// one to leave it.
    Everyone,
    /// One specific person.
    Person { person_id: String },
}

/// "Only if" — every part that is set must hold for the actions to run.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct Condition {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub window: Option<TimeWindow>,
    /// Weekdays the automation may run on; absent = every day.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub days: Option<Vec<u8>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub presence: Option<PresenceCondition>,
}

/// Half-open `[from, to)` local-time window. `to` before `from` wraps midnight
/// (22:00–06:00 is the night); `from == to` is all day. Same semantics as the
/// firmware startup-state windows (docs/startup-states.md).
///
/// Each edge is "HH:MM" or a sun event with an optional minute offset:
/// "sunset", "sunrise", "dusk", "dawn", "sunset+30", "sunrise-15" (see
/// [`super::schedule::parse_edge`]). Sun edges need a location.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct TimeWindow {
    pub from: String,
    pub to: String,
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum PresenceCondition {
    SomeoneHome,
    NobodyHome,
}

/// "Then" — one device driven to on or off, or a saved command run (its
/// `state` is then ignored; the command says what each device does).
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Action {
    pub target: Target,
    pub state: Power,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Target {
    /// A room component (template_components.id) on an ESP32.
    Component { id: String },
    /// A third-party device (integration_devices.id).
    IntegrationDevice { id: String },
    /// A saved command (commands.id), run as if tapped.
    Command { id: String },
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum Power {
    On,
    Off,
}

impl Power {
    pub fn as_payload(self) -> &'static str {
        match self {
            Power::On => "ON",
            Power::Off => "OFF",
        }
    }
}

/// A parsed automation, as the API returns it.
#[derive(Serialize, Clone, Debug)]
pub struct Automation {
    pub id: String,
    pub name: String,
    pub enabled: bool,
    pub trigger: Trigger,
    pub condition: Condition,
    pub actions: Vec<Action>,
    pub next_fire_at: Option<DateTime<Utc>>,
    pub last_fired_at: Option<DateTime<Utc>>,
    pub created_at: DateTime<Utc>,
}

impl Automation {
    /// None when a stored document no longer parses (it is then skipped by the
    /// scheduler and hidden from the API rather than failing the whole list).
    pub fn from_row(r: &AutomationRow) -> Option<Self> {
        Some(Automation {
            id: r.id.clone(),
            name: r.name.clone(),
            enabled: r.enabled,
            trigger: serde_json::from_str(&r.trigger_json).ok()?,
            condition: serde_json::from_str(&r.condition_json).unwrap_or_default(),
            actions: serde_json::from_str(&r.actions_json).ok()?,
            next_fire_at: r.next_fire_at.map(|t| t.and_utc()),
            last_fired_at: r.last_fired_at.map(|t| t.and_utc()),
            created_at: r.created_at.and_utc(),
        })
    }
}

/// Whether a rule needs the home's location: a sun trigger or a sun-relative
/// "only if" window.
pub fn uses_sun(trigger: &Trigger, condition: &Condition) -> bool {
    use super::schedule::{Edge, parse_edge};
    let sun_edge = |s: &str| matches!(parse_edge(s), Some(Edge::Sun(..)));
    matches!(trigger, Trigger::Sun { .. })
        || condition.window.as_ref().is_some_and(|w| sun_edge(&w.from) || sun_edge(&w.to))
}

/// Create / replace body.
#[derive(Deserialize, Clone, Debug)]
pub struct AutomationInput {
    #[serde(default)]
    pub name: String,
    #[serde(default = "default_true")]
    pub enabled: bool,
    pub trigger: Trigger,
    #[serde(default)]
    pub condition: Condition,
    pub actions: Vec<Action>,
}

fn default_true() -> bool {
    true
}

const MAX_NAME: usize = 80;
const MAX_ACTIONS: usize = 32;

fn valid_days(days: &[u8]) -> bool {
    !days.is_empty() && days.iter().all(|d| *d <= 6)
}

impl AutomationInput {
    /// Shape checks that need no database. References (people, devices) are
    /// checked by the handler.
    pub fn validate(&self, now: DateTime<Utc>) -> Result<(), String> {
        use super::schedule::{MAX_ONCE_AHEAD, MAX_SUN_OFFSET_MIN, parse_edge, parse_hhmm};
        if self.name.chars().count() > MAX_NAME {
            return Err(format!("name must be at most {MAX_NAME} characters"));
        }
        if self.actions.is_empty() {
            return Err("pick at least one device".into());
        }
        if self.actions.len() > MAX_ACTIONS {
            return Err(format!("at most {MAX_ACTIONS} devices per automation"));
        }
        match &self.trigger {
            Trigger::Once { at } => {
                if *at < now - chrono::Duration::minutes(1) {
                    return Err("that time has already passed".into());
                }
                if *at > now + MAX_ONCE_AHEAD {
                    return Err("timers can be set at most a year ahead".into());
                }
            }
            Trigger::Weekly { time, days } => {
                if parse_hhmm(time).is_none() {
                    return Err("time must be HH:MM".into());
                }
                if !valid_days(days) {
                    return Err("pick at least one day".into());
                }
            }
            Trigger::Sun { offset_min, days, .. } => {
                if offset_min.abs() > MAX_SUN_OFFSET_MIN {
                    return Err("pick an offset of at most 3 hours".into());
                }
                if !valid_days(days) {
                    return Err("pick at least one day".into());
                }
            }
            Trigger::Arrive { .. } | Trigger::Leave { .. } => {}
        }
        if let Some(w) = &self.condition.window {
            if parse_edge(&w.from).is_none() || parse_edge(&w.to).is_none() {
                return Err("each end of the time window must be HH:MM, or dawn, sunrise, sunset or dusk shifted by at most 3 hours".into());
            }
        }
        if let Some(days) = &self.condition.days {
            if !valid_days(days) {
                return Err("pick at least one day".into());
            }
        }
        Ok(())
    }

    /// Whether this automation needs the home's location.
    pub fn uses_sun(&self) -> bool {
        uses_sun(&self.trigger, &self.condition)
    }

    /// Person ids this automation refers to.
    pub fn person_ids(&self) -> Vec<&str> {
        match &self.trigger {
            Trigger::Arrive { who: Who::Person { person_id } } | Trigger::Leave { who: Who::Person { person_id } } => {
                vec![person_id.as_str()]
            }
            _ => Vec::new(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn now() -> DateTime<Utc> {
        DateTime::parse_from_rfc3339("2026-10-19T12:00:00Z").unwrap().with_timezone(&Utc)
    }

    fn input(json: serde_json::Value) -> AutomationInput {
        serde_json::from_value(json).unwrap()
    }

    fn porch() -> serde_json::Value {
        serde_json::json!([{ "target": { "kind": "component", "id": "c1" }, "state": "on" }])
    }

    #[test]
    fn parses_the_documents_the_app_sends() {
        let a = input(serde_json::json!({
            "trigger": { "type": "arrive", "who": { "kind": "person", "person_id": "p1" } },
            "condition": { "window": { "from": "18:00", "to": "00:00" } },
            "actions": porch(),
        }));
        assert!(a.enabled);
        assert_eq!(a.trigger, Trigger::Arrive { who: Who::Person { person_id: "p1".into() } });
        assert_eq!(a.person_ids(), vec!["p1"]);
        assert_eq!(a.actions[0].state, Power::On);
        assert!(a.validate(now()).is_ok());
    }

    #[test]
    fn rejects_bad_shapes() {
        let past = input(serde_json::json!({
            "trigger": { "type": "once", "at": "2026-10-19T11:00:00Z" }, "actions": porch(),
        }));
        assert!(past.validate(now()).is_err());
        let no_days = input(serde_json::json!({
            "trigger": { "type": "weekly", "time": "07:00", "days": [] }, "actions": porch(),
        }));
        assert!(no_days.validate(now()).is_err());
        let bad_day = input(serde_json::json!({
            "trigger": { "type": "weekly", "time": "07:00", "days": [7] }, "actions": porch(),
        }));
        assert!(bad_day.validate(now()).is_err());
        let bad_time = input(serde_json::json!({
            "trigger": { "type": "weekly", "time": "7pm", "days": [0] }, "actions": porch(),
        }));
        assert!(bad_time.validate(now()).is_err());
        let no_actions = input(serde_json::json!({
            "trigger": { "type": "leave", "who": { "kind": "everyone" } }, "actions": [],
        }));
        assert!(no_actions.validate(now()).is_err());
        let bad_window = input(serde_json::json!({
            "trigger": { "type": "leave", "who": { "kind": "anyone" } },
            "condition": { "window": { "from": "18", "to": "00:00" } },
            "actions": porch(),
        }));
        assert!(bad_window.validate(now()).is_err());
        let far_offset = input(serde_json::json!({
            "trigger": { "type": "sun", "event": "sunset", "offset_min": 240, "days": [0] }, "actions": porch(),
        }));
        assert!(far_offset.validate(now()).is_err());
    }

    #[test]
    fn parses_sun_rules() {
        let at_sunset = input(serde_json::json!({
            "trigger": { "type": "sun", "event": "sunset", "offset_min": -15, "days": [0, 1, 2, 3, 4, 5, 6] },
            "condition": { "presence": "someone_home" },
            "actions": porch(),
        }));
        assert!(at_sunset.validate(now()).is_ok());
        assert!(at_sunset.uses_sun());
        let arrive_after_dark = input(serde_json::json!({
            "trigger": { "type": "arrive", "who": { "kind": "anyone" } },
            "condition": { "window": { "from": "sunset", "to": "sunrise+30" } },
            "actions": porch(),
        }));
        assert!(arrive_after_dark.validate(now()).is_ok());
        assert!(arrive_after_dark.uses_sun());
        let clock = input(serde_json::json!({
            "trigger": { "type": "arrive", "who": { "kind": "anyone" } },
            "condition": { "window": { "from": "18:00", "to": "00:00" } },
            "actions": porch(),
        }));
        assert!(!clock.uses_sun());
    }
}
