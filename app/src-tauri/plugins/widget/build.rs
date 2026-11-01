const COMMANDS: &[&str] = &["configure", "clear", "status", "request_pin"];

fn main() {
    tauri_plugin::Builder::new(COMMANDS).android_path("android").build();
}
