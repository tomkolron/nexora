pub mod db;
pub mod models;
pub mod web;

pub use web::{
    create_component_api, create_device_api, create_template_api, decommission_device_api,
    delete_component_api, delete_device_api, delete_template_api, get_device_api, get_template_api,
    list_devices_api, list_templates_api, reorder_templates_api, set_template_hidden_api, update_component_api,
    update_device_api, update_template_api,
};
