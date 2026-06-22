import { useCallback, useEffect, useRef, useState } from 'react';
import mqtt, { MqttClient } from 'mqtt';

export type Messages = Record<string, string>;
export type Timestamps = Record<string, number>;
export type MqttPublish = (topic: string, message: string) => void;

const electronMqtt = () =>
  typeof window !== 'undefined' ? (window as any).electronBridge?.mqtt : undefined;

export function useMqtt(userId: string | undefined, mqttSecret: string | undefined) {
  const clientRef = useRef<MqttClient | null>(null);
  const [connected, setConnected] = useState(false);
  const [messages, setMessages] = useState<Messages>({});
  const [timestamps, setTimestamps] = useState<Timestamps>({});

  useEffect(() => {
    if (!userId || !mqttSecret) return;

    const bridge = electronMqtt();
    if (bridge) {
      // Electron: run MQTT in the main process via IPC (avoids renderer WebSocket issues).
      bridge.connect(
        process.env.NEXT_PUBLIC_MQTT_URL!,
        userId,
        mqttSecret,
        `nexora-web-${userId.slice(0, 8)}-${Date.now()}`,
      );

      const offConnected = bridge.onConnected((conn: boolean) => setConnected(conn));
      const offMessage = bridge.onMessage((topic: string, payload: string) => {
        setMessages(prev => ({ ...prev, [topic]: payload }));
        setTimestamps(prev => ({ ...prev, [topic]: Date.now() }));
      });

      return () => {
        offConnected();
        offMessage();
        bridge.end();
        setConnected(false);
      };
    }

    // Browser / mobile: direct WebSocket MQTT
    const brokerUrl = process.env.NEXT_PUBLIC_MQTT_URL!;
    const client = mqtt.connect(brokerUrl, {
      username: userId,
      password: mqttSecret,
      clientId: `nexora-web-${userId.slice(0, 8)}-${Date.now()}`,
      clean: true,
    });

    client.on('connect', () => {
      setConnected(true);
      client.subscribe(`home/${userId}/#`, (err) => {
        if (err) console.error('[MQTT] subscribe error:', err);
      });
    });

    client.on('message', (topic, payload) => {
      setMessages(prev => ({ ...prev, [topic]: payload.toString() }));
      setTimestamps(prev => ({ ...prev, [topic]: Date.now() }));
    });

    client.on('error', (err) => console.error('[MQTT] error:', err));
    client.on('close', () => setConnected(false));
    client.on('disconnect', () => setConnected(false));

    clientRef.current = client;
    return () => {
      client.end();
      clientRef.current = null;
      setConnected(false);
    };
  }, [userId]);

  const publish = useCallback<MqttPublish>((topic: string, message: string) => {
    const bridge = electronMqtt();
    if (bridge) {
      bridge.publish(topic, message);
      return;
    }
    clientRef.current?.publish(topic, message, (err) => {
      if (err) console.error('[MQTT] publish error:', err);
    });
  }, []);

  return { connected, messages, timestamps, publish };
}
