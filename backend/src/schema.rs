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
        updated_at -> Timestamp,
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
        template_id -> Nullable<Text>,
        name -> Text,
        created_at -> Timestamp,
        updated_at -> Timestamp,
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
        updated_at -> Timestamp,
    }
}

diesel::table! {
    sync_tombstones (id) {
        id -> Text,
        user_id -> Text,
        kind -> Text,
        entity_id -> Text,
        deleted_at -> Timestamp,
    }
}

diesel::table! {
    templates (id) {
        id -> Text,
        user_id -> Text,
        name -> Text,
        created_at -> Timestamp,
        position -> Integer,
        updated_at -> Timestamp,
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

diesel::table! {
    firmware_builds (id) {
        id -> Text,
        user_id -> Text,
        device_id -> Text,
        version -> Text,
        status -> Text,
        sha256 -> Nullable<Text>,
        size -> Nullable<Integer>,
        artifact_path -> Nullable<Text>,
        log -> Nullable<Text>,
        created_at -> Timestamp,
        board -> Nullable<Text>,
    }
}

diesel::table! {
    device_sketch (device_id) {
        device_id -> Text,
        board -> Text,
        source -> Text,
        mode -> Text,
        base_hash -> Nullable<Text>,
        updated_at -> Timestamp,
    }
}

diesel::table! {
    device_firmware (device_id) {
        device_id -> Text,
        current_version -> Nullable<Text>,
        target_version -> Nullable<Text>,
        ota_status -> Text,
        ota_progress -> Integer,
        last_error -> Nullable<Text>,
        last_ota_at -> Nullable<Timestamp>,
        updated_at -> Timestamp,
    }
}

diesel::table! {
    ota_events (id) {
        id -> Text,
        device_id -> Text,
        user_id -> Text,
        version -> Text,
        phase -> Text,
        detail -> Nullable<Text>,
        created_at -> Timestamp,
    }
}

diesel::joinable!(commands -> users (user_id));
diesel::joinable!(device_firmware -> managed_devices (device_id));
diesel::joinable!(device_sketch -> managed_devices (device_id));
diesel::joinable!(firmware_builds -> managed_devices (device_id));
diesel::joinable!(firmware_builds -> users (user_id));
diesel::joinable!(device_states -> users (user_id));
diesel::joinable!(managed_devices -> templates (template_id));
diesel::joinable!(managed_devices -> users (user_id));
diesel::joinable!(template_components -> templates (template_id));
diesel::joinable!(templates -> users (user_id));
diesel::joinable!(sync_tombstones -> users (user_id));

diesel::table! {
    sensor_readings (id) {
        id -> Integer,
        user_id -> Text,
        device_id -> Text,
        topic -> Text,
        value -> Double,
        recorded_at -> Timestamp,
    }
}

diesel::table! {
    integrations (id) {
        id -> Text,
        user_id -> Text,
        kind -> Text,
        name -> Text,
        config -> Text,
        status -> Text,
        error -> Nullable<Text>,
        created_at -> Timestamp,
    }
}

diesel::table! {
    integration_devices (id) {
        id -> Text,
        integration_id -> Text,
        external_id -> Text,
        name -> Text,
        device_type -> Text,
        state -> Nullable<Text>,
        updated_at -> Nullable<Timestamp>,
        room_id -> Nullable<Text>,
        position -> Integer,
    }
}

diesel::table! {
    presence_subjects (user_id, subject) {
        user_id -> Text,
        subject -> Text,
        mac -> Text,
        last_known_ip -> Text,
        last_seen -> Nullable<Timestamp>,
        state -> Text,
        updated_at -> Timestamp,
    }
}

diesel::table! {
    presence_automations (user_id, subject) {
        user_id -> Text,
        subject -> Text,
        enabled -> Bool,
        turn_off_on_away -> Text,
        turn_on_on_home -> Text,
        away_delay_secs -> Integer,
        require_dark -> Bool,
        require_room_empty -> Bool,
        latitude -> Nullable<Double>,
        longitude -> Nullable<Double>,
        updated_at -> Timestamp,
    }
}

diesel::joinable!(presence_subjects -> users (user_id));
diesel::joinable!(presence_automations -> users (user_id));
diesel::joinable!(integrations -> users (user_id));
diesel::joinable!(integration_devices -> integrations (integration_id));
diesel::joinable!(integration_devices -> templates (room_id));

diesel::allow_tables_to_appear_in_same_query!(
    commands,
    device_firmware,
    device_sketch,
    device_states,
    firmware_builds,
    integration_devices,
    integrations,
    managed_devices,
    ota_events,
    presence_automations,
    presence_subjects,
    sensor_readings,
    sync_tombstones,
    template_components,
    templates,
    users,
);
