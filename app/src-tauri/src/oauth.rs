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

#[tauri::command]
pub async fn start_oauth_and_open(base_url: String, app: AppHandle) -> Result<(), String> {
    // Validate the origin before doing anything else.
    let allowed = ALLOWED_OAUTH_ORIGINS
        .iter()
        .any(|origin| base_url.starts_with(origin));
    if !allowed {
        log::warn!("[oauth] rejected disallowed base_url: {base_url}");
        return Err(format!(
            "OAuth URL '{base_url}' is not in the allowed origins list"
        ));
    }

    let listener = TcpListener::bind("127.0.0.1:0")
        .await
        .map_err(|e| e.to_string())?;
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    let url = format!("{}&callback_port={}", base_url, port);

    open_in_browser(&url)?;

    tokio::spawn(async move {
        let accept = timeout(Duration::from_secs(300), listener.accept()).await;
        let Ok(Ok((mut stream, _))) = accept else { return };

        let mut buf = vec![0u8; 4096];
        let n = stream.read(&mut buf).await.unwrap_or(0);
        let request = String::from_utf8_lossy(&buf[..n]).into_owned();
        let code = extract_code(&request);

        if let Some(ref c) = code {
            let _ = app.emit("oauth://callback", c.clone());
        }

        let body = if code.is_some() {
            "<h1>Signed in to Nexora!</h1><p>You can close this tab.</p><script>window.close();</script>"
        } else {
            "<h1>Authentication failed.</h1><p>Please try again.</p>"
        };
        let response = format!(
            "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
            body.len(), body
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
