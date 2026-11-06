const COMMANDS: &[&str] = &["configure", "clear", "status", "request_pin", "refresh"];

fn main() {
    tauri_plugin::Builder::new(COMMANDS).android_path("android").build();
}
