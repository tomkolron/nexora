-- Reverse: make template_id non-nullable again (drop devices with no room).
CREATE TABLE managed_devices_old (
    id          TEXT PRIMARY KEY NOT NULL,
    user_id     TEXT NOT NULL REFERENCES users(id),
    template_id TEXT NOT NULL REFERENCES templates(id),
    name        TEXT NOT NULL,
    created_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);
INSERT INTO managed_devices_old SELECT id, user_id, template_id, name, created_at
    FROM managed_devices WHERE template_id IS NOT NULL;
DROP TABLE managed_devices;
ALTER TABLE managed_devices_old RENAME TO managed_devices;
