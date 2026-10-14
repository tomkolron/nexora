//! Wire types for LAN probing and presence.
//!
//! These are shared between the backend and the Tauri app. The ESP32 firmware
//! is Arduino C++ and cannot link this crate — it hand-builds the same JSON with
//! ArduinoJson in `NexoraProbe.cpp`. Any change to the shapes below must be
//! mirrored there.
//!
//! ## Topics
//!
//! | Topic                                          | Direction      | Retained |
//! |------------------------------------------------|----------------|----------|
//! | `home/<uid>/devices/<node>/probe/cmd`           | backend → ESP  | no       |
//! | `home/<uid>/devices/<node>/probe/reply`         | ESP → backend  | no       |
//! | `home/<uid>/presence/<subject>/state`           | backend → world| yes      |
//!
//! The spec drafted these as top-level `nexora/probe/...` topics, but the
//! Mosquitto ACL authorizes strictly on a `home/<uid>/` prefix, so they are
//! nested under the per-user tree instead.

use serde::{Deserialize, Deserializer, Serialize, Serializer};
use std::fmt;
use std::net::Ipv4Addr;
use std::str::FromStr;
use ts_rs::TS;

// ── MAC address ───────────────────────────────────────────────────────────────

/// A 48-bit hardware address.
///
/// Kept as raw bytes so comparisons are exact — matching on formatted strings
/// invites case- and separator-mismatch bugs that would read as "phone not
/// home" and silently kill the lights. Crosses the wire as lowercase
/// colon-separated hex, which stays readable in `mosquitto_sub` output.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, TS)]
#[ts(export, type = "string")]
pub struct MacAddr(pub [u8; 6]);

impl MacAddr {
    /// True when the locally-administered bit (bit 1 of the first octet) is set.
    ///
    /// Randomized phone MACs set this bit and resolve to no OUI vendor, so in the
    /// fallback subnet picker these sort to the *top* — the infrastructure
    /// (ESPs, router, laptops) all carry real burned-in vendor OUIs.
    pub fn is_locally_administered(&self) -> bool {
        self.0[0] & 0x02 != 0
    }

    /// True for the all-zero address, which lwIP reports for an unresolved entry.
    pub fn is_null(&self) -> bool {
        self.0 == [0u8; 6]
    }
}

impl fmt::Display for MacAddr {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let b = self.0;
        write!(
            f,
            "{:02x}:{:02x}:{:02x}:{:02x}:{:02x}:{:02x}",
            b[0], b[1], b[2], b[3], b[4], b[5]
        )
    }
}

impl FromStr for MacAddr {
    type Err = String;

    /// Accepts `aa:bb:cc:dd:ee:ff`, `AA-BB-CC-DD-EE-FF`, or bare `aabbccddeeff`.
    fn from_str(s: &str) -> Result<Self, Self::Err> {
        let hex: String = s
            .chars()
            .filter(|c| *c != ':' && *c != '-' && *c != '.')
            .collect();
        if hex.len() != 12 {
            return Err(format!("invalid MAC address: {s:?}"));
        }
        let mut out = [0u8; 6];
        for (i, byte) in out.iter_mut().enumerate() {
            *byte = u8::from_str_radix(&hex[i * 2..i * 2 + 2], 16)
                .map_err(|_| format!("invalid MAC address: {s:?}"))?;
        }
        Ok(MacAddr(out))
    }
}

impl Serialize for MacAddr {
    fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        s.serialize_str(&self.to_string())
    }
}

impl<'de> Deserialize<'de> for MacAddr {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        let s = String::deserialize(d)?;
        s.parse().map_err(serde::de::Error::custom)
    }
}

// ── Probe protocol ────────────────────────────────────────────────────────────

/// A command sent to one probe node. The node holds no state beyond a rate
/// limiter: it probes, replies, and forgets.
#[derive(Serialize, Deserialize, Debug, Clone)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum ProbeCmd {
    /// Resolve one IP to a MAC.
    Arp {
        req_id: u32,
        ip: Ipv4Addr,
        timeout_ms: u16,
    },
    /// Enumerate a range of the subnet's final octet, inclusive.
    Sweep { req_id: u32, first: u8, last: u8 },
}

