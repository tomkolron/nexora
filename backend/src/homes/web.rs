//! People in a home: members, their roles and limits, and invite links.

use actix_web::{HttpRequest, HttpResponse, web};
use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use chrono::{Duration, Utc};
use log::{error, info};
use rand::RngCore;
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

use super::db::{self, AcceptOutcome, InviteRow, NewInvite, Topology};
use super::{AccessRule, HomeCtx, Role, Subject, forbidden, home_for, require_home};
use crate::db::{DbPool, db_conn};
use crate::email::{Mailer, templates};
use crate::users::account::{blocking, signed_in};
use crate::users::db::{create_password_user, get_user_by_email_ci};
use crate::users::models::{NewUser, User};
use crate::users::password::{hash_password, normalize_email, normalize_name, validate_password};
use crate::users::require_auth;

pub const INVITE_TTL_DAYS: i64 = 7;
/// Invite emails one home may send per hour (new invites and resends).
pub const MAX_INVITE_EMAILS_PER_HOUR: i64 = 20;
/// Between resends of one invite.
pub const INVITE_RESEND_AFTER_SECS: i64 = 60;

fn internal() -> HttpResponse {
    HttpResponse::InternalServerError().json(json!({ "error": "internal", "message": "Something went wrong. Try again." }))
}

fn bad_request(error: &str, message: &str) -> HttpResponse {
    HttpResponse::BadRequest().json(json!({ "error": error, "message": message }))
}

fn conflict(error: &str, message: &str) -> HttpResponse {
    HttpResponse::Conflict().json(json!({ "error": error, "message": message }))
}

macro_rules! try_db {
    ($e:expr, $what:literal) => {
        match $e {
            Ok(v) => v,
            Err(e) => {
                error!(concat!("[homes] ", $what, ": {}"), e);
                return internal();
            }
        }
    };
}

macro_rules! home {
    ($req:expr, $conn:expr) => {
        match require_home(&$req, $conn) {
            Ok(h) => h,
            Err(r) => return r,
        }
    };
}

/// "Olivia's Home", as the app's sidebar names it (owner's first name).
pub(crate) fn home_name(owner_name: &str) -> String {
    let n = owner_name.split_whitespace().next().unwrap_or_default();
    if n.is_empty() { "Home".into() } else { format!("{n}'s Home") }
}

fn hash_token(token: &str) -> String {
    Sha256::digest(token.as_bytes()).iter().map(|b| format!("{b:02x}")).collect()
}

fn invite_url(token: &str) -> String {
    let base = std::env::var("FRONTEND_URL").unwrap_or_else(|_| "http://localhost:3000".into());
    format!("{}/invite?token={token}", base.trim_end_matches('/'))
}

/// Keeps only limits on rooms and devices that belong to this home, one per
/// subject (the last wins).
fn validate_access(topo: &Topology, room_ids: &[String], rules: Vec<AccessRule>) -> Vec<AccessRule> {
    let mut out: Vec<AccessRule> = Vec::new();
    for r in rules {
        let known = match r.kind {
            Subject::Room => room_ids.contains(&r.id),
            Subject::Device => topo.device_room.contains_key(&r.id),
            Subject::IntegrationDevice => topo.integration_device_room.contains_key(&r.id),
        };
        if known {
            out.retain(|o| !(o.kind == r.kind && o.id == r.id));
            out.push(r);
        }
    }
    out
}

fn home_rooms(conn: &mut diesel::SqliteConnection, home_id: &str) -> diesel::QueryResult<Vec<String>> {
    Ok(crate::templates::db::list_templates(conn, home_id)?.into_iter().map(|t| t.id).collect())
}

/// Admins may not hand out or change admin rights; only the owner can.
fn may_assign(ctx: &HomeCtx, role: Role) -> bool {
    role != Role::Owner && (ctx.is_owner() || role != Role::Admin)
}

