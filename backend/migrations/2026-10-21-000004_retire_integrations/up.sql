-- The demo plugin and the vendors whose libraries the runner never shipped
-- with (Kasa, Meross, Tuya, Yeelight) are gone; drop any connections to them.
DELETE FROM integration_devices WHERE integration_id IN (
    SELECT id FROM integrations WHERE kind IN ('demo', 'kasa', 'meross', 'tuya', 'yeelight')
);
DELETE FROM integrations WHERE kind IN ('demo', 'kasa', 'meross', 'tuya', 'yeelight');