impl ProbeCmd {
    pub fn req_id(&self) -> u32 {
        match self {
            ProbeCmd::Arp { req_id, .. } | ProbeCmd::Sweep { req_id, .. } => *req_id,
        }
    }
}

/// One resolved `{ip, mac}` pair from a node's ARP cache.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq, TS)]
#[ts(export)]
pub struct ArpEntry {
    #[ts(type = "string")]
    pub ip: Ipv4Addr,
    pub mac: MacAddr,
}

/// A node's answer to exactly one `ProbeCmd`.
///
/// `entries` empty means nothing answered — which is a normal, expected result,
/// not an error. Never treat an empty reply as a failed probe.
#[derive(Serialize, Deserialize, Debug, Clone, TS)]
#[ts(export)]
pub struct ProbeReply {
    pub req_id: u32,
    pub node: String,
    pub entries: Vec<ArpEntry>,
}

impl ProbeReply {
    /// The entry matching `mac`, if this node saw it.
    pub fn find_mac(&self, mac: MacAddr) -> Option<&ArpEntry> {
        self.entries.iter().find(|e| e.mac == mac)
    }
}

// ── Presence ──────────────────────────────────────────────────────────────────

/// The externally published presence state. Deliberately coarser than the
/// backend's internal state machine — `Leaving` is an implementation detail of
/// the debounce and must never be published, because subscribers would act on it.
#[derive(Serialize, Deserialize, Debug, Clone, Copy, PartialEq, Eq, TS)]
#[serde(rename_all = "lowercase")]
#[ts(export, rename_all = "lowercase")]
pub enum PresenceState {
    Home,
    Away,
}

impl PresenceState {
    pub fn as_str(&self) -> &'static str {
        match self {
            PresenceState::Home => "home",
            PresenceState::Away => "away",
        }
    }
}