fn invite_json(inv: &InviteRow) -> Value {
    json!({
        "id": inv.id,
        "email": inv.email,
        "role": inv.role,
        "access": inv.access(),
        "created_at": inv.created_at.and_utc(),
        "expires_at": inv.expires_at.and_utc(),
    })
}

// ── Members ──────────────────────────────────────────────────────────────────

/// Everyone in the home, owner first. Limits are shown to the owner and
/// admins, and to each member for themselves.
pub async fn list_members(pool: web::Data<DbPool>, req: HttpRequest) -> HttpResponse {
    let conn = &mut db_conn!(pool);
    let ctx = home!(req, conn);
    let Some(owner) = try_db!(db::current_owner(conn, &ctx.home_id), "owner lookup") else {
        return internal();
    };
    // Guests see first names only: no one's email, no full names.
    let guest = ctx.role == Role::Guest;
    let shown = |id: &str, name: &str, email: &str| -> (String, String) {
        if guest && id != ctx.user.id {
            (name.split_whitespace().next().unwrap_or_default().to_string(), String::new())
        } else {
            (name.to_string(), email.to_string())
        }
    };
    let (name, email) = shown(&owner.id, &owner.name, &owner.email);
    let mut people = vec![json!({
        "user_id": owner.id,
        "name": name,
        "email": email,
        "profile_picture": owner.profile_picture,
        "role": Role::Owner,
        "access": [],
        "joined_at": owner.created_at.and_utc(),
    })];
    for (m, u) in try_db!(db::list_members(conn, &ctx.home_id), "list members") {
        if m.user_id == owner.id {
            continue; // handed the home: already listed first, as the owner
        }
        let show_access = ctx.role.can_manage() || m.user_id == ctx.user.id;
        let access = if show_access { try_db!(db::access_rules(conn, &m.user_id), "access") } else { vec![] };
        let (name, email) = shown(&m.user_id, &u.name, &u.email);
        people.push(json!({
            "user_id": m.user_id,
            "name": name,
            "email": email,
            "profile_picture": u.profile_picture,
            "role": m.role,
            "access": access,
            "joined_at": m.created_at.and_utc(),
        }));
    }
    HttpResponse::Ok().json(json!({
        "home_id": ctx.home_id,
        "name": home_name(&owner.name),
        "your_role": ctx.role,
        "members": people,
    }))
}

#[derive(Deserialize)]
pub struct UpdateMemberBody {
    pub role: Option<String>,
    pub access: Option<Vec<AccessRule>>,
}

pub async fn update_member(
    pool: web::Data<DbPool>,
    mqtt: web::Data<rumqttc::AsyncClient>,
    req: HttpRequest,
    path: web::Path<String>,
    body: web::Json<UpdateMemberBody>,
) -> HttpResponse {
    let conn = &mut db_conn!(pool);
    let ctx = home!(req, conn);
    if let Err(r) = ctx.require_manage() {
        return r;
    }
    let target = path.into_inner();
    let Some(m) = try_db!(db::membership(conn, &target), "membership").filter(|m| m.home_id == ctx.home_id) else {
        return HttpResponse::NotFound().json(json!({ "error": "not_found", "message": "That person isn't in this home." }));
    };
    let current = Role::from_membership(&m.role);
    if !may_assign(&ctx, current) {
        return forbidden("Only the owner can change an admin.");
    }
    let body = body.into_inner();
    if let Some(role) = body.role.as_deref() {
        let Some(role) = Role::parse_member(role) else {
            return bad_request("invalid_input", "Role must be admin, member or guest.");
        };
        if !may_assign(&ctx, role) {
            return forbidden("Only the owner can make someone an admin.");
        }
        try_db!(db::set_role(conn, &target, role), "set role");
        if current.can_manage() && !role.can_manage() {
            rotate_device_logins(conn, mqtt.get_ref(), &ctx.home_id);
        }
    }
    if let Some(rules) = body.access {
        let topo = try_db!(Topology::load(conn, &ctx.home_id), "topology");
        let rooms = try_db!(home_rooms(conn, &ctx.home_id), "rooms");
        let rules = validate_access(&topo, &rooms, rules);
        try_db!(conn.immediate_transaction(|c| db::set_access(c, &target, &rules)), "set access");
    }
    info!("[homes] {} updated member {} of {}", ctx.user.id, target, ctx.home_id);
    // What they can see changed: their open apps pull now, not on the next sync.
    crate::sync::notify::publish_sync_available(mqtt.get_ref(), &ctx.home_id).await;
    HttpResponse::Ok().json(json!({ "ok": true }))
}

