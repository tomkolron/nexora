-- Each device gets its own LAN key (it was one per home), and logins can be
-- rotated: when someone who may have seen them loses access, every device in
-- the home gets a new secret and LAN key, sealed to a key only the device and
-- the server hold (`device_key`, sent by the device itself). Until the device
-- picks them up, its older secrets (`prev_secrets`, one per line) may only
-- fetch the new ones (devices/login.rs).
ALTER TABLE device_logins ADD COLUMN lan_key TEXT NOT NULL DEFAULT '';
UPDATE device_logins
SET lan_key = COALESCE((SELECT k.lan_key FROM home_lan_keys k WHERE k.home_id = device_logins.home_id), '');
ALTER TABLE device_logins ADD COLUMN prev_secrets TEXT;
ALTER TABLE device_logins ADD COLUMN device_key TEXT;
DROP TABLE home_lan_keys;

-- Devices still logging in as the owner, being moved to their own login by an
-- automatic build and update.
CREATE TABLE device_migrations (
    device_id       TEXT PRIMARY KEY NOT NULL REFERENCES managed_devices (id) ON DELETE CASCADE,
    home_id         TEXT NOT NULL,
    attempts        INTEGER NOT NULL DEFAULT 0,
    last_attempt_at TIMESTAMP
);
