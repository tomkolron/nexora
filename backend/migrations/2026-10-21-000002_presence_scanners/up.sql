-- Each Wi-Fi watcher's last report, so the app can tell a working watcher
-- from one that still needs a firmware update.
CREATE TABLE presence_scanners (
    device_id    TEXT PRIMARY KEY NOT NULL REFERENCES managed_devices(id) ON DELETE CASCADE,
    user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    last_scan_at TIMESTAMP NOT NULL
);
