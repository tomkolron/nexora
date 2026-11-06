//! Server-side automations: light timers (one-shot and weekly) and presence
//! rules driven by phones joining / leaving the home Wi-Fi. See
//! docs/automations.md for the design and its limits.

pub mod db;
pub mod engine;
pub mod execute;
pub mod models;
pub mod presence;
pub mod schedule;
pub mod sun;
pub mod web;

pub use web::{
    create_automation_api, create_person_api, delete_automation_api, delete_person_api,
    get_settings_api, list_automations_api, list_neighbors_api, list_people_api, locate_api, put_settings_api,
    run_automation_api, set_automation_enabled_api, this_phone_api, update_automation_api, update_person_api,
};
