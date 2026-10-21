import { useCallback, useEffect, useRef, useState } from 'react';
import mqtt, { MqttClient } from 'mqtt';

export type Messages = Record<string, string>;
export type Timestamps = Record<string, number>;
export type MqttPublish = (topic: string, message: string) => void;

/** Back in the foreground with nothing heard for this long: reconnect. */
const STALE_AFTER_MS = 20_000;

export function useMqtt(userId: string | undefined, mqttSecret: string | undefined) {
  const clientRef = useRef<MqttClient | null>(null);
  const [connected, setConnected] = useState(false);
  const [messages, setMessages] = useState<Messages>({});
  const [timestamps, setTimestamps] = useState<Timestamps>({});

  useEffect(() => {
    if (!userId || !mqttSecret) return;

    const brokerUrl = process.env.NEXT_PUBLIC_MQTT_URL!;
    const client = mqtt.connect(brokerUrl, {
      username: userId,
      password: mqttSecret,
      clientId: `nexora-web-${userId.slice(0, 8)}-${Date.now()}`,
      clean: true,
    });

    let lastHeard = Date.now();
    client.on('connect', () => {
      lastHeard = Date.now();
      setConnected(true);
      client.subscribe(`home/${userId}/#`, (err) => {
        if (err) console.error('[MQTT] subscribe error:', err);
      });
    });

    client.on('message', (topic, payload) => {
      lastHeard = Date.now();
      setMessages(prev => ({ ...prev, [topic]: payload.toString() }));
      setTimestamps(prev => ({ ...prev, [topic]: Date.now() }));
    });

    client.on('error', (err) => console.error('[MQTT] error:', err));
    client.on('close', () => setConnected(false));
    client.on('disconnect', () => setConnected(false));

    // A tab that was asleep (laptop lid, phone screen) can hold a dead socket
    // for a minute or more before keepalive notices, with every device shown
    // offline. Coming back to it, reconnect if it has gone quiet; dropping
    // `connected` first makes the page re-ping its devices once it's back.
    const resume = () => {
      if (document.visibilityState !== 'visible') return;
      if (client.connected && Date.now() - lastHeard < STALE_AFTER_MS) return;
      lastHeard = Date.now();
      setConnected(false);
      client.reconnect();
    };
    document.addEventListener('visibilitychange', resume);
    window.addEventListener('online', resume);

    clientRef.current = client;
    return () => {
      document.removeEventListener('visibilitychange', resume);
      window.removeEventListener('online', resume);
      client.end();
      clientRef.current = null;
      setConnected(false);
    };
  }, [userId]);

  const publish = useCallback<MqttPublish>((topic: string, message: string) => {
    clientRef.current?.publish(topic, message, (err) => {
      if (err) console.error('[MQTT] publish error:', err);
    });
  }, []);

  return { connected, messages, timestamps, publish };
}
