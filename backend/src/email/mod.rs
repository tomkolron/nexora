//! Outgoing email (verification and password-reset codes).
//!
//! Production sends through Resend (https://resend.com) when `RESEND_API_KEY`
//! and `EMAIL_FROM` are set. `EMAIL_DELIVERY=log` writes emails to the log
//! instead, for local development. With neither, email is off: sign-up skips
//! verification and password reset by email is unavailable.

pub mod templates;

use std::sync::{Arc, Mutex};
use std::time::Duration;

use log::{error, info, warn};
use serde_json::json;

const RESEND_URL: &str = "https://api.resend.com/emails";
const SEND_TIMEOUT: Duration = Duration::from_secs(15);

#[derive(Clone, Debug)]
pub struct Email {
    pub to: String,
    pub subject: String,
    pub text: String,
    pub html: String,
}

pub enum Mailer {
    Resend {
        api_key: String,
        from: String,
        client: reqwest::Client,
    },
    /// Development: log each email (including any code) instead of sending it.
    Log,
    /// Tests: keep sent emails in memory.
    Capture(Arc<Mutex<Vec<Email>>>),
    Disabled,
}

impl Mailer {
    pub fn from_env() -> Self {
        let api_key = std::env::var("RESEND_API_KEY").unwrap_or_default();
        let from = std::env::var("EMAIL_FROM").unwrap_or_default();
        if !api_key.is_empty() && !from.is_empty() {
            let client = reqwest::Client::builder()
                .timeout(SEND_TIMEOUT)
                .build()
                .expect("reqwest client");
            info!("[email] sending through Resend as {from}");
            return Mailer::Resend { api_key, from, client };
        }
        if !api_key.is_empty() || !from.is_empty() {
            warn!("[email] RESEND_API_KEY and EMAIL_FROM must both be set; email is off");
        }
        if std::env::var("EMAIL_DELIVERY").as_deref() == Ok("log") {
            warn!("[email] EMAIL_DELIVERY=log: emails (and their codes) go to the log, not to inboxes");
            return Mailer::Log;
        }
        warn!("[email] email is off: sign-up won't verify addresses and password reset is unavailable");
        Mailer::Disabled
    }

    /// A mailer that records emails for tests to read back.
    pub fn capture() -> (Self, Arc<Mutex<Vec<Email>>>) {
        let sent = Arc::new(Mutex::new(Vec::new()));
        (Mailer::Capture(sent.clone()), sent)
    }

    pub fn is_enabled(&self) -> bool {
        !matches!(self, Mailer::Disabled)
    }

    /// Sends `email` without making the caller wait for (or learn about) the
    /// result: handlers answer the same way whether or not an email went out.
    /// Failures are logged.
    pub fn dispatch(self: &Arc<Self>, email: Email) {
        match self.as_ref() {
            Mailer::Resend { .. } => {
                let mailer = self.clone();
                actix_web::rt::spawn(async move {
                    if let Err(e) = mailer.send_resend(&email).await {
                        error!("[email] sending \"{}\" failed: {e}", email.subject);
                    }
                });
            }
            Mailer::Log => info!(
                "[email] to={} subject={:?}\n{}",
                email.to, email.subject, email.text
            ),
            Mailer::Capture(sent) => sent.lock().unwrap().push(email),
            Mailer::Disabled => warn!("[email] not sent (email is off): {:?}", email.subject),
        }
    }

    async fn send_resend(&self, email: &Email) -> Result<(), String> {
        let Mailer::Resend { api_key, from, client } = self else {
            return Err("not a Resend mailer".into());
        };
        let resp = client
            .post(RESEND_URL)
            .bearer_auth(api_key)
            .json(&json!({
                "from": from,
                "to": [email.to],
                "subject": email.subject,
                "text": email.text,
                "html": email.html,
            }))
            .send()
            .await
            .map_err(|e| e.to_string())?;
        if resp.status().is_success() {
            Ok(())
        } else {
            let status = resp.status();
            let body = resp.text().await.unwrap_or_default();
            Err(format!("Resend answered {status}: {body}"))
        }
    }
}
