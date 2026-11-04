-- The OTA signing keys each device's firmware trusts (short ids, comma
-- separated), as it reports them on `ota/keys`: so a key can be retired once
-- no device trusts it alone (backend/src/ota/signing.rs, key_report).
CREATE TABLE device_ota_keys (
    device_id  TEXT PRIMARY KEY NOT NULL REFERENCES managed_devices (id) ON DELETE CASCADE,
    home_id    TEXT NOT NULL,
    key_ids    TEXT NOT NULL,
    updated_at TIMESTAMP NOT NULL
);
