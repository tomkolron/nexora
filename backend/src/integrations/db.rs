use chrono::{NaiveDateTime, Utc};
use diesel::prelude::*;
use diesel::sqlite::SqliteConnection;

use super::models::{Integration, IntegrationDevice, NewIntegration, UpsertIntegrationDevice};
use crate::crypto::{decrypt_config, encrypt_config};
use crate::schema::{integration_devices, integrations};

fn decrypt_integration(mut i: Integration) -> Integration {
    match decrypt_config(&i.config) {
        Ok(plain) => i.config = plain,
        Err(e) => {
            // Replace the ciphertext blob with an empty config so callers get
            // parseable-but-empty JSON rather than forwarding enc:… to the sidecar.
            log::error!(
                "[crypto] failed to decrypt config for integration {} — check NEXORA_ENCRYPTION_KEY: {e}",
                i.id
            );
            i.config = "{}".to_string();
        }
    }
    i
}

pub fn create_integration(
    conn: &mut SqliteConnection,
    id: &str,
    user_id: &str,
    kind: &str,
    name: &str,
    config: &str,
) -> Result<(), diesel::result::Error> {
    diesel::insert_into(integrations::table)
        .values(NewIntegration {
            id: id.to_string(),
            user_id: user_id.to_string(),
            kind: kind.to_string(),
            name: name.to_string(),
            config: encrypt_config(config),
        })
        .execute(conn)?;
    Ok(())
}

pub fn list_integrations(
    conn: &mut SqliteConnection,
    user_id: &str,
) -> Result<Vec<Integration>, diesel::result::Error> {
    Ok(integrations::table
        .filter(integrations::user_id.eq(user_id))
        .order(integrations::created_at.asc())
        .load::<Integration>(conn)?
        .into_iter()
        .map(decrypt_integration)
        .collect())
}

pub fn get_integration(
    conn: &mut SqliteConnection,
    id: &str,
    user_id: &str,
) -> Result<Option<Integration>, diesel::result::Error> {
    Ok(integrations::table
        .filter(
            integrations::id
                .eq(id)
                .and(integrations::user_id.eq(user_id)),
        )
        .first::<Integration>(conn)
        .optional()?
        .map(decrypt_integration))
}

pub fn get_all_integrations(
    conn: &mut SqliteConnection,
) -> Result<Vec<Integration>, diesel::result::Error> {
    Ok(integrations::table
        .load::<Integration>(conn)?
        .into_iter()
        .map(decrypt_integration)
        .collect())
}

pub fn delete_integration(
    conn: &mut SqliteConnection,
    id: &str,
    user_id: &str,
) -> Result<usize, diesel::result::Error> {
    diesel::delete(
        integrations::table.filter(
            integrations::id
                .eq(id)
                .and(integrations::user_id.eq(user_id)),
        ),
    )
    .execute(conn)
}

pub fn set_integration_status(
    conn: &mut SqliteConnection,
    id: &str,
    status: &str,
    error: Option<&str>,
) -> Result<(), diesel::result::Error> {
    // Only a change is written, and reported to the health monitor (the
    // poller sets the same status on every pass).
    let changed = diesel::update(
        integrations::table.filter(
            integrations::id.eq(id).and(
                integrations::status
                    .ne(status)
                    .or(integrations::error.is_not(error)),
            ),
        ),
    )
    .set((
        integrations::status.eq(status),
        integrations::error.eq(error),
    ))
    .execute(conn)?;
    if changed > 0 {
        let user_id: String = integrations::table
            .find(id)
            .select(integrations::user_id)
            .first(conn)?;
        crate::health::schedule::mark_changed(&user_id);
    }
    Ok(())
}

pub fn upsert_integration_device(
    conn: &mut SqliteConnection,
    integration_id: &str,
    external_id: &str,
    name: &str,
    device_type: &str,
) -> Result<String, diesel::result::Error> {
    let existing_id = integration_devices::table
        .filter(
            integration_devices::integration_id
                .eq(integration_id)
                .and(integration_devices::external_id.eq(external_id)),
        )
        .select(integration_devices::id)
        .first::<String>(conn)
        .optional()?;

    if let Some(id) = existing_id {
        // Update mutable fields only — room_id and state are intentionally left untouched
        // so that room assignments and cached state survive polling cycles.
        diesel::update(integration_devices::table.filter(integration_devices::id.eq(&id)))
            .set((
                integration_devices::name.eq(name),
                integration_devices::device_type.eq(device_type),
            ))
            .execute(conn)?;
        Ok(id)
    } else {
        let id = uuid::Uuid::new_v4().to_string();
        diesel::insert_into(integration_devices::table)
            .values(UpsertIntegrationDevice {
                id: id.clone(),
                integration_id: integration_id.to_string(),
                external_id: external_id.to_string(),
                name: name.to_string(),
                device_type: device_type.to_string(),
            })
            .execute(conn)?;
        Ok(id)
    }
}

