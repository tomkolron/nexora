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
    -- Set when claimed; cleared only when that home decommissions the
    -- device. No foreign key: a unit whose device was deleted stays its
    -- home's (and can be added there again).
    home_id    TEXT,
    device_id  TEXT,
    claimed_at TIMESTAMP
);
