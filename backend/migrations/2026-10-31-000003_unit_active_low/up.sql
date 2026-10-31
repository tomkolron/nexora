-- Which of a unit's outputs are active low, chosen with its pins in the admin
-- panel: {"<toggle key>": bool, "led": bool}. NULL: the model's defaults.
ALTER TABLE device_units ADD COLUMN active_low TEXT;
