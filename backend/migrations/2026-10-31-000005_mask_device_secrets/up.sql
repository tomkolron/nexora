-- Sketches carried the device's own MQTT secret and the home's LAN key in
-- their identity block. They now carry '***' and the build fills in the real
-- ones (ota::sketch::with_secrets).
UPDATE device_sketch
SET source = replace(
    source,
    (SELECT l.secret FROM device_logins l WHERE l.device_id = device_sketch.device_id),
    '***'
)
WHERE EXISTS (
    SELECT 1 FROM device_logins l
    WHERE l.device_id = device_sketch.device_id AND length(l.secret) > 0
);

UPDATE device_sketch
SET source = replace(
    source,
    (SELECT k.lan_key FROM managed_devices d JOIN home_lan_keys k ON k.home_id = d.user_id
     WHERE d.id = device_sketch.device_id),
    '***'
)
WHERE EXISTS (
    SELECT 1 FROM managed_devices d JOIN home_lan_keys k ON k.home_id = d.user_id
    WHERE d.id = device_sketch.device_id AND length(k.lan_key) > 0
);
