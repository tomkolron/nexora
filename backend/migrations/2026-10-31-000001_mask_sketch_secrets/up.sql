-- Sketches used to carry the home's MQTT secret in their identity block, and
-- were sent to anyone who could open the editor. They now carry '***' and the
-- build fills in the real one (ota::sketch::with_secret).
UPDATE device_sketch
SET source = replace(
    source,
    (SELECT u.mqtt_secret FROM managed_devices d JOIN users u ON u.id = d.user_id WHERE d.id = device_sketch.device_id),
    '***'
)
WHERE EXISTS (
    SELECT 1 FROM managed_devices d JOIN users u ON u.id = d.user_id
    WHERE d.id = device_sketch.device_id AND length(u.mqtt_secret) > 0
);
