-- A device removed from its home (decommissioned or deleted) keeps its login
-- here for a while, allowed only to read its own retained `nvs_clear`: so it
-- gets the wipe whenever it next connects, even if it was offline when it
-- was removed, and goes back into setup mode (devices/login.rs, retire).
CREATE TABLE retired_device_logins (
    device_id  TEXT PRIMARY KEY NOT NULL,
    home_id    TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    secret     TEXT NOT NULL,
    retired_at TIMESTAMP NOT NULL
);
