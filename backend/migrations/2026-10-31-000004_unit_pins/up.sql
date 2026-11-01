-- The pins a unit was built with, chosen when it's registered in the admin
-- panel: {"<component key>": pin, "led": pin}. NULL: the model's defaults.
ALTER TABLE device_units ADD COLUMN pins TEXT;
