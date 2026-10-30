//! The emails Nexora sends. Each has a plain-text body and a small HTML body
//! with inline styles (mail clients ignore stylesheets).

use super::Email;

/// Escapes text for HTML element content and attribute values.
fn esc(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&#39;")
}

/// Wraps `body` (already-escaped HTML) in the shared layout.
fn layout(heading: &str, body: &str) -> String {
    format!(
        r#"<!doctype html>
<html><body style="margin:0;padding:0;background:#f4f3f7;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f3f7;padding:32px 12px;">
<tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:480px;background:#ffffff;border-radius:16px;padding:32px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#1c1b21;">
<tr><td style="font-size:15px;font-weight:600;color:#7c5ce0;padding-bottom:20px;">Nexora</td></tr>
<tr><td style="font-size:22px;font-weight:600;line-height:1.3;padding-bottom:12px;">{heading}</td></tr>
<tr><td style="font-size:15px;line-height:1.6;color:#4a4852;">{body}</td></tr>
</table>
</td></tr>
</table>
</body></html>"#,
        heading = esc(heading),
    )
}

fn code_block(code: &str) -> String {
    format!(
        r#"<div style="margin:20px 0;padding:16px;border-radius:12px;background:#f4f3f7;text-align:center;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:30px;font-weight:600;letter-spacing:8px;color:#1c1b21;">{}</div>"#,
        esc(code)
    )
}

/// Minutes, for "expires in N minutes".
fn mins(secs: i64) -> i64 {
    (secs / 60).max(1)
}

pub fn signup_code(to: &str, code: &str, ttl_secs: i64) -> Email {
    let m = mins(ttl_secs);
    Email {
        to: to.to_string(),
        subject: format!("{code} is your Nexora code"),
        text: format!(
            "Your Nexora verification code is {code}.\n\n\
             Enter it in the app to finish creating your account. It expires in {m} minutes.\n\n\
             If you didn't try to create a Nexora account, you can ignore this email."
        ),
        html: layout(
            "Confirm your email",
            &format!(
                "Enter this code to finish creating your Nexora account.{}\
                 It expires in {m} minutes. If you didn't try to create an account, you can ignore this email.",
                code_block(code)
            ),
        ),
    }
}

/// Sent instead of a code when someone signs up with an address that already
/// has an account, so the sign-up form doesn't reveal which addresses do.
pub fn signup_existing_account(to: &str) -> Email {
    Email {
        to: to.to_string(),
        subject: "You already have a Nexora account".to_string(),
        text: "Someone (hopefully you) tried to create a Nexora account with this email, \
               but it already has one.\n\n\
               Sign in instead. If you forgot your password, use \"Forgot password?\" on the sign-in page.\n\n\
               If this wasn't you, you can ignore this email; nothing has changed."
            .to_string(),
        html: layout(
            "You already have an account",
            "Someone (hopefully you) tried to create a Nexora account with this email, but it already has one.\
             <br><br>Sign in instead. If you forgot your password, use <b>Forgot password?</b> on the sign-in page.\
             <br><br>If this wasn't you, you can ignore this email; nothing has changed.",
        ),
    }
}

pub fn password_reset_code(to: &str, code: &str, ttl_secs: i64) -> Email {
    let m = mins(ttl_secs);
    Email {
        to: to.to_string(),
        subject: format!("{code} is your Nexora password reset code"),
        text: format!(
            "Your Nexora password reset code is {code}.\n\n\
             Enter it in the app to choose a new password. It expires in {m} minutes.\n\n\
             If you didn't ask to reset your password, you can ignore this email; your password hasn't changed."
        ),
        html: layout(
            "Reset your password",
            &format!(
                "Enter this code to choose a new password.{}\
                 It expires in {m} minutes. If you didn't ask to reset your password, you can ignore this email; \
                 your password hasn't changed.",
                code_block(code)
            ),
        ),
    }
}

pub fn login_code(to: &str, code: &str, ttl_secs: i64) -> Email {
    let m = mins(ttl_secs);
    Email {
        to: to.to_string(),
        subject: format!("{code} is your Nexora sign-in code"),
        text: format!(
            "Your Nexora sign-in code is {code}.\n\n\
             Someone signed in to your account with your password from a new device. Enter the code there to finish \
             signing in. It expires in {m} minutes.\n\n\
             If this wasn't you, change your password now: whoever it was knows it, but can't get in without this code."
        ),
        html: layout(
            "Your sign-in code",
            &format!(
                "Enter this code to finish signing in to Nexora on a new device.{}\
                 It expires in {m} minutes.<br><br><b>If this wasn't you</b>, change your password now: \
                 whoever it was knows it, but can't get in without this code.",
                code_block(code)
            ),
        ),
    }
}

/// A link to join someone's home. `has_account`: the address already has a
/// Nexora account (sign in to join), otherwise the link creates one.
pub fn home_invite(to: &str, inviter: &str, home: &str, role: &str, url: &str, has_account: bool, ttl_days: i64) -> Email {
    let action = if has_account { "Sign in with this email to join" } else { "Create your account with this link to join" };
    let button = if has_account { "Join the home" } else { "Accept the invite" };
    Email {
        to: to.to_string(),
        subject: format!("{inviter} invited you to {home} on Nexora"),
        text: format!(
            "{inviter} invited you to {home} on Nexora as {article} {role}.\n\n\
             {action}:\n{url}\n\n\
             The link works once and expires in {ttl_days} days. If you weren't expecting this, you can ignore this email.",
            article = if role.starts_with(['a', 'e', 'i', 'o', 'u']) { "an" } else { "a" },
        ),
        html: layout(
            &format!("Join {home}"),
            &format!(
                "<b>{}</b> invited you to <b>{}</b> on Nexora as {} {}. {action}.\
                 <div style=\"margin:24px 0;\"><a href=\"{}\" style=\"display:inline-block;padding:12px 22px;border-radius:10px;\
                 background:#7c5ce0;color:#ffffff;text-decoration:none;font-weight:600;\">{button}</a></div>\
                 The link works once and expires in {ttl_days} days. If you weren't expecting this, you can ignore this email.",
                esc(inviter),
                esc(home),
                if role.starts_with(['a', 'e', 'i', 'o', 'u']) { "an" } else { "a" },
                esc(role),
                esc(url),
            ),
        ),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn codes_appear_in_both_bodies() {
        let e = signup_code("a@example.com", "123456", 600);
        assert!(e.text.contains("123456") && e.html.contains("123456"));
        assert!(e.text.contains("10 minutes"));
        let e = password_reset_code("a@example.com", "654321", 600);
        assert!(e.text.contains("654321") && e.html.contains("654321"));
    }

    #[test]
    fn html_is_escaped() {
        assert_eq!(esc("<b>&\"'"), "&lt;b&gt;&amp;&quot;&#39;");
    }
}
