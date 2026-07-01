-- Add updated_at to all mutable entity tables so incremental sync can use ?since=
-- SQLite forbids CURRENT_TIMESTAMP as ADD COLUMN default; use epoch so existing rows
-- sort before any real update and are always included in the first incremental pull.
ALTER TABLE templates           ADD COLUMN updated_at TIMESTAMP NOT NULL DEFAULT '1970-01-01 00:00:00';
ALTER TABLE template_components ADD COLUMN updated_at TIMESTAMP NOT NULL DEFAULT '1970-01-01 00:00:00';
ALTER TABLE managed_devices     ADD COLUMN updated_at TIMESTAMP NOT NULL DEFAULT '1970-01-01 00:00:00';
ALTER TABLE commands            ADD COLUMN updated_at TIMESTAMP NOT NULL DEFAULT '1970-01-01 00:00:00';
