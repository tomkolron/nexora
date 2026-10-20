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

/// API the app is built against: the same `NEXT_PUBLIC_API_URL` its web UI
/// is compiled with (set in the CI release jobs). Baked in here rather than
/// passed from the webview, so a script in the page can't redirect updates.
const BUILD_API_URL: Option<&str> = option_env!("NEXT_PUBLIC_API_URL");
const DEFAULT_API_URL: &str = "https://mqtt.trackbudget.app/api";

/// When this binary was compiled (Unix seconds, from build.rs).
const BUILT_AT: Option<&str> = option_env!("NEXORA_BUILT_AT");

fn update_site() -> Result<url::Url, String> {
    site_from_api_base(
        BUILD_API_URL
            .filter(|u| !u.trim().is_empty())
            .unwrap_or(DEFAULT_API_URL),
    )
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
/// Plain http is refused: the user installs what this downloads.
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
    (url.scheme() == "https").then(|| url.to_string())
}

/// Which `latest.json` download fits this install, or the download page when
/// none does (an OS or format the release has no build for).
///
/// An AppImage always gets the page: a bare AppImage saved by the browser
/// isn't executable and doesn't replace the installed copy the launcher runs,
/// while the page leads with the `install.sh` one-liner, which does.
fn pick_download(
    downloads: &HashMap<String, Option<String>>,
    os: &str,
    appimage: bool,
    site: &url::Url,
) -> String {
    let key = match os {
        "android" => Some("android-arm64"),
        "linux" if appimage => None,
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

/// Checks the minisign trusted comment of an update's signature, which the
/// signature covers, so the manifest can't pair a newer `version` with an
/// older genuinely-signed bundle (a downgrade):
///
/// - the bundle must have been signed after this binary was built, and
/// - when the signed file name carries a version (`Nexora_1.2.0_amd64.AppImage`),
///   it must be the announced one. (The macOS `Nexora.app.tar.gz` has none.)
///
/// `signature` is the base64 `.sig` file, as in the manifest. This only reads
/// the comment; it is authenticated when the plugin verifies the download
/// against the public key, before anything is installed, so a forged comment
/// gets past here only to have the install refused.
fn check_signed_release(
    signature: &str,
    version: &str,
    built_at: Option<u64>,
) -> Result<(), String> {
    use base64::Engine;
    let decoded = base64::engine::general_purpose::STANDARD
        .decode(signature.trim())
        .map_err(|_| "Update signature is not valid base64".to_string())?;
    let text =
        String::from_utf8(decoded).map_err(|_| "Update signature is not text".to_string())?;
    // Decode by position, exactly as the plugin does before it verifies the
    // global signature over this same trusted comment (line 3) prior to
    // installing. Any other line, e.g. the unsigned "untrusted comment" on
    // line 1, could say anything.
    let parsed = minisign_verify::Signature::decode(&text)
        .map_err(|e| format!("Unreadable update signature: {e}"))?;
    let comment = parsed.trusted_comment();
    let field = |key: &str| {
        comment
            .split('\t')
            .find_map(|part| part.trim().strip_prefix(key))
            .map(str::trim)
    };

    if let Some(built_at) = built_at {
        let signed_at: u64 = field("timestamp:")
            .and_then(|t| t.parse().ok())
            .ok_or("Update signature has no timestamp")?;
        if signed_at < built_at {
            return Err(format!(
                "Update {version} was signed before this build; refusing a possible downgrade"
            ));
        }
    }

    let file = field("file:").unwrap_or_default();
    let versions: Vec<semver::Version> = file
        .split('_')
        .filter_map(|part| semver::Version::parse(part.trim_start_matches('v')).ok())
        .collect();
    let announced = semver::Version::parse(version.trim_start_matches('v'))
        .map_err(|_| format!("Bad update version {version}"))?;
    if !versions.is_empty() && !versions.contains(&announced) {
        return Err(format!(
            "Update claims version {version} but its signature is for {file}; refusing it"
        ));
    }
    Ok(())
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
    if let Some(u) = &update {
        let built_at = BUILT_AT.and_then(|t| t.parse().ok());
        check_signed_release(&u.signature, &u.version, built_at)?;
    }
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

/// Check for a newer release on the site the app was built against.
#[tauri::command]
pub async fn app_update_check(app: AppHandle) -> Result<UpdateStatus, String> {
    let site = update_site()?;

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
        assert_eq!(normalize_download_url("http://r.example.com/a.deb"), None);
        assert_eq!(normalize_download_url("  "), None);
        assert_eq!(normalize_download_url("javascript://alert(1)"), None);
    }

    use base64::Engine;
    const B64: base64::engine::GeneralPurpose = base64::engine::general_purpose::STANDARD;

    /// A real `.sig` from `tauri build` with a throwaway key
    /// (file Nexora_9.9.9_amd64.deb, signed at 1792427996).
    const REAL_SIG: &str = "dW50cnVzdGVkIGNvbW1lbnQ6IHNpZ25hdHVyZSBmcm9tIHRhdXJpIHNlY3JldCBrZXkKUlVUVlF2STMyU2tRdUpYVlhQV2xlbEs0WndzTXFwaHdCVEFOaGtMWkVOWk1XQlRoYUtlRmpXR3ZEenBSZjRpVGoyZ0IxUnFwVGNKRW5HeU5JUjVzZmQ0OG9qQVN1Yk5nQmdVPQp0cnVzdGVkIGNvbW1lbnQ6IHRpbWVzdGFtcDoxNzkyNDI3OTk2CWZpbGU6TmV4b3JhXzkuOS45X2FtZDY0LmRlYgppejNENzZCeG9XV3F5blV0b3ZxMmxZWENuc1YzVFFqOCtuUk1tZEV4cGtVRGtpaUlRK1FaeTdnMTFVbm9QeHl5a1RmMko3bXcrRGdFb3RYbkM3eXNCQT09Cg==";

    /// A structurally valid minisign signature carrying `trusted`.
    fn sig(trusted: &str) -> String {
        let mut bin1 = vec![0x45, 0x44]; // "ED": prehashed Ed25519
        bin1.extend([7u8; 72]);
        let text = format!(
            "untrusted comment: signature from tauri secret key\n{}\ntrusted comment: {trusted}\n{}\n",
            B64.encode(&bin1),
            B64.encode([9u8; 64]),
        );
        B64.encode(text)
    }

    #[test]
    fn reads_a_real_tauri_signature() {
        assert!(check_signed_release(REAL_SIG, "9.9.9", Some(1792427000)).is_ok());
        assert!(check_signed_release(REAL_SIG, "10.0.0", None).is_err());
        assert!(check_signed_release(REAL_SIG, "9.9.9", Some(1792428000)).is_err());
    }

    #[test]
    fn ignores_a_trusted_comment_forged_into_the_unsigned_line() {
        // An old release's real .sig, with line 1 (not covered by the
        // signature) rewritten to look like a newer release's trusted comment.
        let text = String::from_utf8(B64.decode(REAL_SIG).unwrap()).unwrap();
        let (_, rest) = text.split_once('\n').unwrap();
        let forged = B64.encode(format!(
            "trusted comment: timestamp:9999999999\tfile:Nexora_99.0.0_amd64.AppImage\n{rest}"
        ));
        assert!(check_signed_release(&forged, "99.0.0", Some(1792428000)).is_err());
    }

    #[test]
    fn accepts_a_bundle_signed_for_the_announced_version() {
        let s = sig("timestamp:2000\tfile:Nexora_1.2.0_amd64.AppImage");
        assert!(check_signed_release(&s, "1.2.0", Some(1000)).is_ok());
        assert!(check_signed_release(&s, "v1.2.0", None).is_ok());
        // No version in the name (macOS): the timestamp still applies.
        let mac = sig("timestamp:2000\tfile:Nexora.app.tar.gz");
        assert!(check_signed_release(&mac, "1.2.0", Some(1000)).is_ok());
    }

    #[test]
    fn refuses_an_old_bundle_announced_as_new() {
        let old = sig("timestamp:2000\tfile:Nexora_1.0.0_amd64.AppImage");
        assert!(check_signed_release(&old, "99.0.0", Some(1000)).is_err());
        let mac = sig("timestamp:500\tfile:Nexora.app.tar.gz");
        assert!(check_signed_release(&mac, "99.0.0", Some(1000)).is_err());
    }

    #[test]
    fn refuses_unreadable_signatures() {
        assert!(check_signed_release("!!!", "1.0.0", None).is_err());
        let no_comment = B64.encode("untrusted comment: x\nabc\n");
        assert!(check_signed_release(&no_comment, "1.0.0", None).is_err());
        let no_time = sig("file:Nexora_1.0.0_amd64.AppImage");
        assert!(check_signed_release(&no_time, "1.0.0", Some(1000)).is_err());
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
        // The AppImage is re-installed with install.sh from the download page.
        assert_eq!(
            pick_download(&downloads, "linux", true, &site),
            "https://site.example/download"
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
