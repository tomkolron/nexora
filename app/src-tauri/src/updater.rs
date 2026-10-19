//! App self-update.
//!
//! Two ways to get a newer build, chosen per install:
//!
//! - **In-app** (desktop builds that can replace themselves: the Linux AppImage,
//!   and macOS/Windows bundles): the Tauri updater downloads the new bundle,
//!   checks its minisign signature against the public key baked into the build
//!   (`plugins.updater.pubkey`), installs it and restarts. The update manifest
//!   comes from the website's `/releases/updater` route, which serves the
//!   `platforms` section the release pipeline writes into `latest.json`.
//! - **Download** (everything else: the sideloaded Android APK, a `.deb`
//!   install that would need root to upgrade, a build without a public key):
//!   compare against the website's `/releases/latest` manifest and hand the
//!   user the right file to download and install themselves.
//!
//! The frontend only sees [`UpdateStatus`]; which path applies is decided here.

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
#[cfg(desktop)]
use tauri::Emitter;
use tauri::{AppHandle, Manager};

/// How a newer version gets installed.
#[cfg_attr(mobile, allow(dead_code))] // mobile is always `Download`
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum InstallKind {
    /// `app_update_install` downloads, verifies and installs it, then restarts.
    InApp,
    /// The user downloads `download_url` and installs it themselves.
    Download,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateStatus {
    pub current_version: String,
    /// Newest published version, if the check reached the release manifest.
    pub latest_version: Option<String>,
    pub available: bool,
    pub install: InstallKind,
    /// Where to get the update when `install` is `Download`.
    pub download_url: Option<String>,
    pub notes: Option<String>,
}

/// Progress of `app_update_install`, emitted as `app-update://progress`.
#[cfg(desktop)]
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct InstallProgress {
    downloaded: u64,
    total: Option<u64>,
}

/// The update found by the last in-app check, waiting for the user to install it.
#[cfg(desktop)]
#[derive(Default)]
pub struct PendingUpdate(pub tokio::sync::Mutex<Option<tauri_plugin_updater::Update>>);

/// What the website's `/releases/latest` returns: `{ manifestUrl, manifest }`.
#[derive(Debug, Deserialize)]
struct LatestResponse {
    manifest: LatestManifest,
}

#[derive(Debug, Deserialize)]
struct LatestManifest {
    version: String,
    #[serde(default)]
    notes: Option<String>,
    #[serde(default)]
    downloads: HashMap<String, Option<String>>,
}

/// The website the app talks to, derived from the API base
/// (`https://host/api` → `https://host/`). Plain HTTP is only accepted for a
/// local dev server, so a release build never fetches a manifest in the clear.
fn site_from_api_base(api_base: &str) -> Result<url::Url, String> {
    let mut url = url::Url::parse(api_base.trim()).map_err(|e| format!("Bad API URL: {e}"))?;
    let local = matches!(url.host_str(), Some("localhost" | "127.0.0.1"));
    match url.scheme() {
        "https" => {}
        "http" if local => {}
        other => return Err(format!("Refusing to check for updates over {other}://")),
    }
    url.set_path("/");
    url.set_query(None);
    url.set_fragment(None);
    Ok(url)
}

/// Whether `latest` is a newer release than `current`. Unparseable versions
/// never count as newer, so a malformed manifest can't nag forever.
fn is_newer(latest: &str, current: &semver::Version) -> bool {
    semver::Version::parse(latest.trim().trim_start_matches('v')).is_ok_and(|v| v > *current)
}

/// Manifest URLs may be written without a scheme (the R2 public URL is often
/// configured as a bare host); the download page and installer assume https.
fn normalize_download_url(raw: &str) -> Option<String> {
    let raw = raw.trim();
    if raw.is_empty() {
        return None;
    }
    let with_scheme = if raw.contains("://") {
        raw.to_string()
    } else {
        format!("https://{raw}")
    };
    let url = url::Url::parse(&with_scheme).ok()?;
    matches!(url.scheme(), "https" | "http").then(|| url.to_string())
}

/// Which `latest.json` download fits this install, or the download page when
/// none does (an OS or format the release has no build for).
fn pick_download(
    downloads: &HashMap<String, Option<String>>,
    os: &str,
    appimage: bool,
    site: &url::Url,
) -> String {
    let key = match os {
        "android" => Some("android-arm64"),
        "linux" if appimage => Some("linux-x86_64-appimage"),
        "linux" => Some("linux-x86_64-deb"),
        "macos" => Some("macos-universal"),
        "windows" => Some("windows-x64-setup"),
        _ => None,
    };
    key.and_then(|k| downloads.get(k))
        .and_then(|v| v.as_deref())
        .and_then(normalize_download_url)
        .unwrap_or_else(|| {
            site.join("download")
                .map(|u| u.to_string())
                .unwrap_or_default()
        })
}

/// The updater's public key from `tauri.conf.json`. Empty in builds made
/// without one (local `tauri build`), which then fall back to `Download`.
#[cfg(desktop)]
fn updater_pubkey(app: &AppHandle) -> String {
    app.config()
        .plugins
        .0
        .get("updater")
        .and_then(|c| c.get("pubkey"))
        .and_then(|k| k.as_str())
        .unwrap_or_default()
        .trim()
        .to_string()
}

/// Whether this install can replace itself. On Linux only the AppImage can:
/// the updater swaps the file `$APPIMAGE` points at, while a `.deb` would
/// need root.
#[cfg(desktop)]
fn can_install_in_app(app: &AppHandle) -> bool {
    if updater_pubkey(app).is_empty() {
        return false;
    }
    !cfg!(target_os = "linux") || running_as_appimage()
}

/// The AppImage runtime sets `$APPIMAGE` to the file it was started from.
fn running_as_appimage() -> bool {
    cfg!(target_os = "linux") && std::env::var_os("APPIMAGE").is_some_and(|p| !p.is_empty())
}

/// Check the website's release manifest and point at the file to download.
async fn check_download(app: &AppHandle, site: &url::Url) -> Result<UpdateStatus, String> {
    let current = app.package_info().version.clone();
    let url = site.join("releases/latest").map_err(|e| e.to_string())?;
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(15))
        .build()
        .map_err(|e| e.to_string())?;
    let res = client
        .get(url)
        .header("Cache-Control", "no-cache")
        .send()
        .await
        .map_err(|e| format!("Could not reach the update server: {e}"))?;
    if !res.status().is_success() {
        return Err(format!("Update server returned {}", res.status()));
    }
    let latest: LatestResponse = res
        .json()
        .await
        .map_err(|e| format!("Unreadable release manifest: {e}"))?;
    let manifest = latest.manifest;
    let available = is_newer(&manifest.version, &current);
    let download_url = available.then(|| {
        pick_download(
            &manifest.downloads,
            std::env::consts::OS,
            running_as_appimage(),
            site,
        )
    });
    Ok(UpdateStatus {
        current_version: current.to_string(),
        latest_version: Some(manifest.version.trim_start_matches('v').to_string()),
        available,
        install: InstallKind::Download,
        download_url,
        notes: manifest.notes.filter(|n| !n.trim().is_empty()),
    })
}

