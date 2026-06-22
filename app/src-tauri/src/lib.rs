mod db;
mod oauth;
mod plugins;
mod sync;

use std::sync::Arc;
use tauri::Manager;
use tauri_plugin_deep_link::DeepLinkExt;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_store::Builder::default().build())
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_deep_link::init())
        .setup(|app| {
            let app_data = app.path().app_data_dir().expect("app data dir");
            std::fs::create_dir_all(&app_data).ok();
            let db_path = app_data.join("nexora.db");

            let pool = tauri::async_runtime::block_on(db::open(&db_path))
                .expect("DB open failed");
            let pool = Arc::new(pool);

            // Register the custom URL scheme so the OS delivers deep links in dev mode.
            #[cfg(desktop)]
            app.deep_link().register("com.nexora.app").ok();

            app.manage(plugins::mqtt::MqttState::default());
            app.manage(plugins::lan::LanState::default());
            #[cfg(not(any(target_os = "android", target_os = "ios")))]
            app.manage(plugins::ble::BleState::default());
            app.manage(sync::SyncState::default());
            app.manage(db::DbPool(pool));

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            // MQTT
            plugins::mqtt::mqtt_connect,
            plugins::mqtt::mqtt_publish,
            plugins::mqtt::mqtt_disconnect,
            // LAN
            plugins::lan::lan_start_discovery,
            plugins::lan::lan_stop_discovery,
            plugins::lan::lan_send_command,
            plugins::lan::lan_ping,
            // BLE (desktop only — cfg applied in the module)
            #[cfg(not(any(target_os = "android", target_os = "ios")))]
            plugins::ble::ble_scan,
            #[cfg(not(any(target_os = "android", target_os = "ios")))]
            plugins::ble::ble_connect,
            #[cfg(not(any(target_os = "android", target_os = "ios")))]
            plugins::ble::ble_write_char,
            #[cfg(not(any(target_os = "android", target_os = "ios")))]
            plugins::ble::ble_disconnect,
            // OAuth local callback
            oauth::start_oauth_and_open,
            // Sync + local DB reads
            sync::sync_now,
            sync::get_sync_status,
            db::get_rooms,
            db::get_room_with_components,
            db::get_devices,
            db::get_commands,
            db::get_device_states,
            db::upsert_device_state,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
