import { useCallback, useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen, UnlistenFn } from '@tauri-apps/api/event';

export type Messages = Record<string, string>;
export type Timestamps = Record<string, number>;
export type MqttPublish = (topic: string, message: string) => void;

interface MqttMessagePayload {
  topic: string;
  payload: string;
}

export function useMqtt(
  userId: string | undefined,
  mqttSecret: string | undefined,
  brokerHost?: string,
  brokerPort?: number,
  brokerTls?: boolean,
  mqttUrl?: string,
) {
  const [connected, setConnected] = useState(false);
  const [messages, setMessages] = useState<Messages>({});
  const [timestamps, setTimestamps] = useState<Timestamps>({});
  const cleanupRef = useRef<UnlistenFn[]>([]);

  useEffect(() => {
    if (!userId || !mqttSecret) return;

    const brokerUrl = mqttUrl
      ?? (brokerHost
        ? `${brokerTls ? 'mqtts' : 'mqtt'}://${brokerHost}:${brokerPort ?? 1883}`
        : (process.env.NEXT_PUBLIC_MQTT_URL ?? 'mqtt://localhost:1883'));
    console.log('[MQTT] connecting to', brokerUrl);
    let mounted = true;
    const fns: UnlistenFn[] = [];

    (async () => {
      // Register event listeners before invoking connect so no messages are missed.
      fns.push(
        await listen<MqttMessagePayload>('mqtt://message', (e) => {
          if (!mounted) return;
          const { topic, payload } = e.payload;
          setMessages((prev) => ({ ...prev, [topic]: payload }));
          setTimestamps((prev) => ({ ...prev, [topic]: Date.now() }));
        }),
        await listen('mqtt://connected', () => { if (mounted) setConnected(true); }),
        await listen('mqtt://disconnected', () => { if (mounted) setConnected(false); }),
      );

      try {
        await invoke('mqtt_connect', { url: brokerUrl, userId, mqttSecret });
      } catch (e) {
        console.error('[MQTT] connect error:', e);
      }
    })();

    cleanupRef.current = fns;
    return () => {
      mounted = false;
      fns.forEach((fn) => fn());
      invoke('mqtt_disconnect').catch(() => {});
      setConnected(false);
    };
  }, [userId, mqttSecret, brokerHost, brokerPort, brokerTls, mqttUrl]);

  const publish = useCallback<MqttPublish>((topic, message) => {
    invoke('mqtt_publish', { topic, payload: message }).catch((e) =>
      console.error('[MQTT] publish error:', e),
    );
  }, []);

  return { connected, messages, timestamps, publish };
}
