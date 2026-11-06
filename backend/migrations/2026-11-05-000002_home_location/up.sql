-- Approximate home location (rounded to ~10 km) for sunrise/sunset
-- automations. NULL until the user shares it.
ALTER TABLE automation_settings ADD COLUMN latitude DOUBLE;
ALTER TABLE automation_settings ADD COLUMN longitude DOUBLE;
