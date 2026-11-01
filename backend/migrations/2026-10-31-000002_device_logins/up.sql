-- Each device logs in to MQTT as itself ("<home id>.<device id>"), allowed
-- only its own topics, instead of with its owner's account password. Created
-- when a device is first set up or built; dropped with the device, and on
-- decommission.
CREATE TABLE device_logins (
    device_id  TEXT PRIMARY KEY NOT NULL REFERENCES managed_devices (id) ON DELETE CASCADE,
    home_id    TEXT NOT NULL,
    secret     TEXT NOT NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- Signs direct LAN control between the owner's app and the home's devices,
-- so devices never hold the owner's MQTT password.
CREATE TABLE home_lan_keys (
    home_id TEXT PRIMARY KEY NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    lan_key TEXT NOT NULL
);
