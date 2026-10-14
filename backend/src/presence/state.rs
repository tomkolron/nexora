//! The presence state machine and the loop that drives it.
//!
//! Arrival is instant and departure is debounced. One successful probe means
//! home, immediately and unconditionally. Absence has to be sustained across
//! many cycles from several vantage points before it counts, because a phone
//! with its screen off will occasionally miss a probe no matter how healthy the
//! network is — that is a property of WiFi power saving, not a fault to be
//! tuned out.

use nexora_types::presence::PresenceState;
use std::time::Duration;

use super::config::PresenceConfig;

/// Internal presence, finer-grained than what is published.
///
/// `Leaving` never reaches the outside world: subscribers would act on it, and
/// the entire point of the state is that the decision has not been made yet.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Presence {
    Home,
    Leaving { misses: u32 },
    Away,
}

/// The floor on consecutive misses required to declare absence, whatever the
/// configuration says.
///
/// A single missed probe is an ordinary event — a phone dozing through one ARP
/// request — and acting on one would turn the lights off on someone sitting at
/// home. No configuration is allowed to reach that behaviour.
const MIN_MISSES: u32 = 2;

impl Presence {
    /// What the outside world sees. Anything short of a completed countdown is
    /// still home.
    pub fn external(self) -> PresenceState {
        match self {
            Presence::Away => PresenceState::Away,
            _ => PresenceState::Home,
        }
    }

    /// Restores the machine from persisted state after a restart.
    ///
    /// A restart resumes at a settled state, never mid-countdown: the misses
    /// that had accumulated are gone, and re-deriving them would be guesswork.
    /// Resuming at `Home` also means the worst case of a restart is a delayed
    /// departure rather than a spurious one.
    pub fn restore(state: PresenceState) -> Self {
        match state {
            PresenceState::Away => Presence::Away,
            PresenceState::Home => Presence::Home,
        }
    }

    /// How long to wait before the next cycle.
    ///
    /// Faster while leaving: that is precisely when more samples change the
    /// answer. While home or away the state is settled and extra probes buy
    /// nothing.
    pub fn poll_interval(self, cfg: &PresenceConfig) -> Duration {
        match self {
            Presence::Leaving { .. } => cfg.poll_leaving,
            _ => cfg.poll_home,
        }
    }

    /// Consumes one cycle's result.
    ///
    /// Returns the next state and, when the externally visible state changed,
    /// what it changed to. `hit` is the OR across every node probed — a cycle
    /// counts as a miss only when all of them came back empty.
    pub fn on_cycle(self, hit: bool, threshold: u32) -> (Presence, Option<PresenceState>) {
        let threshold = threshold.max(MIN_MISSES);
        match (self, hit) {
            // Any hit means home, from any state, without delay or corroboration.
            (Presence::Away, true) => (Presence::Home, Some(PresenceState::Home)),
            (_, true) => (Presence::Home, None),

            (Presence::Home, false) => (Presence::Leaving { misses: 1 }, None),

            (Presence::Leaving { misses }, false) => {
                let misses = misses + 1;
                if misses >= threshold {
                    (Presence::Away, Some(PresenceState::Away))
                } else {
                    (Presence::Leaving { misses }, None)
                }
            }

            (Presence::Away, false) => (Presence::Away, None),
        }
    }

