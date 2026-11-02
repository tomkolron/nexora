//! Secrets mounted as files (Docker Compose `secrets:`, at /run/secrets/*).
//!
//! The compose files pass each secret's path as `NAME_FILE` instead of its
//! value as `NAME`, which keeps the value out of `docker inspect`, the
//! container's environment and `docker compose config`. The rest of the
//! backend keeps reading `std::env::var("NAME")`: this copies each file into
//! its variable once, at startup.

/// For each `NAME_FILE` set while `NAME` isn't, set `NAME` to the file's
/// contents (without the trailing newline). A missing or empty file leaves
/// `NAME` unset (Compose mounts no file for an empty secret), so a required
/// secret still fails loudly where it's read.
///
/// Call before any other thread starts: setting variables isn't thread-safe.
pub fn load_from_files() {
    let pairs: Vec<(String, String)> = std::env::vars()
        .filter_map(|(key, path)| Some((key.strip_suffix("_FILE")?.to_string(), path)))
        .filter(|(name, _)| !name.is_empty() && std::env::var_os(name).is_none())
        .collect();
    for (name, path) in pairs {
        match std::fs::read_to_string(&path) {
            Ok(value) => {
                let value = value.trim_end_matches(['\r', '\n']);
                if !value.is_empty() {
                    // SAFETY: called from main before the runtime starts any threads.
                    unsafe { std::env::set_var(&name, value) };
                }
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => eprintln!("{name}_FILE: can't read {path}: {e}"),
        }
    }
}
