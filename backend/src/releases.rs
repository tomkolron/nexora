//! The desktop/mobile release manifest, as the site serves it.
//!
//! `release:publish` (CI) writes `latest.json` to the release bucket; these two
//! routes read it on every request so installed apps never depend on where
//! the bucket lives (docs/app-updates.md):
//!
//! - `GET /releases/latest` → `{ manifestUrl, manifest }`: the download page,
//!   `install.sh` and the app's "Download" update path.
//! - `GET /releases/updater` → the Tauri updater's static JSON format, or 204
//!   when the release has no signed bundles (app/src-tauri/src/updater.rs).
//!
//! nginx sends `/releases/latest` and `/releases/updater` here; they used to be
//! Next.js route handlers, and their status codes, bodies and caching are kept.

use std::time::Duration;

use actix_web::{HttpResponse, http::StatusCode, web};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use url::Url;

/// A manifest is a few kilobytes; anything far bigger isn't one.
const MAX_MANIFEST_BYTES: usize = 1024 * 1024;

/// Where the manifest is configured to live, read once at startup.
#[derive(Clone, Debug, Default)]
pub struct ReleaseSource {
    /// `RELEASES_MANIFEST_URL`, as set (shown when it doesn't parse).
    pub configured: Option<String>,
    /// `NEXT_PUBLIC_RELEASES_MANIFEST_URL`, the old name, used as a fallback.
    pub configured_public: Option<String>,
}

impl ReleaseSource {
    pub fn from_env() -> Self {
        Self {
            configured: std::env::var("RELEASES_MANIFEST_URL").ok(),
            configured_public: std::env::var("NEXT_PUBLIC_RELEASES_MANIFEST_URL").ok(),
        }
    }

    /// Like the old `process.env.A ?? process.env.B`: the first variable that
    /// is set wins, even if it doesn't parse.
    fn manifest_url(&self) -> Option<Url> {
        normalize(self.configured.as_deref().or(self.configured_public.as_deref()))
    }
}

/// Registers both routes, reading the manifest URL from the environment.
pub fn configure(cfg: &mut web::ServiceConfig) {
    configure_with(cfg, ReleaseSource::from_env());
}

pub fn configure_with(cfg: &mut web::ServiceConfig, source: ReleaseSource) {
    cfg.app_data(web::Data::new(source))
        .route("/releases/latest", web::get().to(latest_api))
        .route("/releases/updater", web::get().to(updater_api));
}

fn normalize(value: Option<&str>) -> Option<Url> {
    let value = value?;
    if value.is_empty() {
        return None;
    }
    Url::parse(value).ok()
}

/// `?manifest=` (the download page passes its own through, to preview a
/// release) wins over the configured URL. Only https: the server fetches it,
/// and it must not be a way to read services on the internal network.
fn resolve_manifest_url(source: &ReleaseSource, override_url: Option<&str>) -> Option<Url> {
    normalize(override_url)
        .filter(|u| u.scheme() == "https")
        .or_else(|| source.manifest_url())
}

#[derive(Deserialize)]
pub struct LatestQuery {
    manifest: Option<String>,
}

fn error(status: StatusCode, message: impl Into<String>) -> HttpResponse {
    HttpResponse::build(status).json(json!({ "error": message.into() }))
}

/// Why the manifest couldn't be read.
enum FetchError {
    /// The bucket answered with this (non-2xx) status.
    Status(u16),
    /// No usable answer at all (unreachable, timed out, not JSON, too big).
    Failed(String),
}

fn http_client() -> &'static reqwest::Client {
    static CLIENT: std::sync::OnceLock<reqwest::Client> = std::sync::OnceLock::new();
    CLIENT.get_or_init(|| {
        reqwest::Client::builder()
            .timeout(Duration::from_secs(15))
            // A redirect may not take an https request somewhere plain.
            .redirect(reqwest::redirect::Policy::custom(|attempt| {
                let downgrade = attempt.previous().first().is_some_and(|u| u.scheme() == "https")
                    && attempt.url().scheme() != "https";
                if downgrade || attempt.previous().len() >= 10 {
                    attempt.stop()
                } else {
                    attempt.follow()
                }
            }))
            .build()
            .expect("reqwest client")
    })
}

async fn fetch_manifest(url: &Url) -> Result<Value, FetchError> {
    let mut res = http_client()
        .get(url.clone())
        .header("Cache-Control", "no-cache")
        .send()
        .await
        .map_err(|e| FetchError::Failed(format!("Failed to fetch manifest: {e}")))?;
    let status = res.status();
    if status.is_redirection() {
        // Only a redirect the client refused to follow (to plain http) ends here.
        return Err(FetchError::Failed("Manifest redirected to a non-https URL".into()));
    }
    if !status.is_success() {
        return Err(FetchError::Status(status.as_u16()));
    }
    let mut body = Vec::new();
    while let Some(chunk) = res
        .chunk()
        .await
        .map_err(|e| FetchError::Failed(format!("Failed to fetch manifest: {e}")))?
    {
        if body.len() + chunk.len() > MAX_MANIFEST_BYTES {
            return Err(FetchError::Failed("Manifest is too large".into()));
        }
        body.extend_from_slice(&chunk);
    }
    serde_json::from_slice(&body).map_err(|e| FetchError::Failed(format!("Manifest is not valid JSON: {e}")))
}

