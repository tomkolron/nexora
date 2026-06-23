use tauri::{AppHandle, Emitter};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::TcpListener,
    time::{timeout, Duration},
};

/// Allowlist of URL prefixes that are permitted as OAuth base URLs.
/// The frontend must only ever pass one of these — any other value is rejected
/// to prevent a compromised webview from opening arbitrary URLs in the system browser.
const ALLOWED_OAUTH_ORIGINS: &[&str] = &[
    "https://nexora.app",
    "https://api.nexora.app",
    "https://mqtt.trackbudget.app",
    // Local development only:
    "http://localhost",
    "http://127.0.0.1",
];

fn is_allowed_origin(base_url: &str) -> bool {
    let Ok(url) = url::Url::parse(base_url) else {
        return false;
    };
    let host = url.host_str().unwrap_or("");
    let scheme = url.scheme();
    ALLOWED_OAUTH_ORIGINS
        .iter()
        .any(|origin| {
            let Ok(o) = url::Url::parse(origin) else {
                return false;
            };
            scheme == o.scheme() && host == o.host_str().unwrap_or("")
        })
}

#[tauri::command]
pub async fn start_oauth_and_open(
    base_url: String,
    success_url: Option<String>,
    error_url: Option<String>,
    app: AppHandle,
) -> Result<(), String> {
    // Validate the origin before doing anything else.
    if !is_allowed_origin(&base_url) {
        log::warn!("[oauth] rejected disallowed base_url: {base_url}");
        return Err(format!(
            "OAuth URL '{base_url}' is not in the allowed origins list"
        ));
    }

    let listener = TcpListener::bind("127.0.0.1:0")
        .await
        .map_err(|e| e.to_string())?;
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();

    let separator = if base_url.contains('?') { '&' } else { '?' };
    let url = format!("{}{}callback_port={}", base_url, separator, port);

    let default_success = "https://nexora.app/auth/oauth-complete".to_string();
    let success_url = success_url.unwrap_or(default_success);
    let error_url = error_url.unwrap_or_else(|| {
        let sep = if success_url.contains('?') { '&' } else { '?' };
        format!("{}{}status=error", success_url, sep)
    });

    open_in_browser(&url)?;

    let success_redirect = success_url.clone();
    let error_redirect = error_url.clone();
    tokio::spawn(async move {
        let accept = timeout(Duration::from_secs(300), listener.accept()).await;
        let Ok(Ok((mut stream, _))) = accept else {
            return;
        };

        let mut buf = vec![0u8; 4096];
        let n = stream.read(&mut buf).await.unwrap_or(0);
        let request = String::from_utf8_lossy(&buf[..n]).into_owned();
        let code = extract_code(&request);

        if let Some(ref c) = code {
            let _ = app.emit("oauth://callback", c.clone());
        }

        let target = if code.is_some() {
            success_redirect.clone()
        } else {
            error_redirect.clone()
        };
        let response = format!(
            "HTTP/1.1 303 See Other\r\nLocation: {}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
            target
        );
        let _ = stream.write_all(response.as_bytes()).await;
    });

    Ok(())
}

#[allow(unused_variables)] // `url` is used inside platform-specific cfg blocks only
fn open_in_browser(url: &str) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(url)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    #[cfg(target_os = "linux")]
    {
        std::process::Command::new("xdg-open")
            .arg(url)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("cmd")
            .args(["/C", "start", "", url])
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

fn extract_code(request: &str) -> Option<String> {
    let path = request.lines().next()?.split_whitespace().nth(1)?;
    let query = path.split_once('?')?.1;
    for pair in query.split('&') {
        if let Some(code) = pair.strip_prefix("code=") {
            return Some(code.to_string());
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn allowed_origins() {
        assert!(is_allowed_origin("https://nexora.app/auth/google"));
        assert!(is_allowed_origin("https://api.nexora.app/"));
        assert!(is_allowed_origin("https://mqtt.trackbudget.app"));
        assert!(is_allowed_origin("http://localhost:1420/login"));
        assert!(is_allowed_origin("http://127.0.0.1:8080"));

        assert!(!is_allowed_origin("https://evil.com"));
        assert!(!is_allowed_origin(""));
        assert!(!is_allowed_origin("https://nexora.app.evil.com"));
    }

    #[test]
    fn extract_code_basic() {
        let req = "GET /callback?code=abc123&state=xyz HTTP/1.1\r\nHost: localhost\r\n";
        assert_eq!(extract_code(req), Some("abc123".to_string()));
    }

    #[test]
    fn extract_code_url_encoded() {
        // Percent-encoding is not decoded here — that happens later in the frontend.
        let req = "GET /callback?code=ab%2Fc&state=xyz HTTP/1.1";
        assert_eq!(extract_code(req), Some("ab%2Fc".to_string()));
    }

    #[test]
    fn extract_code_missing() {
        let req = "GET /callback?state=xyz HTTP/1.1";
        assert_eq!(extract_code(req), None);
    }

    #[test]
    fn extract_code_no_query() {
        let req = "GET /callback HTTP/1.1";
        assert_eq!(extract_code(req), None);
    }
}
