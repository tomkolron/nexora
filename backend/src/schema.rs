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
    device_logs (id) {
        id -> Integer,
        home_id -> Text,
        device_id -> Text,
        text -> Text,
        created_at -> Timestamp,
    }
}

diesel::table! {
    firmware_rollouts (id) {
        id -> Text,
        version -> Text,
        status -> Text,
        percent -> Integer,
        home_ids -> Text,
        per_minute -> Integer,
        max_failures -> Integer,
        status_reason -> Nullable<Text>,
        created_by -> Text,
        created_at -> Timestamp,
        updated_at -> Timestamp,
    }
}

diesel::table! {
    rollout_devices (rollout_id, device_id) {
        rollout_id -> Text,
        device_id -> Text,
        home_id -> Text,
        state -> Text,
        detail -> Nullable<Text>,
        since -> Timestamp,
        attempts -> Integer,
        errors -> Integer,
        last_sent_at -> Nullable<Timestamp>,
        updated_at -> Timestamp,
    }
}

diesel::joinable!(rollout_devices -> firmware_rollouts (rollout_id));

diesel::table! {
    device_logins (device_id) {
        device_id -> Text,
        home_id -> Text,
        secret -> Text,
        created_at -> Timestamp,
        lan_key -> Text,
        prev_secrets -> Nullable<Text>,
        device_key -> Nullable<Text>,
    }
}

