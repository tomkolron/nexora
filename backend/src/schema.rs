// @generated automatically by Diesel CLI.

diesel::table! {
    commands (id) {
        id -> Text,
        user_id -> Text,
        name -> Text,
        icon -> Text,
        color -> Text,
        actions -> Text,
        created_at -> Timestamp,
        show_on_home -> Bool,
    }
}

diesel::table! {
    device_states (user_id, device_id) {
        user_id -> Text,
        device_id -> Text,
        state -> Text,
        updated_at -> Timestamp,
    }
}

diesel::table! {
    managed_devices (id) {
        id -> Text,
        user_id -> Text,
        template_id -> Text,
        name -> Text,
        created_at -> Timestamp,
    }
}

diesel::table! {
    template_components (id) {
        id -> Text,
        template_id -> Text,
        component_type -> Text,
        label -> Text,
        topic_suffix -> Text,
        cmd_suffix -> Nullable<Text>,
        config -> Text,
        grid_x -> Integer,
        grid_y -> Integer,
        grid_w -> Integer,
        grid_h -> Integer,
        created_at -> Timestamp,
    }
}

diesel::table! {
    templates (id) {
        id -> Text,
        user_id -> Text,
        name -> Text,
        created_at -> Timestamp,
        position -> Integer,
    }
}

diesel::table! {
    users (id) {
        id -> Text,
        name -> Text,
        email -> Text,
        profile_picture -> Nullable<Text>,
        vendor -> Nullable<Text>,
        mqtt_secret -> Text,
        created_at -> Timestamp,
        home_commands_position -> Integer,
    }
}

diesel::joinable!(commands -> users (user_id));
diesel::joinable!(device_states -> users (user_id));
diesel::joinable!(managed_devices -> templates (template_id));
diesel::joinable!(managed_devices -> users (user_id));
diesel::joinable!(template_components -> templates (template_id));
diesel::joinable!(templates -> users (user_id));

diesel::allow_tables_to_appear_in_same_query!(
    commands,
    device_states,
    managed_devices,
    template_components,
    templates,
    users,
);