/// Removes someone from the home. Anyone can remove themselves ("leave").
/// Invites they sent go with them.
pub async fn remove_member(
    pool: web::Data<DbPool>,
    mqtt: web::Data<rumqttc::AsyncClient>,
    req: HttpRequest,
    path: web::Path<String>,
) -> HttpResponse {
    let conn = &mut db_conn!(pool);
    let ctx = home!(req, conn);
    let target = path.into_inner();
    let target = if target == "me" { ctx.user.id.clone() } else { target };
    if target == ctx.home_id {
        return forbidden("The owner can't be removed from their home.");
    }
    let leaving = target == ctx.user.id;
    if !leaving {
        if let Err(r) = ctx.require_manage() {
            return r;
        }
    }
    let Some(m) = try_db!(db::membership(conn, &target), "membership").filter(|m| m.home_id == ctx.home_id) else {
        return HttpResponse::NotFound().json(json!({ "error": "not_found", "message": "That person isn't in this home." }));
    };
    let role = Role::from_membership(&m.role);
    if role == Role::Owner {
        return forbidden("The owner can't be removed from their home.");
    }
    if !leaving && !may_assign(&ctx, role) {
        return forbidden("Only the owner can remove an admin.");
    }
    try_db!(db::remove_member(conn, &ctx.home_id, &target), "remove member");
    info!("[homes] {} removed {} from {}", ctx.user.id, target, ctx.home_id);
    if role.can_manage() {
        rotate_device_logins(conn, mqtt.get_ref(), &ctx.home_id);
    }
    crate::sync::notify::publish_sync_available(mqtt.get_ref(), &ctx.home_id).await;
    HttpResponse::Ok().json(json!({ "ok": true }))
}

/// An admin lost that role: they may have been given any device's login (to
/// set it up), so every device in the home gets a new one. Members and guests
/// are never given one.
///
/// The new logins are sent in the background: they wait for room in the MQTT
/// client's queue (and for the broker, if it's down) rather than being dropped.
pub(crate) fn rotate_device_logins(conn: &mut diesel::SqliteConnection, mqtt: &rumqttc::AsyncClient, home_id: &str) {
    match crate::devices::login::rotate_home(conn, home_id) {
        Ok(sealed) => {
            let mqtt = mqtt.clone();
            actix_web::rt::spawn(async move { crate::devices::login::deliver(&mqtt, sealed).await });
        }
        Err(e) => log::error!("[homes] rotating device logins of {home_id}: {e}"),
    }
}

// ── Invites ──────────────────────────────────────────────────────────────────

pub async fn list_invites(pool: web::Data<DbPool>, req: HttpRequest) -> HttpResponse {
    let conn = &mut db_conn!(pool);
    let ctx = home!(req, conn);
    if let Err(r) = ctx.require_manage() {
        return r;
    }
    let invites = try_db!(db::pending_invites(conn, &ctx.home_id), "list invites");
    HttpResponse::Ok().json(invites.iter().map(invite_json).collect::<Vec<_>>())
}

#[derive(Deserialize)]
pub struct CreateInviteBody {
    pub email: String,
    pub role: String,
    #[serde(default)]
    pub access: Vec<AccessRule>,
}

fn too_many_invites() -> HttpResponse {
    HttpResponse::TooManyRequests().json(json!({
        "error": "too_many_invites",
        "message": "Too many invites sent in the last hour. Try again later.",
    }))
}

