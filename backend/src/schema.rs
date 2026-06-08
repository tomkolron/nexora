// @generated automatically by Diesel CLI.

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
