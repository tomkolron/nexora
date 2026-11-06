//! The Android home-screen widget (see android/). The app hands it the lights
//! to show, the session to reach the cloud with, and what it needs to talk to
//! devices over the LAN; the widget runs on its own after that, even while
//! the app is closed. Elsewhere these commands do nothing.

use tauri::{
    plugin::{Builder, TauriPlugin},
    AppHandle, Runtime,
};
#[cfg(target_os = "android")]
use tauri::Manager;

#[cfg(target_os = "android")]
struct Widget<R: Runtime>(tauri::plugin::PluginHandle<R>);

#[cfg(target_os = "android")]
fn call<R: Runtime>(app: &AppHandle<R>, command: &str, args: serde_json::Value) -> Result<serde_json::Value, String> {
    app.state::<Widget<R>>()
        .0
        .run_mobile_plugin::<serde_json::Value>(command, args)
        .map_err(|e| e.to_string())
}

#[cfg(not(target_os = "android"))]
fn call<R: Runtime>(_app: &AppHandle<R>, command: &str, _args: serde_json::Value) -> Result<serde_json::Value, String> {
    Ok(match command {
        "status" => serde_json::json!({ "placed": false, "canPin": false }),
        _ => serde_json::Value::Null,
    })
}

fn run<R: Runtime>(app: &AppHandle<R>, command: &str, args: serde_json::Value) -> Result<(), String> {
    call(app, command, args).map(|_| ())
}

/// Replaces what the widget knows: `{ apiUrl, token, homeId, lanSecret, lanKeys,
/// lights: [{ id, name, room }], endpoints: { deviceId: { ip, port } } }`.
/// Fields left out keep their stored value, so the app can send just the
/// part that changed.
#[tauri::command]
async fn configure<R: Runtime>(app: AppHandle<R>, config: serde_json::Value) -> Result<(), String> {
    run(&app, "configure", config)
}

/// Forgets the session and LAN secret (sign-out); the widget asks to sign in.
#[tauri::command]
async fn clear<R: Runtime>(app: AppHandle<R>) -> Result<(), String> {
    run(&app, "clear", serde_json::json!({}))
}

/// `{ placed, canPin }`: whether a widget is on the home screen already, and
/// whether the launcher can place one when asked (Android 8+, most launchers).
#[tauri::command]
async fn status<R: Runtime>(app: AppHandle<R>) -> Result<serde_json::Value, String> {
    call(&app, "status", serde_json::json!({}))
}

/// Shows the launcher's "add to home screen" dialog for the widget.
/// `{ requested }` is false when the launcher can't.
#[tauri::command]
async fn request_pin<R: Runtime>(app: AppHandle<R>) -> Result<serde_json::Value, String> {
    call(&app, "requestPin", serde_json::json!({}))
}

/// Has the widget re-read its lights from the cloud after `delay_ms`: the app
/// calls it when it goes to the background, so a light switched in the app
/// shows its new state on the widget. (The delay lets the device report the
/// change to the server first.)
#[tauri::command]
async fn refresh<R: Runtime>(app: AppHandle<R>, delay_ms: Option<u64>) -> Result<(), String> {
    run(&app, "refresh", serde_json::json!({ "delayMs": delay_ms.unwrap_or(0) }))
}

pub fn init<R: Runtime>() -> TauriPlugin<R> {
    Builder::new("nexora-widget")
        .invoke_handler(tauri::generate_handler![configure, clear, status, request_pin, refresh])
        .setup(|_app, _api| {
            #[cfg(target_os = "android")]
            {
                let handle = _api.register_android_plugin("com.nexora.widget", "WidgetPlugin")?;
                _app.manage(Widget(handle));
            }
            Ok(())
        })
        .build()
}
