DROP TABLE device_migrations;
CREATE TABLE home_lan_keys (
    home_id TEXT PRIMARY KEY NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    lan_key TEXT NOT NULL
);
ALTER TABLE device_logins DROP COLUMN device_key;
ALTER TABLE device_logins DROP COLUMN prev_secrets;
ALTER TABLE device_logins DROP COLUMN lan_key;
