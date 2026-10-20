use rumqttc::{AsyncClient, QoS};

pub async fn publish_sync_available(mqtt: &AsyncClient, user_id: &str) {
    let topic = format!("home/{user_id}/sync");
    let payload = serde_json::json!({
        "type": "sync_available",
        "server_time": chrono::Utc::now().to_rfc3339(),
    });

    if let Err(e) = mqtt
        .publish(
            topic,
            QoS::AtLeastOnce,
            false,
            payload.to_string().into_bytes(),
        )
        .await
    {
        log::warn!("[sync] failed to publish sync notification: {e}");
    }
}
