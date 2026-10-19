use tauri::{AppHandle, Emitter};
#[cfg(desktop)]
use tauri::Manager;
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::TcpListener,
    time::{timeout, Duration},
};

/// Allowlist of URL prefixes that are permitted as OAuth base URLs.
/// The frontend must only ever pass one of these — any other value is rejected
/// to prevent a compromised webview from opening arbitrary URLs in the system browser.
const ALLOWED_OAUTH_ORIGINS: &[&str] = &[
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
    ALLOWED_OAUTH_ORIGINS.iter().any(|origin| {
        let Ok(o) = url::Url::parse(origin) else {
            return false;
        };
        scheme == o.scheme() && host == o.host_str().unwrap_or("")
    })
}

#[tauri::command]
pub async fn start_oauth_and_open(base_url: String, app: AppHandle) -> Result<(), String> {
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

    open_in_browser(&url)?;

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
        // Bring the app back in front of the browser either way. Desktop only:
        // mobile windows can't be minimized (and Android returns to the app
        // when the browser tab closes).
        #[cfg(desktop)]
        if let Some(window) = app.get_webview_window("main") {
            let _ = window.unminimize();
            let _ = window.set_focus();
        }

        // Answer the browser with a page of our own. Redirecting to an app URL
        // loaded the whole app inside the browser tab (dev) or a missing page
        // (production).
        let body = callback_page(code.is_some());
        let response = format!(
            "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n{}",
            body.len(),
            body
        );
        let _ = stream.write_all(response.as_bytes()).await;
    });

    Ok(())
}

/// The page the browser shows after Google sends it back to the app.
fn callback_page(signed_in: bool) -> String {
    let (title, message, color) = if signed_in {
        (
            "You're signed in",
            "You can close this tab and go back to Nexora.",
            "#62d580",
        )
    } else {
        (
            "Sign-in didn't finish",
            "Go back to Nexora and press Continue with Google again.",
            "#f87171",
        )
    };
    format!(
        r#"<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Nexora — {title}</title>
<style>
  html,body{{height:100%;margin:0}}
  body{{display:flex;align-items:center;justify-content:center;background:#0e0f13;color:#e5e7eb;
       font:16px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif}}
  .card{{text-align:center;padding:40px 32px;max-width:380px;border:1px solid #2c313c;border-radius:20px;background:#15171d}}
  h1{{margin:0 0 8px;font-size:22px;color:{color}}}
  p{{margin:0;color:#9aa1ad}}
</style></head>
<body><div class="card"><h1>{title}</h1><p>{message}</p></div>
<script>setTimeout(function(){{window.close()}},1200)</script>
</body></html>"#
    )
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
        assert!(is_allowed_origin("https://mqtt.trackbudget.app"));
        assert!(is_allowed_origin("http://localhost:1420/login"));
        assert!(is_allowed_origin("http://127.0.0.1:8080"));

        assert!(!is_allowed_origin("https://evil.com"));
        assert!(!is_allowed_origin(""));
        assert!(!is_allowed_origin("https://mqtt.trackbudget.app.evil.com"));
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
    fn callback_page_says_what_happened() {
        let ok = callback_page(true);
        assert!(ok.contains("You're signed in") && ok.contains("close this tab"));
        let err = callback_page(false);
        assert!(err.contains("didn't finish") && err.contains("Continue with Google"));
    }

    #[test]
    fn extract_code_no_query() {
        let req = "GET /callback HTTP/1.1";
        assert_eq!(extract_code(req), None);
    }
}
