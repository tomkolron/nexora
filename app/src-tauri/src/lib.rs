mod db;
mod oauth;
mod plugins;
mod sync;
mod updater;

use std::sync::Arc;
use tauri::Manager;
#[cfg(desktop)]
use tauri_plugin_deep_link::DeepLinkExt;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // WebKitGTK's DMABUF renderer crashes the window on launch with NVIDIA
    // drivers under Wayland ("Error 71 (Protocol error) dispatching to Wayland
    // display"). Disable it unless the user chose a value themselves. This must
    // run before any thread starts, so it stays the first thing in run().
    #[cfg(target_os = "linux")]
    if std::env::var_os("WEBKIT_DISABLE_DMABUF_RENDERER").is_none() {
        std::env::set_var("WEBKIT_DISABLE_DMABUF_RENDERER", "1");
    }

    let builder = tauri::Builder::default()
        .plugin(
            tauri_plugin_log::Builder::new()
                .level(log::LevelFilter::Info)
                .build(),
        )
        .plugin(tauri_plugin_store::Builder::default().build())
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_nexora_widget::init());

    // The endpoint is set per check (see updater.rs), the public key comes
    // from plugins.updater in tauri.conf.json. Desktop only: that's where an
    // installed bundle can replace itself.
    #[cfg(desktop)]
    let builder = builder.plugin(tauri_plugin_updater::Builder::new().build());

    builder
        .setup(|app| {
            let app_data = app
                .path()
                .app_data_dir()
                .map_err(|e| format!("Could not determine app data directory: {e}"))?;
            std::fs::create_dir_all(&app_data)
                .map_err(|e| format!("Could not create app data directory: {e}"))?;
            let db_path = app_data.join("nexora.db");

            let pool = tauri::async_runtime::block_on(db::open(&db_path))
                .map_err(|e| format!("Database failed to open ({db_path:?}): {e}"))?;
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
            #[cfg(desktop)]
            app.manage(updater::PendingUpdate::default());

            // Tiling compositors (Omarchy/Hyprland, sway, …) draw no title bars,
            // so GTK falls back to its own minimize/close header — out of place
            // next to every other window. Floating desktops keep it so the
            // window can still be moved and closed.
            #[cfg(target_os = "linux")]
            if is_tiling_wm(|k| std::env::var(k).ok()) {
                if let Some(window) = app.get_webview_window("main") {
                    window.set_decorations(false).ok();
                }
            }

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
            plugins::lan::lan_local_ip,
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
            sync::push_dirty,
            sync::get_sync_status,
            db::get_rooms,
            db::get_room_with_components,
            db::get_devices,
            db::get_commands,
            db::get_device_states,
            db::upsert_device_state,
            db::local_upsert_room,
            db::local_reorder_rooms,
            db::local_upsert_component,
            db::local_upsert_device,
            db::local_upsert_command,
            db::local_delete_room,
            db::local_delete_component,
            db::local_delete_device,
            db::local_delete_command,
            // Self-update
            updater::app_update_check,
            updater::app_update_install,
        ])
        .run(tauri::generate_context!())
        .unwrap_or_else(|e| {
            // Last-resort: by the time run() errors, the window may already be gone.
            // Log the error so it appears in system logs / crash reports.
            eprintln!("[nexora] fatal: {e}");
            std::process::exit(1);
        });
}

/// Whether the session runs a tiling window manager, judged from the
/// environment (`env` looks up a variable).
#[cfg(target_os = "linux")]
fn is_tiling_wm(env: impl Fn(&str) -> Option<String>) -> bool {
    const SOCKETS: [&str; 4] = ["HYPRLAND_INSTANCE_SIGNATURE", "SWAYSOCK", "NIRI_SOCKET", "I3SOCK"];
    const DESKTOPS: [&str; 5] = ["hyprland", "sway", "niri", "river", "i3"];
    if SOCKETS.iter().any(|k| env(k).is_some_and(|v| !v.is_empty())) {
        return true;
    }
    env("XDG_CURRENT_DESKTOP").is_some_and(|d| {
        d.split(':')
            .any(|part| DESKTOPS.contains(&part.trim().to_ascii_lowercase().as_str()))
    })
}

#[cfg(all(test, target_os = "linux"))]
mod tests {
    use super::is_tiling_wm;

    fn env<'a>(vars: &'a [(&'a str, &'a str)]) -> impl Fn(&str) -> Option<String> + 'a {
        move |k| vars.iter().find(|(n, _)| *n == k).map(|(_, v)| v.to_string())
    }

    #[test]
    fn detects_tiling_compositors() {
        assert!(is_tiling_wm(env(&[("HYPRLAND_INSTANCE_SIGNATURE", "abc")])));
        assert!(is_tiling_wm(env(&[("XDG_CURRENT_DESKTOP", "Hyprland")])));
        assert!(is_tiling_wm(env(&[("XDG_CURRENT_DESKTOP", "sway:wlroots")])));
    }

    #[test]
    fn keeps_decorations_on_floating_desktops() {
        assert!(!is_tiling_wm(env(&[("XDG_CURRENT_DESKTOP", "GNOME")])));
        assert!(!is_tiling_wm(env(&[("XDG_CURRENT_DESKTOP", "KDE")])));
        assert!(!is_tiling_wm(env(&[("HYPRLAND_INSTANCE_SIGNATURE", "")])));
        assert!(!is_tiling_wm(env(&[])));
    }
}
