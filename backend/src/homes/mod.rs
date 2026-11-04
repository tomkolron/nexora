//! Shared homes: several accounts in one home, with roles and per-room /
//! per-device limits.
//!
//! A home is identified by its owner's user id: every room, device, command,
//! automation, MQTT topic (`home/{home_id}/…`) and flashed firmware is keyed
//! by it, so sharing needs no data migration and no re-flashing. Other
//! accounts join through an invite link and become `home_members` of exactly
//! one home; they see that home instead of their own (empty) one.
//!
//! Roles:
//! - **Owner**: everything. Normally the account whose id is the home's; once
//!   that owner deleted their account and handed the home over, a member
//!   with role `owner` (the old account stays as the home's anchor, see
//!   users/delete.rs).
//! - **Admin**: everything except changing the owner or other admins.
//! - **Member**: use devices and run commands, create and edit commands and
//!   automations. No changes to rooms, devices, firmware or integrations.
//! - **Guest**: use devices and run commands only.
//!
//! On top of the role, members and guests can be limited per room, ESP32
//! device or integration device to `view` (see, don't touch) or `none`
//! (hidden). No limit means `control`. A device's own limit wins over its
//! room's. Owners and admins are never limited.
//!
//! Every handler goes through [`require_home`], scopes data by
//! [`HomeCtx::home_id`] and checks [`HomeCtx::require_manage`] /
//! [`HomeCtx::require_author`] before changing anything. The MQTT ACL
//! (devices::web::mqtt_acl_api) applies the same limits to live traffic.

pub mod db;
pub mod web;
pub mod wifi;

use std::collections::HashMap;

use actix_web::{HttpRequest, HttpResponse};
use diesel::SqliteConnection;
use serde::{Deserialize, Serialize};
use serde_json::json;

use crate::users::models::User;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Role {
    Owner,
    Admin,
    Member,
    Guest,
}

impl Role {
    pub fn as_str(self) -> &'static str {
        match self {
            Role::Owner => "owner",
            Role::Admin => "admin",
            Role::Member => "member",
            Role::Guest => "guest",
        }
    }

    /// A role an invite or a member can hold (not owner).
    pub fn parse_member(s: &str) -> Option<Role> {
        match s {
            "admin" => Some(Role::Admin),
            "member" => Some(Role::Member),
            "guest" => Some(Role::Guest),
            _ => None,
        }
    }

    /// The role a `home_members` row gives: a member role, or `owner` for
    /// someone a home was handed to.
    pub fn from_membership(s: &str) -> Role {
        if s == "owner" { Role::Owner } else { Role::parse_member(s).unwrap_or(Role::Guest) }
    }

    pub fn can_manage(self) -> bool {
        matches!(self, Role::Owner | Role::Admin)
    }

    pub fn can_author(self) -> bool {
        matches!(self, Role::Owner | Role::Admin | Role::Member)
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Level {
    None,
    View,
    Control,
}

impl Level {
    pub fn as_str(self) -> &'static str {
        match self {
            Level::None => "none",
            Level::View => "view",
            Level::Control => "control",
        }
    }

    pub fn parse(s: &str) -> Option<Level> {
        match s {
            "none" => Some(Level::None),
            "view" => Some(Level::View),
            "control" => Some(Level::Control),
            _ => None,
        }
    }

    pub fn visible(self) -> bool {
        self != Level::None
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Subject {
    Room,
    Device,
    IntegrationDevice,
}

impl Subject {
    pub fn as_str(self) -> &'static str {
        match self {
            Subject::Room => "room",
            Subject::Device => "device",
            Subject::IntegrationDevice => "integration_device",
        }
    }

    pub fn parse(s: &str) -> Option<Subject> {
        match s {
            "room" => Some(Subject::Room),
            "device" => Some(Subject::Device),
            "integration_device" => Some(Subject::IntegrationDevice),
            _ => None,
        }
    }
}

/// One limit as the API sends and receives it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct AccessRule {
    pub kind: Subject,
    pub id: String,
    pub level: Level,
}

