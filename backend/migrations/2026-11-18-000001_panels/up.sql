-- Wall panels (docs/plan-wall-panel.md): a device the owner marked as a
-- panel. Its login may then read and command the rest of its home's devices
-- (panel::acl), and the server publishes it a layout of the rooms it shows.
-- `rooms` is a JSON array of up to 3 room (template) ids, in order; empty
-- means the home's first 3 rooms. `tz` is the POSIX zone for its clock, from
-- the app that set it up (shared/ui/src/lib/startup.ts posixTimezone()).
CREATE TABLE panels (
    device_id  TEXT PRIMARY KEY NOT NULL REFERENCES managed_devices (id) ON DELETE CASCADE,
    home_id    TEXT NOT NULL,
    rooms      TEXT NOT NULL DEFAULT '[]',
    tz         TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);
