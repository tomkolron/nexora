// @generated automatically by Diesel CLI.

diesel::table! {
    device_states (user_id, device_id) {
        user_id -> Text,
        device_id -> Text,
        state -> Text,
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
    }
}

diesel::joinable!(device_states -> users (user_id));

diesel::allow_tables_to_appear_in_same_query!(
    device_states,
    users,
);
