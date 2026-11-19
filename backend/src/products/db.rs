use chrono::{NaiveDateTime, Utc};
use diesel::prelude::*;
use diesel::sqlite::SqliteConnection;
use serde::Serialize;

use super::Model;
use crate::schema::{device_units, managed_devices};
use crate::templates::db::{create_component, create_managed_device, create_template, get_template, list_components};
use crate::templates::models::{ManagedDevice, Template};

#[derive(Queryable, Selectable, Debug, Clone)]
#[diesel(table_name = device_units)]
pub struct Unit {
    pub serial: String,
    pub model: String,
    pub code_hash: String,
    pub created_at: NaiveDateTime,
    pub updated_at: NaiveDateTime,
    pub home_id: Option<String>,
    pub device_id: Option<String>,
    pub claimed_at: Option<NaiveDateTime>,
    /// JSON `{"<component key>": pin, "led": pin}`; None: the model's defaults.
    pub pins: Option<String>,
    /// JSON `{"<toggle key>": bool, "led": bool}`; None: the model's defaults.
    pub active_low: Option<String>,
}

pub fn unit_by_code_hash(conn: &mut SqliteConnection, code_hash: &str) -> QueryResult<Option<Unit>> {
    device_units::table
        .filter(device_units::code_hash.eq(code_hash))
        .select(Unit::as_select())
        .first(conn)
        .optional()
}

pub fn unit_by_serial(conn: &mut SqliteConnection, serial: &str) -> QueryResult<Option<Unit>> {
    device_units::table.find(serial).select(Unit::as_select()).first(conn).optional()
}

/// The device a unit was added as, if it's still in its home. None doesn't
/// make the unit free: only decommissioning it does (see `release_device`).
pub fn claimed_device(conn: &mut SqliteConnection, unit: &Unit) -> QueryResult<Option<ManagedDevice>> {
    let (Some(device_id), Some(home_id)) = (&unit.device_id, &unit.home_id) else {
        return Ok(None);
    };
    managed_devices::table
        .find(device_id)
        .filter(managed_devices::user_id.eq(home_id))
        .first(conn)
        .optional()
}

pub enum Registered {
    Created,
    Renewed,
    /// In a customer's home, and `force` wasn't passed: left alone.
    Claimed,
}

/// Registers a unit at the factory, or gives an existing one a new code (a
/// re-flash or a new label), which clears any claim. A unit in a home is only
/// taken back with `force`; the check and the write are one transaction, so a
/// claim landing in between can't be wiped.
pub fn register_unit(
    conn: &mut SqliteConnection,
    serial: &str,
    model: &str,
    code_hash: &str,
    pins: &str,
    active_low: &str,
    force: bool,
) -> QueryResult<Registered> {
    conn.immediate_transaction(|conn| {
        let claimed = unit_by_serial(conn, serial)?.is_some_and(|u| u.home_id.is_some());
        if claimed && !force {
            return Ok(Registered::Claimed);
        }
        write_unit(conn, serial, model, code_hash, pins, active_low)
    })
}

fn write_unit(
    conn: &mut SqliteConnection,
    serial: &str,
    model: &str,
    code_hash: &str,
    pins: &str,
    active_low: &str,
) -> QueryResult<Registered> {
    let now = Utc::now().naive_utc();
    let none: Option<String> = None;
    let none_at: Option<NaiveDateTime> = None;
    let updated = diesel::update(device_units::table.find(serial))
        .set((
            device_units::model.eq(model),
            device_units::code_hash.eq(code_hash),
            device_units::pins.eq(pins),
            device_units::active_low.eq(active_low),
            device_units::updated_at.eq(now),
            device_units::home_id.eq(&none),
            device_units::device_id.eq(&none),
            device_units::claimed_at.eq(none_at),
        ))
        .execute(conn)?;
    if updated > 0 {
        return Ok(Registered::Renewed);
    }
    diesel::insert_into(device_units::table)
        .values((
            device_units::serial.eq(serial),
            device_units::model.eq(model),
            device_units::code_hash.eq(code_hash),
            device_units::pins.eq(pins),
            device_units::active_low.eq(active_low),
            device_units::created_at.eq(now),
            device_units::updated_at.eq(now),
        ))
        .execute(conn)?;
    Ok(Registered::Created)
}

