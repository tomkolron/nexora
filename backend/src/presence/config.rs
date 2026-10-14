//! Every tunable that shapes probing behaviour.
//!
//! These live here, and only here, because the nodes that do the probing are
//! reflashed over the air. A threshold baked into firmware costs an OTA cycle to
//! change; a threshold here costs a restart.

use std::time::Duration;

/// Reads `name` from the environment, falling back to `default` when unset or
/// unparseable. A typo in a deployment env var degrades to the documented
/// default rather than refusing to boot.
fn env_or<T: std::str::FromStr>(name: &str, default: T) -> T {
    match std::env::var(name) {
        Ok(v) => v.parse().unwrap_or_else(|_| {
            log::warn!("[presence] {name} is not a valid value — using the default");
            default
        }),
        Err(_) => default,
    }
}

#[derive(Debug, Clone)]
pub struct PresenceConfig {
    /// Gap between cycles while the subject is home. Nothing is being decided,
    /// so this is as slow as it can be without missing a departure's start.
    pub poll_home: Duration,
    /// Gap between cycles once absence is suspected — more samples exactly when
    /// the decision matters.
    pub poll_leaving: Duration,
    /// How long each node waits for an answer before reading its cache.
    pub arp_timeout_ms: u16,
    /// Consecutive misses after which one sweep looks for the subject on a
    /// different address before the countdown continues.
    pub relocation_check_at_miss: u32,
    /// Nodes probed per cycle. Several rooms means several vantage points, and
    /// a single node having a bad moment cannot start a countdown on its own.
    pub max_nodes: usize,
    /// How long to accumulate sweep replies. Nodes answer in chunks, so this
    /// must outlast a full walk of the range.
    pub sweep_window: Duration,
    pub sweep_first: u8,
    pub sweep_last: u8,
    /// How long an absence must have lasted before returning is allowed to turn
    /// anything on.
    ///
    /// The resident is home, turns a light off by hand, and their phone then
    /// drops off WiFi for long enough to complete the countdown. Without this,
    /// the moment it reappears the automation switches that light straight back
    /// on and the manual "off" is overruled by something the resident cannot
    /// see. An absence shorter than this was never a departure.
    pub min_absence: Duration,
}

impl Default for PresenceConfig {
    fn default() -> Self {
        Self {
            poll_home: Duration::from_secs(30),
            poll_leaving: Duration::from_secs(10),
            arp_timeout_ms: 1500,
            relocation_check_at_miss: 20,
            max_nodes: 4,
            sweep_window: Duration::from_secs(25),
            sweep_first: 1,
            sweep_last: 254,
            min_absence: Duration::from_secs(300),
        }
    }
}

impl PresenceConfig {
    pub fn from_env() -> Self {
        // The literals below must match `Default` — the test at the bottom of
        // this file fails if they drift.
        Self {
            poll_home: Duration::from_secs(env_or("PRESENCE_POLL_HOME_SECS", 30)),
            poll_leaving: Duration::from_secs(env_or("PRESENCE_POLL_LEAVING_SECS", 10)),
            arp_timeout_ms: env_or("PRESENCE_ARP_TIMEOUT_MS", 1500),
            relocation_check_at_miss: env_or("PRESENCE_RELOCATION_AT_MISS", 20),
            max_nodes: env_or("PRESENCE_MAX_NODES", 4),
            sweep_window: Duration::from_secs(env_or("PRESENCE_SWEEP_WINDOW_SECS", 25)),
            sweep_first: env_or("PRESENCE_SWEEP_FIRST", 1),
            sweep_last: env_or("PRESENCE_SWEEP_LAST", 254),
            min_absence: Duration::from_secs(env_or("PRESENCE_MIN_ABSENCE_SECS", 300)),
        }
    }

    /// Consecutive misses that add up to the user's configured away delay.
    ///
    /// Derived rather than configured separately: the UI surfaces a delay in
    /// minutes and the loop counts misses, and two independent knobs for one
    /// quantity drift apart the first time either is tuned. Never less than one,
    /// so a misconfigured delay cannot make a single miss mean "gone".
    pub fn miss_threshold(&self, away_delay_secs: u32) -> u32 {
        let interval = self.poll_leaving.as_secs().max(1) as u32;
        (away_delay_secs / interval).max(1)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_delay_yields_the_ten_minute_window() {
        let c = PresenceConfig::default();
        // 600 s of absence sampled every 10 s.
        assert_eq!(c.miss_threshold(600), 60);
    }

    #[test]
    fn threshold_is_never_zero() {
        let c = PresenceConfig::default();
        // A zero delay must still require a miss, not act on the first cycle.
        assert_eq!(c.miss_threshold(0), 1);
        assert_eq!(c.miss_threshold(5), 1);
    }

    #[test]
    fn threshold_tracks_the_configured_delay() {
        let c = PresenceConfig::default();
        assert_eq!(c.miss_threshold(300), 30);
        assert_eq!(c.miss_threshold(1800), 180);
    }

    /// `from_env` spells its fallbacks out as literals rather than deriving
    /// them from `Default`, so the two can silently disagree. They are the same
    /// numbers documented to the user; this is what notices when one moves.
    #[test]
    fn env_fallbacks_match_the_documented_defaults() {
        // Passes vacuously if the environment overrides a value, which is the
        // right behaviour: the assertion is about the fallbacks, and a machine
        // that sets them has nothing to fall back to.
        if std::env::vars().any(|(k, _)| k.starts_with("PRESENCE_")) {
            return;
        }
        let (d, e) = (PresenceConfig::default(), PresenceConfig::from_env());
        assert_eq!(d.poll_home, e.poll_home);
        assert_eq!(d.poll_leaving, e.poll_leaving);
        assert_eq!(d.arp_timeout_ms, e.arp_timeout_ms);
        assert_eq!(d.relocation_check_at_miss, e.relocation_check_at_miss);
        assert_eq!(d.max_nodes, e.max_nodes);
        assert_eq!(d.sweep_window, e.sweep_window);
        assert_eq!(d.sweep_first, e.sweep_first);
        assert_eq!(d.sweep_last, e.sweep_last);
        assert_eq!(d.min_absence, e.min_absence);
    }

    /// The guard has to sit between two failure modes: too short and a WiFi
    /// blip still reads as a departure, too long and coming back from a real
    /// errand leaves the hallway dark.
    #[test]
    fn the_minimum_absence_sits_between_a_blip_and_an_errand() {
        let m = PresenceConfig::default().min_absence;
        // Longer than the shortest away delay the API will accept, so a
        // countdown completing at its floor is not enough on its own.
        assert!(m > Duration::from_secs(60));
        // Short enough that anything worth calling an outing clears it.
        assert!(m <= Duration::from_secs(900));
    }

    #[test]
    fn relocation_check_lands_well_inside_the_countdown() {
        let c = PresenceConfig::default();
        assert!(
            c.relocation_check_at_miss < c.miss_threshold(600),
            "the relocation sweep must run before the countdown completes, \
             otherwise a reassigned address is only noticed after acting on it"
        );
    }
}