/// `GET /releases/latest[?manifest=<https url>]`
pub async fn latest_api(source: web::Data<ReleaseSource>, query: web::Query<LatestQuery>) -> HttpResponse {
    let Some(manifest_url) = resolve_manifest_url(&source, query.manifest.as_deref()) else {
        return HttpResponse::InternalServerError().json(json!({
            "error": "Manifest URL not configured",
            "received": {
                "RELEASES_MANIFEST_URL": source.configured,
                "NEXT_PUBLIC_RELEASES_MANIFEST_URL": source.configured_public,
            },
        }));
    };

    match fetch_manifest(&manifest_url).await {
        Ok(manifest) => HttpResponse::Ok().json(json!({
            "manifestUrl": manifest_url.as_str(),
            "manifest": manifest,
        })),
        // The bucket's own status, as before (a 404 says "nothing published").
        Err(FetchError::Status(status)) => error(
            StatusCode::from_u16(status).unwrap_or(StatusCode::BAD_GATEWAY),
            format!("Manifest request failed ({status})"),
        ),
        Err(FetchError::Failed(message)) => error(StatusCode::BAD_GATEWAY, message),
    }
}

/// `GET /releases/updater`: 200 with the Tauri format, 204 for "nothing to
/// install". Every bundle it points at is signed; the app checks the signature
/// before installing.
pub async fn updater_api(source: web::Data<ReleaseSource>) -> HttpResponse {
    let Some(manifest_url) = source.manifest_url() else {
        return error(StatusCode::INTERNAL_SERVER_ERROR, "Manifest URL not configured");
    };

    let manifest = match fetch_manifest(&manifest_url).await {
        Ok(m) => m,
        Err(FetchError::Status(status)) => {
            return error(StatusCode::BAD_GATEWAY, format!("Manifest request failed ({status})"));
        }
        Err(FetchError::Failed(message)) => return error(StatusCode::BAD_GATEWAY, message),
    };

    match to_updater_manifest(&manifest) {
        Some(updater) => HttpResponse::Ok()
            .insert_header(("Cache-Control", "public, max-age=60"))
            .json(updater),
        None => HttpResponse::NoContent().finish(),
    }
}

/// The Tauri updater's static JSON format.
#[derive(Debug, PartialEq, Serialize)]
pub struct UpdaterManifest {
    pub version: String,
    pub platforms: Map<String, Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub notes: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pub_date: Option<String>,
}

/// The bucket's public URL is sometimes configured without a scheme; the
/// updater only downloads over https.
fn with_https(raw: &str) -> Option<String> {
    let value = raw.trim();
    if value.is_empty() {
        return None;
    }
    let url = if value.contains("://") {
        Url::parse(value)
    } else {
        Url::parse(&format!("https://{value}"))
    }
    .ok()?;
    (url.scheme() == "https").then(|| url.to_string())
}