    /// Whether this cycle is the one that should check for a reassigned address.
    ///
    /// Without this check the feature dies quietly about a week after setup,
    /// when the router hands the phone a new address while the resident is away
    /// for a weekend. With it, the system self-heals — and no static DHCP
    /// reservation is needed, so onboarding never has to talk about the router.
    pub fn should_check_relocation(self, cfg: &PresenceConfig) -> bool {
        matches!(self, Presence::Leaving { misses } if misses == cfg.relocation_check_at_miss)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const T: u32 = 60;

    #[test]
    fn a_hit_while_home_changes_nothing() {
        let (next, change) = Presence::Home.on_cycle(true, T);
        assert_eq!(next, Presence::Home);
        assert!(change.is_none());
    }

    #[test]
    fn a_single_miss_starts_the_countdown_without_announcing_anything() {
        let (next, change) = Presence::Home.on_cycle(false, T);
        assert_eq!(next, Presence::Leaving { misses: 1 });
        assert_eq!(
            next.external(),
            PresenceState::Home,
            "a countdown in progress must still read as home"
        );
        assert!(change.is_none(), "Leaving must never be published");
    }

    /// §13: phone leaves for three minutes and comes back — never reaches Away.
    #[test]
    fn a_hit_during_the_countdown_returns_home_immediately() {
        let mut p = Presence::Home;
        for _ in 0..30 {
            let (next, change) = p.on_cycle(false, T);
            assert!(change.is_none());
            p = next;
        }
        assert_eq!(p, Presence::Leaving { misses: 30 });

        let (next, change) = p.on_cycle(true, T);
        assert_eq!(next, Presence::Home, "one hit clears the whole countdown");
        assert!(
            change.is_none(),
            "no external change — it never stopped being home"
        );
    }

    /// §13: phone leaves and does not return.
    #[test]
    fn sustained_absence_reaches_away_at_exactly_the_threshold() {
        let mut p = Presence::Home;
        for i in 1..T {
            let (next, change) = p.on_cycle(false, T);
            assert!(change.is_none(), "announced away early, at miss {i}");
            p = next;
        }
        let (next, change) = p.on_cycle(false, T);
        assert_eq!(next, Presence::Away);
        assert_eq!(change, Some(PresenceState::Away));
    }

    #[test]
    fn returning_from_away_announces_home_at_once() {
        let (next, change) = Presence::Away.on_cycle(true, T);
        assert_eq!(next, Presence::Home);
        assert_eq!(change, Some(PresenceState::Home));
    }

    #[test]
    fn staying_away_announces_nothing_further() {
        let (next, change) = Presence::Away.on_cycle(false, T);
        assert_eq!(next, Presence::Away);
        assert!(change.is_none(), "away must be announced once, not every cycle");
    }

    /// The invariant that protects someone sitting at home: no configuration,
    /// however wrong, may act on one missed probe.
    #[test]
    fn one_miss_can_never_mean_away() {
        for threshold in [0, 1] {
            let (next, change) = Presence::Home.on_cycle(false, threshold);
            assert_eq!(next, Presence::Leaving { misses: 1 });
            assert!(change.is_none(), "threshold {threshold} acted on a single miss");
        }
        // Two misses is the floor, reached only once a second one confirms it.
        let (p, _) = Presence::Home.on_cycle(false, 0);
        let (next, change) = p.on_cycle(false, 0);
        assert_eq!(next, Presence::Away);
        assert_eq!(change, Some(PresenceState::Away));
    }

    #[test]
    fn polling_speeds_up_only_while_the_decision_is_open() {
        let cfg = PresenceConfig::default();
        assert_eq!(Presence::Home.poll_interval(&cfg), cfg.poll_home);
        assert_eq!(Presence::Away.poll_interval(&cfg), cfg.poll_home);
        assert_eq!(
            Presence::Leaving { misses: 3 }.poll_interval(&cfg),
            cfg.poll_leaving
        );
    }

    #[test]
    fn relocation_is_checked_once_partway_through_the_countdown() {
        let cfg = PresenceConfig::default();
        let at = cfg.relocation_check_at_miss;
        assert!(Presence::Leaving { misses: at }.should_check_relocation(&cfg));
        // Exactly once — not every cycle after it, which would sweep the subnet
        // repeatedly for the rest of the countdown.
        assert!(!Presence::Leaving { misses: at + 1 }.should_check_relocation(&cfg));
        assert!(!Presence::Leaving { misses: at - 1 }.should_check_relocation(&cfg));
        assert!(!Presence::Home.should_check_relocation(&cfg));
        assert!(!Presence::Away.should_check_relocation(&cfg));
    }

    #[test]
    fn restart_resumes_at_a_settled_state() {
        assert_eq!(Presence::restore(PresenceState::Away), Presence::Away);
        assert_eq!(Presence::restore(PresenceState::Home), Presence::Home);
        // Never mid-countdown: a restart must not be able to complete a
        // departure it did not observe.
        assert!(!matches!(
            Presence::restore(PresenceState::Home),
            Presence::Leaving { .. }
        ));
    }

    /// §13: backend restart while away, then the phone is seen again.
    #[test]
    fn restart_while_away_still_fires_the_return_exactly_once() {
        let mut p = Presence::restore(PresenceState::Away);
        assert_eq!(p.external(), PresenceState::Away);

        let (next, change) = p.on_cycle(true, T);
        assert_eq!(change, Some(PresenceState::Home), "the return must still fire");
        p = next;

        let (_, change) = p.on_cycle(true, T);
        assert!(change.is_none(), "and must not fire again on the next hit");
    }
}