pub fn list_integration_devices(
    conn: &mut SqliteConnection,
    integration_id: &str,
) -> Result<Vec<IntegrationDevice>, diesel::result::Error> {
    integration_devices::table
        .filter(integration_devices::integration_id.eq(integration_id))
        .order(integration_devices::name.asc())
        .load::<IntegrationDevice>(conn)
}

pub fn assign_device_room(
    conn: &mut SqliteConnection,
    integration_id: &str,
    external_id: &str,
    room_id: Option<&str>,
) -> Result<(), diesel::result::Error> {
    diesel::update(
        integration_devices::table.filter(
            integration_devices::integration_id
                .eq(integration_id)
                .and(integration_devices::external_id.eq(external_id)),
        ),
    )
    .set(integration_devices::room_id.eq(room_id))
    .execute(conn)?;
    Ok(())
}

pub fn list_integration_devices_for_room(
    conn: &mut SqliteConnection,
    room_id: &str,
) -> Result<Vec<IntegrationDevice>, diesel::result::Error> {
    integration_devices::table
        .filter(integration_devices::room_id.eq(room_id))
        .order((
            integration_devices::position.asc(),
            integration_devices::name.asc(),
        ))
        .load::<IntegrationDevice>(conn)
}

pub fn reorder_integration_devices_for_user(
    conn: &mut SqliteConnection,
    user_id: &str,
    room_id: &str,
    ids: &[String],
) -> Result<(), diesel::result::Error> {
    // Verify every supplied ID belongs to this user AND this room before touching any rows.
    let owned: Vec<String> = integration_devices::table
        .inner_join(integrations::table)
        .filter(integrations::user_id.eq(user_id))
        .filter(integration_devices::room_id.eq(room_id))
        .filter(integration_devices::id.eq_any(ids))
        .select(integration_devices::id)
        .load(conn)?;

    if owned.len() != ids.len() {
        return Err(diesel::result::Error::NotFound);
    }

    conn.transaction(|conn| {
        for (pos, id) in ids.iter().enumerate() {
            diesel::update(integration_devices::table.filter(integration_devices::id.eq(id)))
                .set(integration_devices::position.eq(pos as i32))
                .execute(conn)?;
        }
        Ok(())
    })
}

/// Drops `user_id`'s integration devices out of `room_id`. Scoped to the
/// user so a request naming someone else's room id changes nothing.
pub fn unassign_integration_devices_from_room(
    conn: &mut SqliteConnection,
    room_id: &str,
    user_id: &str,
) -> Result<(), diesel::result::Error> {
    let none: Option<&str> = None;
    let owned_integrations = integrations::table
        .filter(integrations::user_id.eq(user_id))
        .select(integrations::id);
    diesel::update(
        integration_devices::table.filter(
            integration_devices::room_id
                .eq(room_id)
                .and(integration_devices::integration_id.eq_any(owned_integrations)),
        ),
    )
    .set(integration_devices::room_id.eq(none))
    .execute(conn)?;
    Ok(())
}

pub fn list_all_integration_devices_for_user(
    conn: &mut SqliteConnection,
    user_id: &str,
) -> Result<Vec<IntegrationDevice>, diesel::result::Error> {
    integration_devices::table
        .inner_join(integrations::table)
        .filter(integrations::user_id.eq(user_id))
        .select(IntegrationDevice::as_select())
        .order(integration_devices::name.asc())
        .load::<IntegrationDevice>(conn)
}

pub fn set_device_state(
    conn: &mut SqliteConnection,
    integration_id: &str,
    external_id: &str,
    state: &str,
) -> Result<(), diesel::result::Error> {
    let now: NaiveDateTime = Utc::now().naive_utc();
    diesel::update(
        integration_devices::table.filter(
            integration_devices::integration_id
                .eq(integration_id)
                .and(integration_devices::external_id.eq(external_id)),
        ),
    )
    .set((
        integration_devices::state.eq(state),
        integration_devices::updated_at.eq(now),
    ))
    .execute(conn)?;
    Ok(())
}
