ALTER TABLE integration_devices ADD COLUMN room_id TEXT REFERENCES templates(id) ON DELETE SET NULL;
