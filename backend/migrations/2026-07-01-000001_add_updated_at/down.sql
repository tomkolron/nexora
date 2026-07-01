-- SQLite doesn't support DROP COLUMN before 3.35; recreate tables to roll back.
-- In practice this migration is not expected to be reversed in production.
CREATE TABLE templates_old AS SELECT id, user_id, name, created_at, position FROM templates;
DROP TABLE templates;
ALTER TABLE templates_old RENAME TO templates;

CREATE TABLE template_components_old AS SELECT id, template_id, component_type, label, topic_suffix, cmd_suffix, config, grid_x, grid_y, grid_w, grid_h, created_at FROM template_components;
DROP TABLE template_components;
ALTER TABLE template_components_old RENAME TO template_components;

CREATE TABLE managed_devices_old AS SELECT id, user_id, template_id, name, created_at FROM managed_devices;
DROP TABLE managed_devices;
ALTER TABLE managed_devices_old RENAME TO managed_devices;

CREATE TABLE commands_old AS SELECT id, user_id, name, icon, color, actions, created_at, show_on_home FROM commands;
DROP TABLE commands;
ALTER TABLE commands_old RENAME TO commands;
