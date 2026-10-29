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
use crate::users::password::normalize_email;
use crate::users::require_auth;

pub const INVITE_TTL_DAYS: i64 = 7;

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
fn home_name(owner_name: &str) -> String {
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

/// `d***@example.com`: enough for the invitee to know which account to use,
/// without handing the full address to whoever holds the link.
fn mask_email(email: &str) -> String {
    match email.split_once('@') {
        Some((local, domain)) => {
            let first: String = local.chars().take(1).collect();
            format!("{first}***@{domain}")
        }
        None => "***".into(),
    }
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
    let Some(owner) = try_db!(db::get_user(conn, &ctx.home_id), "owner lookup") else {
        return internal();
    };
    let mut people = vec![json!({
        "user_id": owner.id,
        "name": owner.name,
        "email": owner.email,
        "profile_picture": owner.profile_picture,
        "role": Role::Owner,
        "access": [],
        "joined_at": owner.created_at.and_utc(),
    })];
    for (m, u) in try_db!(db::list_members(conn, &ctx.home_id), "list members") {
        let show_access = ctx.role.can_manage() || m.user_id == ctx.user.id;
        let access = if show_access { try_db!(db::access_rules(conn, &m.user_id), "access") } else { vec![] };
        people.push(json!({
            "user_id": m.user_id,
            "name": u.name,
            "email": u.email,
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
    let current = Role::parse_member(&m.role).unwrap_or(Role::Guest);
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
    }
    if let Some(rules) = body.access {
        let topo = try_db!(Topology::load(conn, &ctx.home_id), "topology");
        let rooms = try_db!(home_rooms(conn, &ctx.home_id), "rooms");
        let rules = validate_access(&topo, &rooms, rules);
        try_db!(conn.immediate_transaction(|c| db::set_access(c, &target, &rules)), "set access");
    }
    info!("[homes] {} updated member {} of {}", ctx.user.id, target, ctx.home_id);
    HttpResponse::Ok().json(json!({ "ok": true }))
}

/// Removes someone from the home. Anyone can remove themselves ("leave").
pub async fn remove_member(pool: web::Data<DbPool>, req: HttpRequest, path: web::Path<String>) -> HttpResponse {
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
    if !leaving && !may_assign(&ctx, Role::parse_member(&m.role).unwrap_or(Role::Guest)) {
        return forbidden("Only the owner can remove an admin.");
    }
    try_db!(db::remove_member(conn, &ctx.home_id, &target), "remove member");
    info!("[homes] {} removed {} from {}", ctx.user.id, target, ctx.home_id);
    HttpResponse::Ok().json(json!({ "ok": true }))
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
    pub email: Option<String>,
    pub role: String,
    #[serde(default)]
    pub access: Vec<AccessRule>,
}

/// Creates a single-use invite link. The token is only ever returned here.
pub async fn create_invite(pool: web::Data<DbPool>, req: HttpRequest, body: web::Json<CreateInviteBody>) -> HttpResponse {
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
    let email = match body.email.as_deref().map(str::trim).filter(|e| !e.is_empty()) {
        Some(e) => match normalize_email(e) {
            Ok(e) => Some(e),
            Err(msg) => return bad_request("invalid_input", msg),
        },
        None => None,
    };
    let topo = try_db!(Topology::load(conn, &ctx.home_id), "topology");
    let rooms = try_db!(home_rooms(conn, &ctx.home_id), "rooms");
    let access = if role.can_manage() { vec![] } else { validate_access(&topo, &rooms, body.access) };

    let mut raw = [0u8; 32];
    rand::thread_rng().fill_bytes(&mut raw);
    let token = URL_SAFE_NO_PAD.encode(raw);
    let inv = try_db!(
        db::create_invite(
            conn,
            NewInvite {
                home_id: &ctx.home_id,
                email: email.as_deref(),
                role,
                access: &access,
                token_hash: &hash_token(&token),
                created_by: &ctx.user.id,
                expires_at: Utc::now().naive_utc() + Duration::days(INVITE_TTL_DAYS),
            },
        ),
        "create invite"
    );
    info!("[homes] {} invited a {} to {}", ctx.user.id, role.as_str(), ctx.home_id);
    let mut out = invite_json(&inv);
    out["url"] = json!(invite_url(&token));
    out["token"] = json!(token);
    HttpResponse::Created().json(out)
}

pub async fn revoke_invite(pool: web::Data<DbPool>, req: HttpRequest, path: web::Path<String>) -> HttpResponse {
    let conn = &mut db_conn!(pool);
    let ctx = home!(req, conn);
    if let Err(r) = ctx.require_manage() {
        return r;
    }
    match try_db!(db::revoke_invite(conn, &ctx.home_id, &path.into_inner()), "revoke invite") {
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

/// What an invite link is for, shown before signing in. Public: the token is
/// the secret.
pub async fn preview_invite(pool: web::Data<DbPool>, path: web::Path<String>) -> HttpResponse {
    let conn = &mut db_conn!(pool);
    let Some(inv) = try_db!(db::invite_by_token_hash(conn, &hash_token(&path.into_inner())), "invite lookup") else {
        return invite_gone();
    };
    if !inv.is_pending(Utc::now().naive_utc()) {
        return invite_gone();
    }
    let owner = try_db!(db::get_user(conn, &inv.home_id), "owner lookup");
    let inviter = try_db!(db::get_user(conn, &inv.created_by), "inviter lookup");
    HttpResponse::Ok().json(json!({
        "home_name": home_name(owner.as_ref().map_or("", |u| u.name.as_str())),
        "invited_by": inviter.map(|u| u.name),
        "role": inv.role,
        "email_hint": inv.email.as_deref().map(mask_email),
        "expires_at": inv.expires_at.and_utc(),
    }))
}

/// Joins the home the invite is for. The signed-in account must match the
/// invite's email (when it has one), must not already be in a home, and must
/// not have rooms or devices of its own (they'd disappear from view).
pub async fn accept_invite(pool: web::Data<DbPool>, req: HttpRequest, path: web::Path<String>) -> HttpResponse {
    let conn = &mut db_conn!(pool);
    let user = match require_auth(&req, conn) {
        Ok(u) => u,
        Err(r) => return r,
    };
    let Some(inv) = try_db!(db::invite_by_token_hash(conn, &hash_token(&path.into_inner())), "invite lookup") else {
        return invite_gone();
    };
    if !inv.is_pending(Utc::now().naive_utc()) {
        return invite_gone();
    }
    if inv.email.as_deref().is_some_and(|e| !e.eq_ignore_ascii_case(user.email.trim())) {
        return forbidden("This invite is for a different email address. Sign in with that account, or ask for a new invite.");
    }
    if inv.home_id == user.id {
        return conflict("own_home", "This is your own home.");
    }
    if try_db!(db::has_members(conn, &user.id), "members check") || try_db!(db::has_own_home_data(conn, &user.id), "own data check") {
        return conflict(
            "has_own_home",
            "This account already has its own home. Sign in with a different account to join, or ask for an invite to another email.",
        );
    }
    match try_db!(db::accept_invite(conn, &inv.id, &user.id), "accept invite") {
        AcceptOutcome::Joined => {}
        AcceptOutcome::NotPending => return invite_gone(),
        AcceptOutcome::AlreadyMember => {
            return conflict("already_member", "This account is already part of a home. Leave it first to join another.");
        }
    }
    info!("[homes] {} joined {} as {}", user.id, inv.home_id, inv.role);
    let ctx = try_db!(home_for(conn, user), "home after join");
    HttpResponse::Ok().json(json!({ "home_id": ctx.home_id, "role": ctx.role }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn masks_email() {
        assert_eq!(mask_email("dana@example.com"), "d***@example.com");
        assert_eq!(mask_email("nope"), "***");
    }
}
