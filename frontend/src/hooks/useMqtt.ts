import { useCallback, useEffect, useRef, useState } from 'react';
import mqtt, { MqttClient } from 'mqtt';

export type Messages = Record<string, string>;
export type Timestamps = Record<string, number>;
export type MqttPublish = (topic: string, message: string) => void;

/** Back in the foreground after this long quiet: check the connection. */
const QUIET_AFTER_MS = 20_000;
/** The broker echoes our own probe back (we subscribe to home/{home}/#). */
const PROBE_TIMEOUT_MS = 3_000;

/**
 * Live MQTT for the web app. Signs in as the account (`userId` +
 * `mqttSecret`) and follows the home's topics: `homeId` is the shared home's
 * owner id, defaulting to `userId` for an account's own home.
 */
export function useMqtt(userId: string | undefined, mqttSecret: string | undefined, homeId?: string) {
  const clientRef = useRef<MqttClient | null>(null);
  const [connected, setConnected] = useState(false);
  const [messages, setMessages] = useState<Messages>({});
  const [timestamps, setTimestamps] = useState<Timestamps>({});

  useEffect(() => {
    const home = homeId ?? userId;
    if (!userId || !mqttSecret || !home) return;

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
      client.subscribe(`home/${home}/#`, (err) => {
        if (err) console.error('[MQTT] subscribe error:', err);
      });
    });

    const probeTopic = `home/${home}/app/probe`;
    client.on('message', (topic, payload) => {
      lastHeard = Date.now();
      if (topic === probeTopic) return;
      setMessages(prev => ({ ...prev, [topic]: payload.toString() }));
      setTimestamps(prev => ({ ...prev, [topic]: Date.now() }));
    });

    client.on('error', (err) => console.error('[MQTT] error:', err));
    client.on('close', () => setConnected(false));
    client.on('disconnect', () => setConnected(false));

    // A tab that was asleep (laptop lid, phone screen) can hold a dead socket
    // for a minute or more before keepalive notices, with every device shown
    // offline. Coming back to it after a quiet spell, publish a probe the
    // broker echoes back; no echo means the socket is dead, so drop it and
    // reconnect. Dropping `connected` first makes the page re-ping its devices
    // once it's back. While mqtt.js is already reconnecting, leave it be.
    let probing = false;
    const resume = () => {
      if (probing || document.visibilityState !== 'visible') return;
      if (!client.connected || Date.now() - lastHeard < QUIET_AFTER_MS) return;
      probing = true;
      const sent = Date.now();
      client.publish(probeTopic, String(sent));
      setTimeout(() => {
        probing = false;
        if (lastHeard >= sent || clientRef.current !== client) return;
        setConnected(false);
        client.end(true, {}, () => client.reconnect());
      }, PROBE_TIMEOUT_MS);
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
  }, [userId, homeId]); // eslint-disable-line react-hooks/exhaustive-deps

  const publish = useCallback<MqttPublish>((topic: string, message: string) => {
    clientRef.current?.publish(topic, message, (err) => {
      if (err) console.error('[MQTT] publish error:', err);
    });
  }, []);

  return { connected, messages, timestamps, publish };
}