impl AccessRule {
    /// A room at "control" says nothing a missing rule doesn't. A device at
    /// "control" does: it opens that device inside a limited room.
    pub fn matters(&self) -> bool {
        self.level != Level::Control || self.kind != Subject::Room
    }
}

/// A member's limits. Empty for owners, admins and unrestricted members.
#[derive(Clone, Debug, Default)]
pub struct Access {
    rules: HashMap<(Subject, String), Level>,
}

impl Access {
    pub fn from_rules(rules: impl IntoIterator<Item = AccessRule>) -> Self {
        Access {
            rules: rules
                .into_iter()
                .filter(AccessRule::matters)
                .map(|r| ((r.kind, r.id), r.level))
                .collect(),
        }
    }

    pub fn is_empty(&self) -> bool {
        self.rules.is_empty()
    }

    fn get(&self, kind: Subject, id: &str) -> Option<Level> {
        self.rules.get(&(kind, id.to_string())).copied()
    }

    pub fn room(&self, room_id: &str) -> Level {
        self.get(Subject::Room, room_id).unwrap_or(Level::Control)
    }

    /// An ESP32's level: its own limit, else its room's.
    pub fn device(&self, device_id: &str, room_id: Option<&str>) -> Level {
        self.get(Subject::Device, device_id)
            .or_else(|| room_id.and_then(|r| self.get(Subject::Room, r)))
            .unwrap_or(Level::Control)
    }

    pub fn integration_device(&self, id: &str, room_id: Option<&str>) -> Level {
        self.get(Subject::IntegrationDevice, id)
            .or_else(|| room_id.and_then(|r| self.get(Subject::Room, r)))
            .unwrap_or(Level::Control)
    }
}

/// Who is asking, for which home, with what rights.
pub struct HomeCtx {
    pub user: User,
    /// The home's id: its owner's user id. Scope every query by this.
    pub home_id: String,
    pub role: Role,
    pub access: Access,
}

pub fn forbidden(message: &str) -> HttpResponse {
    HttpResponse::Forbidden().json(json!({ "error": "forbidden", "message": message }))
}

const NOT_ALLOWED_MANAGE: &str = "Only the home's owner or an admin can change this.";
const NOT_ALLOWED_AUTHOR: &str = "Guests can't create or change commands and automations.";
pub const NOT_ALLOWED_DEVICE: &str = "You don't have permission to control this device.";

impl HomeCtx {
    pub fn is_owner(&self) -> bool {
        self.role == Role::Owner
    }

    /// The home's own account (id = home id). Older devices log in to MQTT
    /// as it, so firmware is always built with its id and MQTT secret,
    /// whoever builds it. After a handover this is the old owner's scrubbed
    /// row, not the person who now owns the home (see [`Self::owner_name`]).
    pub fn owner(&self, conn: &mut SqliteConnection) -> diesel::QueryResult<User> {
        if self.user.id == self.home_id {
            Ok(self.user.clone())
        } else {
            db::get_user(conn, &self.home_id)?.ok_or(diesel::result::Error::NotFound)
        }
    }

    /// Who the home belongs to, for showing ("Olivia's Home").
    pub fn owner_name(&self, conn: &mut SqliteConnection) -> diesel::QueryResult<String> {
        if self.is_owner() {
            return Ok(self.user.name.clone());
        }
        Ok(db::current_owner(conn, &self.home_id)?.map(|u| u.name).unwrap_or_default())
    }

    /// Owners and admins see and control everything.
    pub fn unrestricted(&self) -> bool {
        self.role.can_manage() || self.access.is_empty()
    }

    /// Rooms, devices, components, firmware, integrations, home settings.
    pub fn require_manage(&self) -> Result<(), HttpResponse> {
        if self.role.can_manage() { Ok(()) } else { Err(forbidden(NOT_ALLOWED_MANAGE)) }
    }

    /// Commands and automations.
    pub fn require_author(&self) -> Result<(), HttpResponse> {
        if self.role.can_author() { Ok(()) } else { Err(forbidden(NOT_ALLOWED_AUTHOR)) }
    }