impl fmt::Display for PresenceState {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

/// The paired phone. Exactly one per household in this phase; the row carries a
/// `subject` id so a second one can be added later without a migration, but no
/// logic anywhere may assume more than one.
#[derive(Serialize, Deserialize, Debug, Clone, TS)]
#[ts(export)]
pub struct PresenceSubject {
    pub subject: String,
    pub mac: MacAddr,
    #[ts(type = "string")]
    pub last_known_ip: Ipv4Addr,
    /// Unix seconds of the last successful probe hit, or null if never seen.
    pub last_seen: Option<i64>,
    pub state: PresenceState,
}

/// Presence-triggered light automation. Ships disabled; the master toggle stays
/// off until at least one device is selected in at least one list.
#[derive(Serialize, Deserialize, Debug, Clone, TS)]
#[ts(export)]
pub struct PresenceAutomation {
    pub enabled: bool,
    pub subject: String,
    /// Component ids — the same stable key `Command.actions` uses. Never names
    /// (user-editable) or indices (they shift).
    pub turn_off_on_away: Vec<String>,
    /// A separate list, not the same one inverted: leaving is broad (the whole
    /// house), returning is narrow (the entrance). They rarely match.
    pub turn_on_on_home: Vec<String>,
    /// Surfaced in the UI as minutes.
    pub away_delay_secs: u32,
    pub require_dark: bool,
    pub require_room_empty: bool,
}

impl PresenceAutomation {
    /// An automation that controls nothing looks broken to the user, so the
    /// master toggle is not allowed on until something is selected.
    pub fn controls_anything(&self) -> bool {
        !self.turn_off_on_away.is_empty() || !self.turn_on_on_home.is_empty()
    }
}

impl Default for PresenceAutomation {
    fn default() -> Self {
        Self {
            enabled: false,
            subject: DEFAULT_SUBJECT.to_string(),
            turn_off_on_away: Vec::new(),
            turn_on_on_home: Vec::new(),
            away_delay_secs: 600,
            require_dark: true,
            require_room_empty: true,
        }
    }
}

/// The single household resident. One resident, one phone — see the spec's
/// scope note. The id exists so the data model tolerates more later; the logic
/// must not.
pub const DEFAULT_SUBJECT: &str = "resident";

// ── Topic helpers ─────────────────────────────────────────────────────────────

pub fn probe_cmd_topic(user_id: &str, node: &str) -> String {
    format!("home/{user_id}/devices/{node}/probe/cmd")
}

pub fn probe_reply_topic(user_id: &str, node: &str) -> String {
    format!("home/{user_id}/devices/{node}/probe/reply")
}

pub fn presence_state_topic(user_id: &str, subject: &str) -> String {
    format!("home/{user_id}/presence/{subject}/state")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mac_roundtrips_through_the_wire_format() {
        let mac: MacAddr = "A2:0B:cc:dd-ee:ff".parse().unwrap();
        assert_eq!(mac.to_string(), "a2:0b:cc:dd:ee:ff");
        assert_eq!(
            serde_json::from_str::<MacAddr>(r#""a2:0b:cc:dd:ee:ff""#).unwrap(),
            mac
        );
        assert_eq!(
            serde_json::to_string(&mac).unwrap(),
            r#""a2:0b:cc:dd:ee:ff""#
        );
    }

    #[test]
    fn rejects_malformed_macs() {
        assert!("".parse::<MacAddr>().is_err());
        assert!("aa:bb:cc:dd:ee".parse::<MacAddr>().is_err());
        assert!("gg:bb:cc:dd:ee:ff".parse::<MacAddr>().is_err());
    }

    #[test]
    fn locally_administered_bit_identifies_randomized_macs() {
        // Randomized Android MAC — bit 1 of the first octet set.
        assert!("a2:0b:cc:dd:ee:ff"
            .parse::<MacAddr>()
            .unwrap()
            .is_locally_administered());
        // Espressif OUI — burned in, bit clear.
        assert!(!"24:6f:28:11:22:33"
            .parse::<MacAddr>()
            .unwrap()
            .is_locally_administered());
    }

    #[test]
    fn probe_cmd_matches_the_firmware_json() {
        let json = serde_json::to_string(&ProbeCmd::Arp {
            req_id: 7,
            ip: Ipv4Addr::new(192, 168, 1, 42),
            timeout_ms: 1500,
        })
        .unwrap();
        assert_eq!(
            json,
            r#"{"op":"arp","req_id":7,"ip":"192.168.1.42","timeout_ms":1500}"#
        );

        let json = serde_json::to_string(&ProbeCmd::Sweep {
            req_id: 8,
            first: 2,
            last: 254,
        })
        .unwrap();
        assert_eq!(json, r#"{"op":"sweep","req_id":8,"first":2,"last":254}"#);
    }

    #[test]
    fn empty_reply_parses_as_a_normal_miss() {
        let reply: ProbeReply =
            serde_json::from_str(r#"{"req_id":7,"node":"esp-hall","entries":[]}"#).unwrap();
        assert_eq!(reply.req_id, 7);
        assert!(reply.entries.is_empty());
        assert!(reply.find_mac("a2:0b:cc:dd:ee:ff".parse().unwrap()).is_none());
    }

    #[test]
    fn presence_state_publishes_as_a_bare_lowercase_word() {
        assert_eq!(
            serde_json::to_string(&PresenceState::Away).unwrap(),
            r#""away""#
        );
        assert_eq!(PresenceState::Home.as_str(), "home");
    }

    #[test]
    fn default_automation_is_inert() {
        let a = PresenceAutomation::default();
        assert!(!a.enabled);
        assert!(!a.controls_anything());
        assert_eq!(a.away_delay_secs, 600);
    }

    #[test]
    fn topics_stay_under_the_per_user_acl_prefix() {
        assert_eq!(
            probe_cmd_topic("u1", "esp-hall"),
            "home/u1/devices/esp-hall/probe/cmd"
        );
        assert_eq!(
            presence_state_topic("u1", "resident"),
            "home/u1/presence/resident/state"
        );
        for t in [
            probe_cmd_topic("u1", "n"),
            probe_reply_topic("u1", "n"),
            presence_state_topic("u1", "s"),
        ] {
            assert!(t.starts_with("home/u1/"), "{t} escapes the ACL prefix");
        }
    }
}
