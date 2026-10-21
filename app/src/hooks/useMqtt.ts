import { useCallback, useEffect, useSyncExternalStore } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen, UnlistenFn } from '@tauri-apps/api/event';

export type Messages = Record<string, string>;
export type Timestamps = Record<string, number>;
export type MqttPublish = (topic: string, message: string) => void;

interface MqttMessagePayload {
  topic: string;
  payload: string;
}

// The native side holds exactly one broker connection, so every useMqtt
// caller (the app shell and whichever page is open) shares it here. Before,
// each one connected on mount and disconnected on unmount: changing pages
// ran a disconnect and a connect concurrently, and when the disconnect landed
// last the app sat on a dead connection, every device "offline", until a
// reload.

/** How long the connection outlives its last user, so a page change keeps it. */
const RELEASE_AFTER_MS = 3_000;
/** Back in the foreground with nothing heard for this long: reconnect. */
const STALE_AFTER_MS = 20_000;

interface Shared {
  key: string;
  url: string;
  userId: string;
  secret: string;
  users: number;
  connected: boolean;
  messages: Messages;
  timestamps: Timestamps;
  lastHeard: number;
  unlisten: UnlistenFn[];
  releaseTimer: ReturnType<typeof setTimeout> | null;
}

let shared: Shared | null = null;
let version = 0;
const listeners = new Set<() => void>();
const notify = () => { version++; listeners.forEach(l => l()); };

function connectNative(s: Shared) {
  invoke('mqtt_connect', { url: s.url, userId: s.userId, mqttSecret: s.secret })
    .catch(e => console.error('[MQTT] connect error:', e));
}

function open(key: string, url: string, userId: string, secret: string): Shared {
  const s: Shared = {
    key, url, userId, secret, users: 0, connected: false,
    messages: {}, timestamps: {}, lastHeard: Date.now(), unlisten: [], releaseTimer: null,
  };
  shared = s;
  console.log('[MQTT] connecting to', url);
  // Listen before connecting so no retained message is missed.
  Promise.all([
    listen<MqttMessagePayload>('mqtt://message', e => {
      if (shared !== s) return;
      const { topic, payload } = e.payload;
      const now = Date.now();
      s.lastHeard = now;
      s.messages = { ...s.messages, [topic]: payload };
      s.timestamps = { ...s.timestamps, [topic]: now };
      notify();
    }),
    listen('mqtt://connected', () => {
      if (shared !== s) return;
      s.connected = true;
      s.lastHeard = Date.now();
      notify();
    }),
    listen('mqtt://disconnected', () => {
      if (shared !== s || !s.connected) return;
      s.connected = false;
      notify();
    }),
  ]).then(fns => {
    if (shared !== s) { fns.forEach(f => f()); return; }
    s.unlisten = fns;
    connectNative(s);
  });
  return s;
}

function close(s: Shared) {
  if (shared === s) shared = null;
  s.unlisten.forEach(f => f());
  invoke('mqtt_disconnect').catch(() => {});
  notify();
}

function acquire(key: string, url: string, userId: string, secret: string) {
  let s = shared;
  if (s && s.key !== key) { close(s); s = null; }
  if (!s) s = open(key, url, userId, secret);
  if (s.releaseTimer) { clearTimeout(s.releaseTimer); s.releaseTimer = null; }
  s.users++;
  return s;
}

function release(s: Shared) {
  s.users--;
  if (s.users > 0 || shared !== s) return;
  s.releaseTimer = setTimeout(() => { if (s.users === 0) close(s); }, RELEASE_AFTER_MS);
}

// Coming back from the background (a phone screen off, a laptop asleep), the
// socket may be dead without the native side knowing yet: reconnect if it
// has gone quiet, so devices answer again without a reload. Marking it
// disconnected first makes every page re-ping its devices once it's back.
if (typeof document !== 'undefined') {
  const resume = () => {
    const s = shared;
    if (!s || document.visibilityState !== 'visible') return;
    if (s.connected && Date.now() - s.lastHeard < STALE_AFTER_MS) return;
    s.connected = false;
    s.lastHeard = Date.now();
    notify();
    connectNative(s);
  };
  document.addEventListener('visibilitychange', resume);
  window.addEventListener('online', resume);
}

const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
const getVersion = () => version;

const NO_MESSAGES: Messages = {};
const NO_TIMESTAMPS: Timestamps = {};

export function useMqtt(
  userId: string | undefined,
  mqttSecret: string | undefined,
  brokerHost?: string,
  brokerPort?: number,
  brokerTls?: boolean,
  mqttUrl?: string,
) {
  const brokerUrl = mqttUrl
    ?? (brokerHost
      ? `${brokerTls ? 'mqtts' : 'mqtt'}://${brokerHost}:${brokerPort ?? 1883}`
      : (process.env.NEXT_PUBLIC_MQTT_URL ?? 'mqtt://localhost:1883'));
  const key = userId && mqttSecret ? `${brokerUrl}|${userId}|${mqttSecret}` : '';

  useEffect(() => {
    if (!key || !userId || !mqttSecret) return;
    const s = acquire(key, brokerUrl, userId, mqttSecret);
    return () => release(s);
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps

  useSyncExternalStore(subscribe, getVersion, getVersion);
  const s = shared && shared.key === key ? shared : null;

  const publish = useCallback<MqttPublish>((topic, message) => {
    invoke('mqtt_publish', { topic, payload: message }).catch((e) =>
      console.error('[MQTT] publish error:', e),
    );
  }, []);

  return {
    connected: s?.connected ?? false,
    messages: s?.messages ?? NO_MESSAGES,
    timestamps: s?.timestamps ?? NO_TIMESTAMPS,
    publish,
  };
}