    fn effective(&self, level: Level) -> Level {
        if self.role.can_manage() { Level::Control } else { level }
    }

    pub fn room_level(&self, room_id: &str) -> Level {
        self.effective(self.access.room(room_id))
    }

    pub fn device_level(&self, device_id: &str, room_id: Option<&str>) -> Level {
        self.effective(self.access.device(device_id, room_id))
    }

    pub fn integration_device_level(&self, id: &str, room_id: Option<&str>) -> Level {
        self.effective(self.access.integration_device(id, room_id))
    }

    /// The home's layout, needed to check components; `None` when this
    /// account has no limits (nothing to check).
    pub fn topology(&self, conn: &mut SqliteConnection) -> diesel::QueryResult<Option<db::Topology>> {
        if self.unrestricted() { Ok(None) } else { db::Topology::load(conn, &self.home_id).map(Some) }
    }

    /// Drops the components this account can't see.
    pub fn visible_components(
        &self,
        conn: &mut SqliteConnection,
        mut components: Vec<crate::templates::models::TemplateComponent>,
    ) -> diesel::QueryResult<Vec<crate::templates::models::TemplateComponent>> {
        if let Some(topo) = self.topology(conn)? {
            components.retain(|c| self.component_level(&topo, &c.template_id, &c.config).visible());
        }
        Ok(components)
    }

    /// A room component's level: that of the ESP32 it runs on, else its room's.
    pub fn component_level(&self, topo: &db::Topology, room_id: &str, config: &str) -> Level {
        match topo.component_device(room_id, config) {
            Some(device) => self.device_level(device, Some(room_id)),
            None => self.room_level(room_id),
        }
    }
}

/// Signs the request in and works out its home: the one the account was
/// invited to, else its own.
pub fn require_home(req: &HttpRequest, conn: &mut SqliteConnection) -> Result<HomeCtx, HttpResponse> {
    let user = crate::users::require_auth(req, conn)?;
    home_for(conn, user).map_err(|e| {
        log::error!("[homes] resolving home failed: {e}");
        HttpResponse::InternalServerError().finish()
    })
}

pub fn home_for(conn: &mut SqliteConnection, user: User) -> diesel::QueryResult<HomeCtx> {
    match db::membership(conn, &user.id)? {
        Some(m) => {
            let role = Role::from_membership(&m.role);
            let access = if role.can_manage() {
                Access::default()
            } else {
                Access::from_rules(db::access_rules(conn, &user.id)?)
            };
            Ok(HomeCtx { home_id: m.home_id, role, access, user })
        }
        None => Ok(HomeCtx { home_id: user.id.clone(), role: Role::Owner, access: Access::default(), user }),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rule(kind: Subject, id: &str, level: Level) -> AccessRule {
        AccessRule { kind, id: id.into(), level }
    }

    #[test]
    fn no_rule_means_control() {
        let a = Access::default();
        assert_eq!(a.room("r"), Level::Control);
        assert_eq!(a.device("d", Some("r")), Level::Control);
        assert_eq!(a.integration_device("i", None), Level::Control);
    }

    #[test]
    fn a_device_inherits_its_room_and_its_own_rule_wins() {
        let a = Access::from_rules([
            rule(Subject::Room, "kids", Level::None),
            rule(Subject::Device, "nightlight", Level::Control),
            rule(Subject::Device, "heater", Level::View),
        ]);
        assert_eq!(a.device("lamp", Some("kids")), Level::None, "inherits the room");
        assert_eq!(a.device("nightlight", Some("kids")), Level::Control, "own rule wins");
        assert_eq!(a.device("heater", Some("living")), Level::View);
        assert_eq!(a.device("other", None), Level::Control);
        assert_eq!(a.integration_device("hue", Some("kids")), Level::None);
    }

    #[test]
    fn room_control_rules_are_dropped_but_device_ones_kept() {
        let a = Access::from_rules([rule(Subject::Room, "r", Level::Control)]);
        assert!(a.is_empty());
        let a = Access::from_rules([rule(Subject::Device, "d", Level::Control)]);
        assert!(!a.is_empty());
    }
}