fn new_token() -> String {
    let mut raw = [0u8; 32];
    rand::thread_rng().fill_bytes(&mut raw);
    URL_SAFE_NO_PAD.encode(raw)
}

/// Emails the invite link to the invitee, worded for whether they already
/// have an account. Returns false when the server has no email (the link is
/// then handed to the inviter to share instead).
fn send_invite(conn: &mut diesel::SqliteConnection, mailer: &web::Data<Mailer>, ctx: &HomeCtx, inv: &InviteRow, token: &str) -> diesel::QueryResult<bool> {
    if !mailer.is_enabled() {
        return Ok(false);
    }
    let Some(to) = inv.email.as_deref() else { return Ok(false) };
    let owner = db::current_owner(conn, &inv.home_id)?;
    let has_account = get_user_by_email_ci(conn, to)?.is_some();
    let role = Role::parse_member(&inv.role).map_or("member", Role::as_str);
    db::record_invite_email(conn, &inv.home_id)?;
    mailer.dispatch(templates::home_invite(
        to,
        &ctx.user.name,
        &home_name(owner.as_ref().map_or("", |u| u.name.as_str())),
        role,
        &invite_url(token),
        has_account,
        INVITE_TTL_DAYS,
    ));
    Ok(true)
}

/// Invites someone by email: the link goes to their inbox, not to the
/// inviter, so only the invitee can use it (and the sign-up it offers can
/// trust the address). A new invite to the same person replaces the old one.
/// Without email on the server, the link is returned for the inviter to share.
pub async fn create_invite(
    pool: web::Data<DbPool>,
    mailer: web::Data<Mailer>,
    req: HttpRequest,
    body: web::Json<CreateInviteBody>,
) -> HttpResponse {
    let conn = &mut db_conn!(pool);
    let ctx = home!(req, conn);
    if let Err(r) = ctx.require_manage() {
        return r;
    }
    let body = body.into_inner();
    let Some(role) = Role::parse_member(&body.role) else {
        return bad_request("invalid_input", "Role must be admin, member or guest.");
    };
    if !may_assign(&ctx, role) {
        return forbidden("Only the owner can invite an admin.");
    }
    let email = match normalize_email(body.email.trim()) {
        Ok(e) => e,
        Err(msg) => return bad_request("invalid_input", msg),
    };
    // Already here: the owner, or a member.
    if let Some(existing) = try_db!(get_user_by_email_ci(conn, &email), "invitee lookup") {
        let in_this_home = existing.id == ctx.home_id
            || try_db!(db::membership(conn, &existing.id), "invitee membership").is_some_and(|m| m.home_id == ctx.home_id);
        if in_this_home {
            return conflict("already_in_home", "That person is already in this home.");
        }
    }
    if mailer.is_enabled()
        && try_db!(db::invites_sent_since(conn, &ctx.home_id, Utc::now().naive_utc() - Duration::hours(1)), "invite count")
            >= MAX_INVITE_EMAILS_PER_HOUR
    {
        return too_many_invites();
    }
    let topo = try_db!(Topology::load(conn, &ctx.home_id), "topology");
    let rooms = try_db!(home_rooms(conn, &ctx.home_id), "rooms");
    let access = if role.can_manage() { vec![] } else { validate_access(&topo, &rooms, body.access) };

    try_db!(db::revoke_pending_for_email(conn, &ctx.home_id, &email), "replace invite");
    let token = new_token();
    let inv = try_db!(
        db::create_invite(
            conn,
            NewInvite {
                home_id: &ctx.home_id,
                email: Some(&email),
                role,
                access: &access,
                token_hash: &hash_token(&token),
                created_by: &ctx.user.id,
                expires_at: Utc::now().naive_utc() + Duration::days(INVITE_TTL_DAYS),
            },
        ),
        "create invite"
    );
    let sent = try_db!(send_invite(conn, &mailer, &ctx, &inv, &token), "send invite");
    info!("[homes] {} invited a {} to {} (emailed: {sent})", ctx.user.id, role.as_str(), ctx.home_id);
    let mut out = invite_json(&inv);
    out["sent"] = json!(sent);
    if !sent {
        out["url"] = json!(invite_url(&token));
        out["token"] = json!(token);
    }
    HttpResponse::Created().json(out)
}

