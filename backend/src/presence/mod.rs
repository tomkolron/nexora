//! Presence detection.
//!
//! All of the logic lives here. The ESP32 nodes are dumb network proxies: they
//! resolve an address when asked and publish what answered. They hold no state,
//! no timers and no thresholds, and nothing in the firmware knows this feature
//! exists. That split is deliberate — nodes are reflashed over the air, so
//! anything embedded in them is expensive to change, while everything here is a
//! restart away.
//!
//! The governing bias throughout: a false "away" is far worse than a slow one.
//! Turning the lights off on someone sitting at home destroys trust in the
//! feature; ten more minutes of lights being on does not. Every ambiguous
//! signal resolves toward "still home".

pub mod actions;
pub mod config;
pub mod db;
pub mod driver;
pub mod models;
pub mod oui;
pub mod probe;
pub mod solar;
pub mod state;
pub mod web;

pub use config::PresenceConfig;
pub use driver::start;
pub use probe::{CycleOutcome, ProbeRegistry, Prober};
pub use state::Presence;
pub use web::{
    get_presence_api, pair_api, pick_api, refresh_api, save_automation_api, sweep_api, unpair_api,
};
