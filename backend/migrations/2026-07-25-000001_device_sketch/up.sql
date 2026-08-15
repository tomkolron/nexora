-- Editable per-device firmware source (the "canonical" sketch) + board selection.
-- `source` holds a full Arduino .ino with managed-region sentinels; the merge engine
-- keeps generated component regions in sync while preserving user code between them.
--   mode: 'managed' = generator maintains regions | 'custom' = user owns the whole file
--   board: PlatformIO env / board-profile id (see backend/src/ota/boards.json)
--   base_hash: sha256 of `source` at last successful build (drift detection)
CREATE TABLE device_sketch (
    device_id   TEXT PRIMARY KEY NOT NULL REFERENCES managed_devices(id),
    board       TEXT NOT NULL DEFAULT 'c3_supermini',
    source      TEXT NOT NULL,
    mode        TEXT NOT NULL DEFAULT 'managed',
    base_hash   TEXT,
    updated_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- Which board a given build artifact was compiled for (provenance).
ALTER TABLE firmware_builds ADD COLUMN board TEXT;