/// Emails a pending invite again, with a new link (the old one stops working)
/// and a fresh week.
pub async fn resend_invite(
    pool: web::Data<DbPool>,
    mailer: web::Data<Mailer>,
    req: HttpRequest,
    path: web::Path<String>,
) -> HttpResponse {
    let conn = &mut db_conn!(pool);
    let ctx = home!(req, conn);
    if let Err(r) = ctx.require_manage() {
        return r;
    }
    let Some(inv) = try_db!(db::pending_invite(conn, &ctx.home_id, &path.into_inner()), "invite lookup") else {
        return HttpResponse::NotFound().json(json!({ "error": "not_found", "message": "That invite doesn't exist." }));
    };
    if !may_assign(&ctx, Role::parse_member(&inv.role).unwrap_or(Role::Guest)) {
        return forbidden("Only the owner can resend an invite to be an admin.");
    }
    let now = Utc::now().naive_utc();
    if (now - inv.created_at).num_seconds() < INVITE_RESEND_AFTER_SECS {
        return HttpResponse::TooManyRequests().json(json!({
            "error": "too_soon",
            "message": "That invite was just sent. Give it a minute before sending it again.",
        }));
    }
    if mailer.is_enabled()
        && try_db!(db::invites_sent_since(conn, &ctx.home_id, now - Duration::hours(1)), "invite count") >= MAX_INVITE_EMAILS_PER_HOUR
    {
        return too_many_invites();
    }
    let token = new_token();
    try_db!(db::rotate_invite(conn, &inv.id, &hash_token(&token), now + Duration::days(INVITE_TTL_DAYS)), "rotate invite");
    let Some(inv) = try_db!(db::pending_invite(conn, &ctx.home_id, &inv.id), "invite reload") else {
        return internal();
    };
    let sent = try_db!(send_invite(conn, &mailer, &ctx, &inv, &token), "send invite");
    let mut out = invite_json(&inv);
    out["sent"] = json!(sent);
    if !sent {
        out["url"] = json!(invite_url(&token));
        out["token"] = json!(token);
    }
    HttpResponse::Ok().json(out)
}

pub async fn revoke_invite(pool: web::Data<DbPool>, req: HttpRequest, path: web::Path<String>) -> HttpResponse {
    let conn = &mut db_conn!(pool);
    let ctx = home!(req, conn);
    if let Err(r) = ctx.require_manage() {
        return r;
    }
    let id = path.into_inner();
    if let Some(inv) = try_db!(db::pending_invite(conn, &ctx.home_id, &id), "invite lookup") {
        if !may_assign(&ctx, Role::parse_member(&inv.role).unwrap_or(Role::Guest)) {
            return forbidden("Only the owner can cancel an invite to be an admin.");
        }
    }
    match try_db!(db::revoke_invite(conn, &ctx.home_id, &id), "revoke invite") {
        0 => HttpResponse::NotFound().json(json!({ "error": "not_found", "message": "That invite doesn't exist." })),
        _ => HttpResponse::Ok().json(json!({ "ok": true })),
    }
}

fn invite_gone() -> HttpResponse {
    HttpResponse::Gone().json(json!({
        "error": "invite_unavailable",
        "message": "This invite has expired, was cancelled or has already been used. Ask for a new one.",
    }))
}

