import { useCallback, useEffect, useRef, useState } from 'react';
import mqtt, { MqttClient } from 'mqtt';

export type Messages = Record<string, string>;

export function useMqtt(
  userId: string | undefined,
  mqttUser: string | undefined,
  mqttPassword: string | undefined,
) {
  const clientRef = useRef<MqttClient | null>(null);
  const [connected, setConnected] = useState(false);
  const [messages, setMessages] = useState<Messages>({});

  useEffect(() => {
    if (!userId || !mqttUser || !mqttPassword) return;

    const brokerUrl = process.env.NEXT_PUBLIC_MQTT_URL!;

    console.log('[MQTT] connecting to', brokerUrl, 'as', mqttUser);

    const client = mqtt.connect(brokerUrl, {
      username: mqttUser,
      password: mqttPassword,
      clientId: `nexora-web-${userId.slice(0, 8)}-${Date.now()}`,
      clean: true,
    });

    client.on('connect', () => {
      console.log('[MQTT] connected');
      setConnected(true);
      const topic = `home/${userId}/#`;
      client.subscribe(topic, (err) => {
        if (err) console.error('[MQTT] subscribe error:', err);
        else console.log('[MQTT] subscribed to', topic);
      });
    });

    client.on('message', (topic, payload) => {
      const value = payload.toString();
      console.log('[MQTT] message:', topic, value);
      setMessages(prev => ({ ...prev, [topic]: value }));
    });

    client.on('error', (err) => console.error('[MQTT] error:', err));
    client.on('close', () => { console.log('[MQTT] closed'); setConnected(false); });
    client.on('disconnect', () => { console.log('[MQTT] disconnected'); setConnected(false); });

    clientRef.current = client;

    return () => {
      console.log('[MQTT] cleanup');
      client.end();
      clientRef.current = null;
      setConnected(false);
    };
  }, [userId, mqttUser, mqttPassword]);

  const publish = useCallback((topic: string, message: string) => {
    if (!clientRef.current) {
      console.warn('[MQTT] publish called but client is null');
      return;
    }
    console.log('[MQTT] publishing:', topic, message);
    clientRef.current.publish(topic, message, (err) => {
      if (err) console.error('[MQTT] publish error:', err);
    });
  }, []);

  return { connected, messages, publish };
}