diesel::table! {
    device_migrations (device_id) {
        device_id -> Text,
        home_id -> Text,
        attempts -> Integer,
        last_attempt_at -> Nullable<Timestamp>,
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
        password_hash -> Nullable<Text>,
        session_version -> Integer,
        hidden_room_ids -> Text,
        deleted_at -> Nullable<Timestamp>,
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
        started_at -> Nullable<Timestamp>,
        finished_at -> Nullable<Timestamp>,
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
diesel::joinable!(sensor_readings -> sensor_series (series_id));
diesel::joinable!(sensor_rollups -> sensor_series (series_id));

diesel::table! {
    sensor_readings (id) {
        id -> Integer,
        series_id -> Integer,
        recorded_at -> BigInt,
        value -> Double,
    }
}

diesel::table! {
    sensor_rollups (series_id, bucket) {
        series_id -> Integer,
        bucket -> BigInt,
        value -> Double,
        samples -> Integer,
    }
}

diesel::table! {
    sensor_series (id) {
        id -> Integer,
        user_id -> Text,
        device_id -> Text,
        topic -> Text,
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
    device_health (user_id, device_id) {
        user_id -> Text,
        device_id -> Text,
        status -> Text,
        status_changed_at -> Timestamp,
        last_seen_at -> Nullable<Timestamp>,
        rssi -> Nullable<Integer>,
        uptime_s -> Nullable<BigInt>,
        free_heap -> Nullable<Integer>,
        min_free_heap -> Nullable<Integer>,
        reset_reason -> Nullable<Text>,
        heartbeat_at -> Nullable<Timestamp>,
    }
}

diesel::table! {
    device_events (id) {
        id -> Integer,
        user_id -> Text,
        device_id -> Text,
        kind -> Text,
        detail -> Nullable<Text>,
        created_at -> Timestamp,
    }
}

diesel::table! {
    health_issues (id) {
        id -> Text,
        user_id -> Text,
        subject_kind -> Text,
        subject_id -> Text,
        code -> Text,
        severity -> Text,
        title -> Text,
        detail -> Text,
        first_seen_at -> Timestamp,
        last_seen_at -> Timestamp,
        resolved_at -> Nullable<Timestamp>,
        dismissed_at -> Nullable<Timestamp>,
    }
}

diesel::joinable!(integrations -> users (user_id));
diesel::joinable!(integration_devices -> integrations (integration_id));
diesel::joinable!(integration_devices -> templates (room_id));

diesel::table! {
    automations (id) {
        id -> Text,
        user_id -> Text,
        name -> Text,
        enabled -> Bool,
        trigger_json -> Text,
        condition_json -> Text,
        actions_json -> Text,
        next_fire_at -> Nullable<Timestamp>,
        last_fired_at -> Nullable<Timestamp>,
        created_at -> Timestamp,
        updated_at -> Timestamp,
    }
}

diesel::table! {
    automation_settings (user_id) {
        user_id -> Text,
        timezone -> Nullable<Text>,
        away_after_minutes -> Integer,
        scanner_device_ids -> Text,
        last_scan_at -> Nullable<Timestamp>,
        updated_at -> Timestamp,
        latitude -> Nullable<Double>,
        longitude -> Nullable<Double>,
    }
}

diesel::table! {
    presence_people (id) {
        id -> Text,
        user_id -> Text,
        name -> Text,
        mac -> Text,
        is_home -> Bool,
        last_seen_at -> Nullable<Timestamp>,
        changed_at -> Nullable<Timestamp>,
        created_at -> Timestamp,
        updated_at -> Timestamp,
        member_user_id -> Nullable<Text>,
    }
}

diesel::table! {
    lan_neighbors (user_id, mac) {
        user_id -> Text,
        mac -> Text,
        ip -> Text,
        reporter_id -> Text,
        first_seen_at -> Timestamp,
        last_seen_at -> Timestamp,
    }
}

diesel::table! {
    presence_scanners (device_id) {
        device_id -> Text,
        user_id -> Text,
        last_scan_at -> Timestamp,
    }
}

diesel::joinable!(automations -> users (user_id));
diesel::joinable!(automation_settings -> users (user_id));
diesel::joinable!(presence_people -> users (user_id));
diesel::joinable!(lan_neighbors -> users (user_id));
diesel::joinable!(presence_scanners -> managed_devices (device_id));

diesel::table! {
    home_members (user_id) {
        user_id -> Text,
        home_id -> Text,
        role -> Text,
        invited_by -> Nullable<Text>,
        created_at -> Timestamp,
        updated_at -> Timestamp,
    }
}

diesel::table! {
    member_access (user_id, subject_kind, subject_id) {
        user_id -> Text,
        subject_kind -> Text,
        subject_id -> Text,
        level -> Text,
    }
}

diesel::table! {
    invite_emails (id) {
        id -> Integer,
        home_id -> Text,
        sent_at -> Timestamp,
    }
}

diesel::table! {
    home_invites (id) {
        id -> Text,
        home_id -> Text,
        email -> Nullable<Text>,
        role -> Text,
        access_json -> Text,
        token_hash -> Text,
        created_by -> Text,
        created_at -> Timestamp,
        expires_at -> Timestamp,
        accepted_at -> Nullable<Timestamp>,
        accepted_by -> Nullable<Text>,
        revoked_at -> Nullable<Timestamp>,
    }
}

diesel::table! {
    home_wifi (home_id) {
        home_id -> Text,
        secret -> Text,
        updated_by -> Text,
        updated_at -> Timestamp,
    }
}

diesel::table! {
    retired_device_logins (device_id) {
        device_id -> Text,
        home_id -> Text,
        secret -> Text,
        retired_at -> Timestamp,
    }
}

diesel::table! {
    device_ota_keys (device_id) {
        device_id -> Text,
        home_id -> Text,
        key_ids -> Text,
        updated_at -> Timestamp,
    }
}

diesel::table! {
    device_units (serial) {
        serial -> Text,
        model -> Text,
        code_hash -> Text,
        created_at -> Timestamp,
        updated_at -> Timestamp,
        home_id -> Nullable<Text>,
        device_id -> Nullable<Text>,
        claimed_at -> Nullable<Timestamp>,
        pins -> Nullable<Text>,
        active_low -> Nullable<Text>,
    }
}

diesel::table! {
    email_codes (id) {
        id -> Text,
        email -> Text,
        purpose -> Text,
        code_hash -> Text,
        attempts -> Integer,
        created_at -> Timestamp,
        expires_at -> Timestamp,
        consumed_at -> Nullable<Timestamp>,
    }
}

diesel::allow_tables_to_appear_in_same_query!(
    automation_settings,
    automations,
    commands,
    device_events,
    device_firmware,
    device_logins,
    device_logs,
    device_migrations,
    device_ota_keys,
    device_health,
    device_sketch,
    device_states,
    device_units,
    email_codes,
    firmware_builds,
    firmware_rollouts,
    health_issues,
    home_invites,
    home_members,
    home_wifi,
    integration_devices,
    integrations,
    invite_emails,
    lan_neighbors,
    managed_devices,
    member_access,
    ota_events,
    presence_people,
    presence_scanners,
    retired_device_logins,
    rollout_devices,
    sensor_readings,
    sensor_rollups,
    sensor_series,
    sync_tombstones,
    template_components,
    templates,
    users,
);