/// Where a claimed unit goes.
pub enum RoomChoice<'a> {
    Existing(&'a str),
    New(&'a str),
}

#[derive(Serialize)]
pub struct RoomRef {
    pub id: String,
    pub name: String,
}

impl From<Template> for RoomRef {
    fn from(t: Template) -> Self {
        RoomRef { id: t.id, name: t.name }
    }
}

pub enum ClaimOutcome {
    /// Added now.
    Added { device: ManagedDevice, room: RoomRef },
    /// Already in this home: setting it up again (new Wi-Fi, a reset).
    AlreadyHere { device: ManagedDevice, room: Option<RoomRef> },
    /// In someone else's home.
    Elsewhere,
    /// `RoomChoice::Existing` isn't a room of this home.
    NoSuchRoom,
    /// New to this home, and no room was chosen.
    NeedsRoom,
}

/// Adds `serial` to `home_id`: a device named `name` in the chosen room, with
/// the model's components appended to the room's layout and tied to it.
/// One transaction, so two people entering the same code can't both get it.
pub fn claim(
    conn: &mut SqliteConnection,
    serial: &str,
    model: &Model,
    home_id: &str,
    room: Option<RoomChoice>,
    name: &str,
) -> QueryResult<ClaimOutcome> {
    conn.immediate_transaction(|conn| {
        let Some(unit) = unit_by_serial(conn, serial)? else {
            return Err(diesel::result::Error::NotFound);
        };
        match unit.home_id.as_deref() {
            // Another home's until its owner decommissions it, even if they
            // deleted the device: taking over someone's unit isn't possible.
            Some(owner) if owner != home_id => return Ok(ClaimOutcome::Elsewhere),
            Some(_) => {
                if let Some(device) = claimed_device(conn, &unit)? {
                    let room = match &device.template_id {
                        Some(tid) => get_template(conn, tid, home_id)?.map(RoomRef::from),
                        None => None,
                    };
                    return Ok(ClaimOutcome::AlreadyHere { device, room });
                }
                // Deleted from this home: add it again below.
            }
            None => {}
        }

        let Some(room) = room else {
            return Ok(ClaimOutcome::NeedsRoom);
        };
        let room = match room {
            RoomChoice::Existing(id) => match get_template(conn, id, home_id)? {
                Some(t) => t,
                None => return Ok(ClaimOutcome::NoSuchRoom),
            },
            RoomChoice::New(room_name) => create_template(conn, home_id, room_name)?,
        };
        let device = create_managed_device(conn, home_id, Some(&room.id), name)?;
        if model.panel {
            crate::panel::mark(conn, home_id, &device.id)?;
        }

        // Below whatever the room already has (the layout sorts by grid_y).
        let first_y = list_components(conn, &room.id)?
            .iter()
            .map(|c| c.grid_y + 1)
            .max()
            .unwrap_or(0);
        let parts = model.components_with(
            &super::UnitPins::parse(unit.pins.as_deref()),
            &super::ActiveLow::parse(unit.active_low.as_deref()),
        );
        for (y, part) in (first_y..).zip(&parts) {
            let label = if parts.len() == 1 { name.to_string() } else { format!("{name} {}", part.key) };
            create_component(
                conn,
                &room.id,
                &part.kind,
                &label,
                &part.key,
                Some(&format!("{}_cmd", part.key)),
                &part.config(&device.id).to_string(),
                0,
                y,
                2,
                2,
            )?;
        }

        diesel::update(device_units::table.find(serial))
            .set((
                device_units::home_id.eq(home_id),
                device_units::device_id.eq(&device.id),
                device_units::claimed_at.eq(Utc::now().naive_utc()),
                device_units::updated_at.eq(Utc::now().naive_utc()),
            ))
            .execute(conn)?;
        Ok(ClaimOutcome::Added { device, room: room.into() })
    })
}

/// Frees the unit that `device_id` was added as, so someone else can set it
/// up. Called when its home decommissions the device (which also wipes the
/// unit's Wi-Fi and login). No-op for devices that aren't sold units.
pub fn release_device(conn: &mut SqliteConnection, home_id: &str, device_id: &str) -> QueryResult<usize> {
    let none: Option<String> = None;
    let none_at: Option<NaiveDateTime> = None;
    diesel::update(
        device_units::table
            .filter(device_units::home_id.eq(home_id))
            .filter(device_units::device_id.eq(device_id)),
    )
    .set((
        device_units::home_id.eq(&none),
        device_units::device_id.eq(&none),
        device_units::claimed_at.eq(none_at),
        device_units::updated_at.eq(Utc::now().naive_utc()),
    ))
    .execute(conn)
}

/// A unit we sold, as its owner's builds need it: its board and status LED.
/// Their sketches also pin our TLS roots like the factory firmware does.
pub struct UnitHardware {
    pub board: String,
    pub led_pin: i64,
    pub led_active_low: bool,
}

/// The hardware of the unit `device_id` was added as, if it's one of ours.
pub fn unit_hardware(conn: &mut SqliteConnection, device_id: &str) -> QueryResult<Option<UnitHardware>> {
    let unit: Option<Unit> = device_units::table
        .filter(device_units::device_id.eq(device_id))
        .select(Unit::as_select())
        .first(conn)
        .optional()?;
    Ok(unit.and_then(|u| {
        let m = super::model(&u.model)?;
        let low = super::ActiveLow::parse(u.active_low.as_deref());
        Some(UnitHardware {
            board: m.board.clone(),
            led_pin: m.led_with(&super::UnitPins::parse(u.pins.as_deref())),
            led_active_low: low.get("led").unwrap_or(super::LED_ACTIVE_LOW),
        })
    }))
}