/// Ask the Tauri updater; keeps the update it finds for `app_update_install`.
#[cfg(desktop)]
async fn check_in_app(app: &AppHandle, site: &url::Url) -> Result<UpdateStatus, String> {
    use tauri_plugin_updater::UpdaterExt;

    let endpoint = site.join("releases/updater").map_err(|e| e.to_string())?;
    let updater = app
        .updater_builder()
        .endpoints(vec![endpoint])
        .map_err(|e| e.to_string())?
        .timeout(std::time::Duration::from_secs(30))
        .build()
        .map_err(|e| e.to_string())?;
    let update = updater.check().await.map_err(|e| e.to_string())?;
    let current = app.package_info().version.to_string();
    let status = UpdateStatus {
        latest_version: Some(
            update
                .as_ref()
                .map(|u| u.version.clone())
                .unwrap_or_else(|| current.clone()),
        ),
        current_version: current,
        available: update.is_some(),
        install: InstallKind::InApp,
        download_url: None,
        notes: update
            .as_ref()
            .and_then(|u| u.body.clone())
            .filter(|n| !n.trim().is_empty()),
    };
    *app.state::<PendingUpdate>().0.lock().await = update;
    Ok(status)
}

/// Check for a newer release. `api_base` is the app's API URL; the release
/// manifests live on the same site.
#[tauri::command]
pub async fn app_update_check(app: AppHandle, api_base: String) -> Result<UpdateStatus, String> {
    let site = site_from_api_base(&api_base)?;

    #[cfg(desktop)]
    if can_install_in_app(&app) {
        match check_in_app(&app, &site).await {
            Ok(status) if status.available => return Ok(status),
            // No signed bundle is newer. The manifest below still catches a
            // release published without signatures, offered as a download.
            Ok(_) => {}
            // e.g. no bundle for this platform, or a site that predates
            // /releases/updater: still tell the user what's new.
            Err(e) => log::warn!("[updater] in-app check failed, falling back to download: {e}"),
        }
    }

    check_download(&app, &site).await
}