/// A pending invite by its link's token, or the response to send.
fn pending_by_token(conn: &mut diesel::SqliteConnection, token: &str) -> Result<InviteRow, HttpResponse> {
    let found = db::invite_by_token_hash(conn, &hash_token(token)).and_then(|inv| match inv {
        // Its home's owner has joined another home since: nothing to join.
        Some(inv) if db::membership(conn, &inv.home_id)?.is_some() => Ok(None),
        other => Ok(other),
    });
    match found {
        Ok(Some(inv)) if inv.is_pending(Utc::now().naive_utc()) => Ok(inv),
        Ok(_) => Err(invite_gone()),
        Err(e) => {
            error!("[homes] invite lookup: {e}");
            Err(internal())
        }
    }
}

const HAS_OWN_HOME: &str = "Your account already has its own home with rooms or devices, and an account can be in one home. \
     Ask for an invite to a different email, or remove your rooms and devices first.";

/// Why `user` can't join with `inv`, as (error code, message); None if they can.
fn join_problem(conn: &mut diesel::SqliteConnection, inv: &InviteRow, user: &User) -> diesel::QueryResult<Option<(&'static str, &'static str)>> {
    if inv.email.as_deref().is_some_and(|e| !e.eq_ignore_ascii_case(user.email.trim())) {
        return Ok(Some(("wrong_account", "This invite is for a different email address. Sign in with that account instead.")));
    }
    if inv.home_id == user.id {
        return Ok(Some(("own_home", "This is your own home.")));
    }
    if db::membership(conn, &user.id)?.is_some() {
        return Ok(Some(("already_member", "Your account is already part of a home. Leave it first to join another.")));
    }
    if db::has_members(conn, &user.id)? || db::has_own_home_data(conn, &user.id)? {
        return Ok(Some(("has_own_home", HAS_OWN_HOME)));
    }
    Ok(None)
}

/// What an invite link is for. Public: the token is the secret, and only the
/// invitee's inbox gets it. Says whether the invited address already has an
/// account (sign in and join) or not (sign up right here); signed in, also
/// whether this account can join.
pub async fn preview_invite(pool: web::Data<DbPool>, req: HttpRequest, path: web::Path<String>) -> HttpResponse {
    let conn = &mut db_conn!(pool);
    let inv = match pending_by_token(conn, &path.into_inner()) {
        Ok(i) => i,
        Err(r) => return r,
    };
    let owner = try_db!(db::current_owner(conn, &inv.home_id), "owner lookup");
    let inviter = try_db!(db::get_user(conn, &inv.created_by), "inviter lookup");
    let has_account = match inv.email.as_deref() {
        Some(e) => try_db!(get_user_by_email_ci(conn, e), "invitee lookup").is_some(),
        None => false,
    };
    let mut out = json!({
        "home_name": home_name(owner.as_ref().map_or("", |u| u.name.as_str())),
        "invited_by": inviter.map(|u| u.name),
        "role": inv.role,
        "email": inv.email,
        "has_account": has_account,
        "expires_at": inv.expires_at.and_utc(),
    });
    if let Ok(user) = require_auth(&req, conn) {
        let problem = try_db!(join_problem(conn, &inv, &user), "join check");
        out["signed_in_as"] = json!(user.email);
        out["join_problem"] = match problem {
            Some((error, message)) => json!({ "error": error, "message": message }),
            None => Value::Null,
        };
    }
    HttpResponse::Ok().json(out)
}

fn join(conn: &mut diesel::SqliteConnection, inv: &InviteRow, user: User) -> HttpResponse {
    match try_db!(db::accept_invite(conn, &inv.id, &user.id), "accept invite") {
        AcceptOutcome::Joined => {}
        AcceptOutcome::NotPending => return invite_gone(),
        AcceptOutcome::AlreadyMember => {
            return conflict("already_member", "Your account is already part of a home. Leave it first to join another.");
        }
        AcceptOutcome::HasOwnHome => return conflict("has_own_home", HAS_OWN_HOME),
    }
    info!("[homes] {} joined {} as {}", user.id, inv.home_id, inv.role);
    let ctx = try_db!(home_for(conn, user), "home after join");
    HttpResponse::Ok().json(json!({ "home_id": ctx.home_id, "role": ctx.role }))
}

