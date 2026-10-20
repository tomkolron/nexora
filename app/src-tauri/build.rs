fn main() {
    // When this binary was built: updater.rs refuses update bundles signed
    // before it (an older release offered as a newer one).
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    println!("cargo:rustc-env=NEXORA_BUILT_AT={now}");
    tauri_build::build()
}
