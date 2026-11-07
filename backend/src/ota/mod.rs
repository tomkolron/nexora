pub mod auto;
pub mod boards;
pub mod cleanup;
pub mod db;
pub mod models;
pub mod release;
pub mod rollouts;
pub mod settings;
pub mod signing;
pub mod state;
pub mod web;


pub use web::{
    boards_api, build_firmware_api, download_firmware_api, get_board_api, ota_status_api, set_board_api,
    trigger_ota_api, upload_firmware_api,
};
