-- Units we make and sell. Each one is registered at the factory (serial = the
-- chip's MAC) with a one-time setup code printed on its QR label; whoever
-- enters that code first adds the unit to their home.
CREATE TABLE device_units (
    serial     TEXT PRIMARY KEY NOT NULL,
    model      TEXT NOT NULL,
    -- sha256 of the normalized setup code.
    code_hash  TEXT NOT NULL UNIQUE,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    -- Set when claimed. No foreign key: deleting the device from the home
    -- frees the unit, which the claim check reads as "device is gone".
    home_id    TEXT,
    device_id  TEXT,
    claimed_at TIMESTAMP
);
