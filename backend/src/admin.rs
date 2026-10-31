//! App admins: the people who run Nexora itself (not a home's owner or
//! admins). Listed by email in `NEXORA_APP_ADMINS`, comma-separated; unset
//! means nobody. They get the factory panel for making units we sell.

use actix_web::{HttpRequest, HttpResponse};

use crate::users::models::User;

pub fn is_app_admin(email: &str) -> bool {
    let email = email.trim();
    !email.is_empty()
        && std::env::var("NEXORA_APP_ADMINS")
            .unwrap_or_default()
            .split(',')
            .any(|a| a.trim().eq_ignore_ascii_case(email))
}

/// The signed-in app admin, or a 404 for everyone else: the admin pages
/// don't exist as far as anyone else can tell.
pub fn require_app_admin(req: &HttpRequest, conn: &mut diesel::SqliteConnection) -> Result<User, HttpResponse> {
    let home = crate::homes::require_home(req, conn).map_err(|_| HttpResponse::NotFound().finish())?;
    if is_app_admin(&home.user.email) { Ok(home.user) } else { Err(HttpResponse::NotFound().finish()) }
}
