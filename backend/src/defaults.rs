//! Production hosts the backend falls back to when its environment doesn't
//! say otherwise. Production relies on these (its compose file sets none of
//! them), so they live in one place: a rebrand or a new environment changes
//! them here, and startup logs which ones are in effect.

/// Broker host compiled into device firmware (`NEXORA_DEVICE_BROKER`).
pub const DEVICE_BROKER: &str = "iot.trackbudget.app";
/// Broker URL handed to native apps (`NEXORA_MQTT_URL`).
pub const MQTT_URL: &str = "mqtts://iot.trackbudget.app:8883";
/// Where the Android sign-in intent falls back to without the app installed.
pub const SITE_URL: &str = "https://mqtt.trackbudget.app";

/// Log each setting that is falling back to a production default, so a dev
/// or staging environment that forgot one doesn't silently talk to production.
pub fn log_fallbacks() {
    for (var, default) in [("NEXORA_DEVICE_BROKER", DEVICE_BROKER), ("NEXORA_MQTT_URL", MQTT_URL)] {
        if std::env::var(var).is_err() {
            log::info!("{var} not set: using the production default {default}");
        }
    }
}
