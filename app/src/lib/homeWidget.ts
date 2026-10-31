// The Android home-screen widget (app/src-tauri/plugins/widget). It runs
// while the app is closed, so the app hands it what it needs up front: the
// lights picked in Settings, the session for the cloud path, and the home's
// LAN secret and device addresses for switching over the home Wi-Fi. On other
// platforms every call here does nothing.

import { invoke } from '@tauri-apps/api/core';
import { load } from '@tauri-apps/plugin-store';
import type { CatalogDevice } from '@/lib/commands';

/** Lights the widget can hold; it lays them out two by three. */
export const WIDGET_MAX_LIGHTS = 6;

/** A light the user picked, as the widget needs it before its first refresh. */
export type WidgetLight = {
  id: string;
  name: string;
  room: string;
  kind: string;
  deviceId: string;
  cmdKey: string;
};

const STORE_FILE = 'nexora-widget.json';
const LIGHTS_KEY = 'lights';

// The Tauri Android webview always says "Android" in its user agent (see googleAuth.ts).
export const widgetSupported = (): boolean =>
  typeof navigator !== 'undefined' && /android/i.test(navigator.userAgent);

/** Room components the widget can switch: the plain on/off ones. */
export const isWidgetLight = (d: Pick<CatalogDevice, 'componentType'>): boolean =>
  d.componentType === 'toggle' || d.componentType === 'dimmer';

export const toWidgetLight = (d: CatalogDevice): WidgetLight => ({
  id: d.key,
  name: d.name,
  room: d.roomName,
  kind: d.componentType,
  deviceId: d.deviceId,
  cmdKey: d.cmdSuffix ?? 'cmd',
});

async function configure(config: Record<string, unknown>): Promise<void> {
  if (!widgetSupported()) return;
  try {
    await invoke('plugin:nexora-widget|configure', { config });
  } catch (e) {
    console.warn('[widget] configure failed', e);
  }
}

/** The lights picked for the widget, in its order. */
export async function loadWidgetLights(): Promise<WidgetLight[]> {
  if (!widgetSupported()) return [];
  const store = await load(STORE_FILE);
  return (await store.get<WidgetLight[]>(LIGHTS_KEY)) ?? [];
}

export async function saveWidgetLights(lights: WidgetLight[]): Promise<void> {
  if (!widgetSupported()) return;
  const picked = lights.slice(0, WIDGET_MAX_LIGHTS);
  const store = await load(STORE_FILE);
  await store.set(LIGHTS_KEY, picked);
  await store.save();
  await configure({ lights: picked });
}

/** The session the widget's cloud path signs in with (null: signed out). */
export function setWidgetToken(token: string | null): Promise<void> {
  return configure({ token });
}

/**
 * Who the widget acts for. `lanSecret` is only the owner's (see lanSecretOf);
 * other members' widgets go through the cloud, as their app does.
 */
export function setWidgetAccount(account: { apiUrl: string; homeId: string; lanSecret: string | null }): Promise<void> {
  return configure(account);
}

/** Sign-out: the widget forgets the session and its lights. */
export async function clearWidget(): Promise<void> {
  if (!widgetSupported()) return;
  try {
    const store = await load(STORE_FILE);
    await store.delete(LIGHTS_KEY);
    await store.save();
    await invoke('plugin:nexora-widget|clear');
  } catch (e) {
    console.warn('[widget] clear failed', e);
  }
}

// Addresses already handed over, so rediscovery every few seconds stays quiet.
const sentEndpoints = new Map<string, string>();

/** Where a device answered on the LAN, for the widget's next tap at home. */
export function setWidgetEndpoint(deviceId: string, ip: string, port: number): void {
  const addr = `${ip}:${port}`;
  if (!ip || sentEndpoints.get(deviceId) === addr) return;
  sentEndpoints.set(deviceId, addr);
  void configure({ endpoints: { [deviceId]: { ip, port } } });
}