/// Joins the home the invite is for, as the signed-in account (it must be
/// the invited address, not be in a home, and have no rooms or devices of
/// its own, which would disappear from view).
pub async fn accept_invite(pool: web::Data<DbPool>, req: HttpRequest, path: web::Path<String>) -> HttpResponse {
    let conn = &mut db_conn!(pool);
    let user = match require_auth(&req, conn) {
        Ok(u) => u,
        Err(r) => return r,
    };
    let inv = match pending_by_token(conn, &path.into_inner()) {
        Ok(i) => i,
        Err(r) => return r,
    };
    if let Some((error, message)) = try_db!(join_problem(conn, &inv, &user), "join check") {
        return match error {
            "wrong_account" => forbidden(message),
            _ => conflict(error, message),
        };
    }
    join(conn, &inv, user)
}

#[derive(Deserialize)]
pub struct InviteSignupBody {
    pub name: Option<String>,
    pub password: String,
}

/// Creates the invitee's account and joins the home in one go. The link was
/// emailed to the invited address, so holding it proves the address: no
/// separate code. Only for an address without an account (else sign in).
pub async fn signup_with_invite(
    pool: web::Data<DbPool>,
    path: web::Path<String>,
    body: web::Json<InviteSignupBody>,
) -> HttpResponse {
    let body = body.into_inner();
    let token = path.into_inner();
    let (inv, email) = {
        let conn = &mut db_conn!(pool);
        let inv = match pending_by_token(conn, &token) {
            Ok(i) => i,
            Err(r) => return r,
        };
        // Only invites that went to an inbox prove an address.
        let Some(email) = inv.email.clone() else {
            return bad_request("no_email", "This invite isn't tied to an email. Create an account, then open the link again.");
        };
        if try_db!(get_user_by_email_ci(conn, &email), "invitee lookup").is_some() {
            return conflict("account_exists", "This email already has a Nexora account. Sign in to join.");
        }
        (inv, email)
    };
    let name = match body.name.as_deref().map(str::trim).filter(|n| !n.is_empty()) {
        Some(n) => match normalize_name(n) {
            Ok(n) => n,
            Err(msg) => return bad_request("invalid_input", msg),
        },
        None => email.split('@').next().unwrap_or_default().to_string(),
    };
    if let Err(msg) = validate_password(&body.password, &email) {
        return bad_request("invalid_input", msg);
    }
    let password = body.password;
    let Some(Ok(hash)) = blocking(move || hash_password(&password)).await else {
        return internal();
    };
    let conn = &mut db_conn!(pool);
    let user = match try_db!(create_password_user(conn, NewUser::with_password(name, email.clone(), hash)), "invite signup") {
        Some(u) => u,
        None => return conflict("account_exists", "This email already has a Nexora account. Sign in to join."),
    };
    match try_db!(db::accept_invite(conn, &inv.id, &user.id), "accept invite") {
        AcceptOutcome::Joined => {}
        // Used up in a race; the account exists, so they can sign in and ask again.
        AcceptOutcome::NotPending | AcceptOutcome::AlreadyMember | AcceptOutcome::HasOwnHome => return invite_gone(),
    }
    info!("[homes] {} signed up from an invite and joined {} as {}", user.id, inv.home_id, inv.role);
    signed_in(HttpResponse::Created(), &user, user.session_version, Some(&email))
}

/// "No thanks": the invite stops working. Holding the link is enough, like
/// accepting it.
pub async fn decline_invite(pool: web::Data<DbPool>, path: web::Path<String>) -> HttpResponse {
    let conn = &mut db_conn!(pool);
    let inv = match pending_by_token(conn, &path.into_inner()) {
        Ok(i) => i,
        Err(r) => return r,
    };
    try_db!(db::decline_invite(conn, &inv.id), "decline invite");
    info!("[homes] invite {} to {} declined", inv.id, inv.home_id);
    HttpResponse::Ok().json(json!({ "ok": true }))
}
