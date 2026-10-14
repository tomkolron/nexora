//! Stored rows and their translation to the shared wire types.
//!
//! The MAC and IP live in SQLite as text but are parsed into typed values as
//! soon as they leave the database: comparing formatted strings is how a
//! case-or-separator mismatch turns into a permanent "not home", and that
//! failure looks exactly like a phone that left.

use chrono::NaiveDateTime;
use diesel::prelude::*;
use std::net::Ipv4Addr;

use nexora_types::presence::{MacAddr, PresenceAutomation, PresenceState, PresenceSubject};

#[derive(Queryable, Selectable, Debug, Clone)]
#[diesel(table_name = crate::schema::presence_subjects)]
#[diesel(check_for_backend(diesel::sqlite::Sqlite))]
pub struct SubjectRow {
    pub user_id: String,
    pub subject: String,
    pub mac: String,
    pub last_known_ip: String,
    pub last_seen: Option<NaiveDateTime>,
    pub state: String,
    pub updated_at: NaiveDateTime,
}

impl SubjectRow {
    pub fn mac(&self) -> Result<MacAddr, String> {
        self.mac.parse()
    }

    pub fn ip(&self) -> Result<Ipv4Addr, String> {
        self.last_known_ip
            .parse()
            .map_err(|_| format!("invalid stored address: {:?}", self.last_known_ip))
    }

    /// Anything that is not exactly `away` reads as home.
    ///
    /// Deliberately biased: a corrupt or unrecognised value resolves to the
    /// state in which the automation does nothing on the next hit, rather than
    /// to `away` — which would fire a return action the moment the phone is
    /// seen, turning lights on for no reason.
    pub fn state(&self) -> PresenceState {
        match self.state.as_str() {
            "away" => PresenceState::Away,
            _ => PresenceState::Home,
        }
    }

    pub fn to_wire(&self) -> Result<PresenceSubject, String> {
        Ok(PresenceSubject {
            subject: self.subject.clone(),
            mac: self.mac()?,
            last_known_ip: self.ip()?,
            last_seen: self.last_seen.map(|t| t.and_utc().timestamp()),
            state: self.state(),
        })
    }
}

#[derive(Queryable, Selectable, Debug, Clone)]
#[diesel(table_name = crate::schema::presence_automations)]
#[diesel(check_for_backend(diesel::sqlite::Sqlite))]
pub struct AutomationRow {
    pub user_id: String,
    pub subject: String,
    pub enabled: bool,
    pub turn_off_on_away: String,
    pub turn_on_on_home: String,
    pub away_delay_secs: i32,
    pub require_dark: bool,
    pub require_room_empty: bool,
    pub latitude: Option<f64>,
    pub longitude: Option<f64>,
    pub updated_at: NaiveDateTime,
}

/// Decodes a stored JSON id list, falling back to empty on corruption.
///
/// An unreadable list means "touch nothing", which is inert. Propagating the
/// error instead would take the whole automation down over one bad row.
fn decode_ids(raw: &str) -> Vec<String> {
    serde_json::from_str(raw).unwrap_or_else(|e| {
        log::warn!("[presence] could not decode device list ({e}) — treating as empty");
        Vec::new()
    })
}

impl AutomationRow {
    pub fn to_wire(&self) -> PresenceAutomation {
        PresenceAutomation {
            enabled: self.enabled,
            subject: self.subject.clone(),
            turn_off_on_away: decode_ids(&self.turn_off_on_away),
            turn_on_on_home: decode_ids(&self.turn_on_on_home),
            away_delay_secs: self.away_delay_secs.max(0) as u32,
            require_dark: self.require_dark,
            require_room_empty: self.require_room_empty,
        }
    }

    pub fn location(&self) -> Option<(f64, f64)> {
        match (self.latitude, self.longitude) {
            (Some(lat), Some(lon)) => Some((lat, lon)),
            _ => None,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn row(state: &str) -> SubjectRow {
        SubjectRow {
            user_id: "u".into(),
            subject: "resident".into(),
            mac: "A2:0B:CC:DD:EE:FF".into(),
            last_known_ip: "192.168.1.42".into(),
            last_seen: None,
            state: state.into(),
            updated_at: chrono::Utc::now().naive_utc(),
        }
    }

    #[test]
    fn stored_mac_parses_regardless_of_formatting() {
        let mac = row("home").mac().unwrap();
        assert_eq!(mac.to_string(), "a2:0b:cc:dd:ee:ff");
    }

    #[test]
    fn unrecognised_state_reads_as_home_not_away() {
        // Reading it as away would fire a return action on the next hit.
        assert_eq!(row("").state(), PresenceState::Home);
        assert_eq!(row("garbage").state(), PresenceState::Home);
        assert_eq!(row("away").state(), PresenceState::Away);
        assert_eq!(row("home").state(), PresenceState::Home);
    }

    #[test]
    fn corrupt_device_list_decodes_to_empty_rather_than_failing() {
        assert!(decode_ids("not json").is_empty());
        assert!(decode_ids("[]").is_empty());
        assert_eq!(decode_ids(r#"["a","b"]"#), vec!["a", "b"]);
    }
}
