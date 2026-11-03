//! Wi-Fi Easy Connect (DPP) from the Android app (see android/): opens
//! Android's "Share Wi-Fi with this device" sheet for a Nexora device's DPP
//! URI, so it gets the phone's Wi-Fi without anyone typing a password.
//! Bluetooth itself goes through tauri-plugin-blec. Elsewhere `supported` is
//! false and `share` fails.

use tauri::{
    plugin::{Builder, TauriPlugin},
    AppHandle, Runtime,
};
#[cfg(target_os = "android")]
use tauri::Manager;

#[cfg(target_os = "android")]
struct EasyConnect<R: Runtime>(tauri::plugin::PluginHandle<R>);

#[cfg(target_os = "android")]
async fn call<R: Runtime>(app: AppHandle<R>, command: &'static str, args: serde_json::Value) -> Result<serde_json::Value, String> {
    // `share` waits for the person to finish with Android's sheet: off the
    // async runtime's threads.
    tauri::async_runtime::spawn_blocking(move || {
        app.state::<EasyConnect<R>>()
            .0
            .run_mobile_plugin::<serde_json::Value>(command, args)
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(not(target_os = "android"))]
async fn call<R: Runtime>(_app: AppHandle<R>, command: &'static str, _args: serde_json::Value) -> Result<serde_json::Value, String> {
    match command {
        "supported" => Ok(serde_json::json!({ "supported": false, "reason": null })),
        _ => Err("Wi-Fi Easy Connect needs the Android app".into()),
    }
}

/// `{ supported, reason }`: whether this phone can share its Wi-Fi through
/// Easy Connect (Android 10+, and a Wi-Fi chip that does it); `reason` says
/// why not on Android, null elsewhere.
#[tauri::command]
async fn supported<R: Runtime>(app: AppHandle<R>) -> Result<serde_json::Value, String> {
    call(app, "supported", serde_json::json!({})).await
}

/// Opens the "Share Wi-Fi" sheet for `uri` (`DPP:…`). `{ ok, error }`: `ok`
/// once Android has handed the device a network; `error` is why it couldn't
/// (null when the person closed the sheet).
#[tauri::command]
async fn share<R: Runtime>(app: AppHandle<R>, uri: String) -> Result<serde_json::Value, String> {
    call(app, "share", serde_json::json!({ "uri": uri })).await
}

pub fn init<R: Runtime>() -> TauriPlugin<R> {
    Builder::new("nexora-easyconnect")
        .invoke_handler(tauri::generate_handler![supported, share])
        .setup(|_app, _api| {
            #[cfg(target_os = "android")]
            {
                let handle = _api.register_android_plugin("com.nexora.easyconnect", "EasyConnectPlugin")?;
                _app.manage(EasyConnect(handle));
            }
            Ok(())
        })
        .build()
}