/// The updater view of a release, or None when it has no signed bundles (a
/// release built without the signing key, or from before the updater existed).
pub fn to_updater_manifest(manifest: &Value) -> Option<UpdaterManifest> {
    let version = manifest.get("version")?.as_str()?.trim();
    if version.is_empty() {
        return None;
    }

    let mut platforms = Map::new();
    if let Some(entries) = manifest.get("platforms").and_then(Value::as_object) {
        for (key, entry) in entries {
            let (Some(url), Some(signature)) = (
                entry.get("url").and_then(Value::as_str),
                entry.get("signature").and_then(Value::as_str),
            ) else {
                continue;
            };
            let signature = signature.trim();
            if let Some(url) = with_https(url).filter(|_| !signature.is_empty()) {
                platforms.insert(key.clone(), json!({ "url": url, "signature": signature }));
            }
        }
    }
    if platforms.is_empty() {
        return None;
    }

    let notes = manifest
        .get("notes")
        .and_then(Value::as_str)
        .filter(|n| !n.trim().is_empty())
        .map(str::to_owned);
    // `pub_date ?? publishedAt`: a present but non-string pub_date means none.
    let date = match manifest.get("pub_date") {
        Some(Value::Null) | None => manifest.get("publishedAt"),
        some => some,
    };
    // The updater reads pub_date as RFC 3339 (CI writes `…T…Z`).
    let pub_date = date
        .and_then(Value::as_str)
        .filter(|d| chrono::DateTime::parse_from_rfc3339(d).is_ok())
        .map(str::to_owned);

    Some(UpdaterManifest {
        version: version.strip_prefix('v').unwrap_or(version).to_owned(),
        platforms,
        notes,
        pub_date,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn base() -> Value {
        json!({
            "version": "1.2.0",
            "publishedAt": "2026-10-19T10:00:00Z",
            "downloads": { "linux-x86_64-appimage": "https://r.example/v1.2.0/nexora.AppImage" },
        })
    }

    fn with(extra: Value) -> Value {
        let mut m = base();
        for (k, v) in extra.as_object().unwrap() {
            m[k] = v.clone();
        }
        m
    }

    #[test]
    fn serves_the_signed_platforms_in_the_tauri_format() {
        let out = to_updater_manifest(&with(json!({
            "notes": "Faster sync",
            "platforms": {
                "linux-x86_64": { "url": "https://r.example/v1.2.0/nexora.AppImage", "signature": "c2ln\n" },
            },
        })))
        .unwrap();
        assert_eq!(
            serde_json::to_value(out).unwrap(),
            json!({
                "version": "1.2.0",
                "notes": "Faster sync",
                "pub_date": "2026-10-19T10:00:00Z",
                "platforms": {
                    "linux-x86_64": { "url": "https://r.example/v1.2.0/nexora.AppImage", "signature": "c2ln" },
                },
            })
        );
    }

    #[test]
    fn none_for_a_release_without_signed_bundles() {
        assert_eq!(to_updater_manifest(&base()), None);
        assert_eq!(to_updater_manifest(&with(json!({ "platforms": {} }))), None);
        assert_eq!(
            to_updater_manifest(&with(json!({
                "platforms": { "linux-x86_64": { "url": "https://r.example/a", "signature": "" } },
            }))),
            None
        );
        assert_eq!(
            to_updater_manifest(&with(json!({
                "platforms": { "linux-x86_64": null, "darwin-aarch64": { "url": 3, "signature": "sig" } },
            }))),
            None
        );
    }

    #[test]
    fn adds_https_to_scheme_less_urls_and_drops_plain_http_ones() {
        let out = to_updater_manifest(&with(json!({
            "platforms": {
                "linux-x86_64": { "url": "r.example/v1.2.0/nexora.AppImage", "signature": "sig" },
                "darwin-aarch64": { "url": "http://r.example/v1.2.0/nexora.app.tar.gz", "signature": "sig" },
            },
        })))
        .unwrap();
        assert_eq!(
            Value::Object(out.platforms),
            json!({ "linux-x86_64": { "url": "https://r.example/v1.2.0/nexora.AppImage", "signature": "sig" } })
        );
    }

    #[test]
    fn strips_a_v_prefix_and_skips_an_unparseable_date() {
        let out = to_updater_manifest(&with(json!({
            "version": "v1.2.0",
            "publishedAt": "yesterday",
            "platforms": { "linux-x86_64": { "url": "https://r.example/a", "signature": "sig" } },
        })))
        .unwrap();
        assert_eq!(out.version, "1.2.0");
        assert_eq!(out.pub_date, None);
        assert!(!serde_json::to_string(&out).unwrap().contains("pub_date"));
    }

    #[test]
    fn needs_a_version() {
        let platforms = json!({ "linux-x86_64": { "url": "https://r.example/a", "signature": "sig" } });
        for version in [json!("  "), json!(3), Value::Null] {
            assert_eq!(to_updater_manifest(&json!({ "version": version, "platforms": platforms })), None);
        }
    }

    #[test]
    fn manifest_url_override_must_be_https() {
        let source = ReleaseSource {
            configured: Some("https://store.example/releases/latest.json".into()),
            configured_public: None,
        };
        let pick = |o: Option<&str>| resolve_manifest_url(&source, o).map(|u| u.to_string());
        assert_eq!(
            pick(Some("https://preview.example/latest.json")).as_deref(),
            Some("https://preview.example/latest.json")
        );
        for ignored in [None, Some(""), Some("not a url"), Some("http://integration_runner:8765/")] {
            assert_eq!(pick(ignored).as_deref(), Some("https://store.example/releases/latest.json"));
        }
    }

    #[test]
    fn the_first_configured_variable_wins() {
        let source = |a: Option<&str>, b: Option<&str>| ReleaseSource {
            configured: a.map(Into::into),
            configured_public: b.map(Into::into),
        };
        let url = |s: ReleaseSource| s.manifest_url().map(|u| u.to_string());
        assert_eq!(url(source(None, Some("https://b.example/x"))).as_deref(), Some("https://b.example/x"));
        assert_eq!(url(source(Some("https://a.example"), Some("https://b.example/x"))).as_deref(), Some("https://a.example/"));
        // Set but unparseable: not configured (no fallback), as before.
        assert_eq!(url(source(Some("nope"), Some("https://b.example/x"))), None);
        assert_eq!(url(source(None, None)), None);
    }
}
