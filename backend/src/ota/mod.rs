pub mod auto;
pub mod boards;
pub mod cleanup;
pub mod db;
pub mod models;
pub mod regions;
pub mod release;
pub mod settings;
pub mod sketch;
pub mod state;
pub mod web;
pub mod workspace;

pub use web::{
    boards_api, build_firmware_api, download_firmware_api, get_sketch_api, merge_preview_api,
    ota_status_api, save_sketch_api, sketch_settings_api, trigger_ota_api, upload_firmware_api,
};
