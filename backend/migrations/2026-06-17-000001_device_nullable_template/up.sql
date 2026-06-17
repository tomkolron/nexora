-- Allow devices to be decommissioned (detached from any room).
-- SQLite does not support ALTER COLUMN, so we recreate the table.
CREATE TABLE managed_devices_new (
    id          TEXT PRIMARY KEY NOT NULL,
    user_id     TEXT NOT NULL REFERENCES users(id),
    template_id TEXT REFERENCES templates(id),   -- NULL = decommissioned / unassigned
    name        TEXT NOT NULL,
    created_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);
INSERT INTO managed_devices_new SELECT id, user_id, template_id, name, created_at FROM managed_devices;
DROP TABLE managed_devices;
ALTER TABLE managed_devices_new RENAME TO managed_devices;