/// Download, verify and install the update found by the last check, then
/// restart into it. Emits `app-update://progress` while downloading.
#[tauri::command]
pub async fn app_update_install(app: AppHandle) -> Result<(), String> {
    #[cfg(desktop)]
    {
        let update = app
            .state::<PendingUpdate>()
            .0
            .lock()
            .await
            .take()
            .ok_or("No update to install; check for updates first")?;
        let mut downloaded: u64 = 0;
        let progress_app = app.clone();
        let result = update
            .download_and_install(
                move |chunk, total| {
                    downloaded += chunk as u64;
                    let _ = progress_app.emit(
                        "app-update://progress",
                        InstallProgress { downloaded, total },
                    );
                },
                || log::info!("[updater] download finished, installing"),
            )
            .await;
        if let Err(e) = result {
            log::error!("[updater] install failed: {e}");
            return Err(format!("Update failed: {e}"));
        }
        log::info!("[updater] installed {}, restarting", update.version);
        app.restart();
    }

    #[cfg(mobile)]
    {
        let _ = app;
        Err("In-app updates are not supported on this platform".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn v(s: &str) -> semver::Version {
        semver::Version::parse(s).unwrap()
    }

    #[test]
    fn site_is_the_api_origin() {
        let site = site_from_api_base("https://mqtt.trackbudget.app/api").unwrap();
        assert_eq!(site.as_str(), "https://mqtt.trackbudget.app/");
        let local = site_from_api_base("http://localhost:8080/api/").unwrap();
        assert_eq!(local.as_str(), "http://localhost:8080/");
    }

    #[test]
    fn plain_http_is_only_for_local_dev() {
        assert!(site_from_api_base("http://example.com/api").is_err());
        assert!(site_from_api_base("ftp://example.com/api").is_err());
        assert!(site_from_api_base("not a url").is_err());
    }

    #[test]
    fn newer_compares_semver_not_strings() {
        assert!(is_newer("0.10.0", &v("0.9.0")));
        assert!(is_newer("v1.0.0", &v("0.9.9")));
        assert!(!is_newer("1.0.0", &v("1.0.0")));
        assert!(!is_newer("0.9.0", &v("1.0.0")));
        assert!(!is_newer("garbage", &v("0.1.0")));
        assert!(!is_newer("", &v("0.1.0")));
    }

    #[test]
    fn download_urls_get_a_scheme() {
        assert_eq!(
            normalize_download_url("releases.example.com/v1/a.apk").as_deref(),
            Some("https://releases.example.com/v1/a.apk")
        );
        assert_eq!(
            normalize_download_url("https://r.example.com/a.deb").as_deref(),
            Some("https://r.example.com/a.deb")
        );
        assert_eq!(normalize_download_url("  "), None);
        assert_eq!(normalize_download_url("javascript://alert(1)"), None);
    }

    #[test]
    fn reads_the_sites_latest_response() {
        // Shape served by the website's /releases/latest (bare-host URLs included).
        let body = r#"{"manifestUrl":"https://store.example/releases/latest.json","manifest":{
            "version":"1.0.11","publishedAt":"2026-10-19T00:35:50Z",
            "downloads":{"macos-universal":null,
              "android-arm64":"store.example/releases/v1.0.11/nexora-1.0.11-android-arm64.apk"},
            "platforms":{"linux-x86_64":{"url":"https://store.example/a","signature":"c2ln"}}}}"#;
        let latest: LatestResponse = serde_json::from_str(body).unwrap();
        assert_eq!(latest.manifest.version, "1.0.11");
        assert!(latest.manifest.notes.is_none());
        let site = url::Url::parse("https://site.example/").unwrap();
        assert_eq!(
            pick_download(&latest.manifest.downloads, "android", false, &site),
            "https://store.example/releases/v1.0.11/nexora-1.0.11-android-arm64.apk"
        );
    }

    #[test]
    fn picks_the_file_for_this_install() {
        let site = url::Url::parse("https://site.example/").unwrap();
        let downloads: HashMap<String, Option<String>> = [
            ("android-arm64", Some("r.example/n.apk")),
            (
                "linux-x86_64-appimage",
                Some("https://r.example/n.AppImage"),
            ),
            ("linux-x86_64-deb", Some("https://r.example/n.deb")),
            ("macos-universal", None),
        ]
        .into_iter()
        .map(|(k, v)| (k.to_string(), v.map(str::to_string)))
        .collect();

        assert_eq!(
            pick_download(&downloads, "android", false, &site),
            "https://r.example/n.apk"
        );
        assert_eq!(
            pick_download(&downloads, "linux", true, &site),
            "https://r.example/n.AppImage"
        );
        assert_eq!(
            pick_download(&downloads, "linux", false, &site),
            "https://r.example/n.deb"
        );
        // No macOS build in this release, and no Windows key at all.
        assert_eq!(
            pick_download(&downloads, "macos", false, &site),
            "https://site.example/download"
        );
        assert_eq!(
            pick_download(&downloads, "windows", false, &site),
            "https://site.example/download"
        );
    }
}
