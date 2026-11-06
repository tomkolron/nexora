-- What devices publish on their `log` topic (their system info when asked,
-- and whatever else the firmware logs), for the monitoring panel. Kept 7 days
-- and at most 500 lines per device, pruned hourly (devices/logs.rs). No
-- foreign key, like device_events: a line can arrive for a device that's just
-- been deleted, and deleting a device or its home removes its lines.
CREATE TABLE device_logs (
    id         INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
    home_id    TEXT NOT NULL,
    device_id  TEXT NOT NULL,
    text       TEXT NOT NULL,
    created_at TIMESTAMP NOT NULL
);
CREATE INDEX device_logs_device ON device_logs (home_id, device_id, id);
CREATE INDEX device_logs_age ON device_logs (created_at);
