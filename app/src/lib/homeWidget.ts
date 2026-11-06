// The Android home-screen widget (app/src-tauri/plugins/widget). It runs
// while the app is closed, so the app hands it what it needs up front: the
// lights and commands picked in Settings, the session for the cloud path, and
// the home's LAN secret and device addresses for switching over the home
// Wi-Fi. On other platforms every call here does nothing.

import { invoke } from '@tauri-apps/api/core';
import { load } from '@tauri-apps/plugin-store';
import type { CatalogDevice, Command } from '@/lib/commands';
import type { TemplateComponent } from '@/lib/api';

/** Tiles the widget can hold; it lays them out two to a row, up to four rows. */
export const WIDGET_MAX_LIGHTS = 8;

/** One switch of a command, as the widget sends it over the home Wi-Fi. */
export type WidgetAction = {
  componentId: string;
  deviceId: string;
  key: string;
  payload: string;
  on: boolean;
};

/** A light or command the user picked, as the widget needs it before its first refresh. */
export type WidgetLight = {
  id: string;
  name: string;
  room: string;
  kind: string;
  deviceId: string;
  cmdKey: string;
  /** Absent on picks saved before commands could be added: a light. */
  type?: 'light' | 'command';
  icon?: string;
  color?: string;
  actions?: WidgetAction[];
  /** Every switch of the command is in `actions` (ACs aren't: see below). */
  allLan?: boolean;
};

const STORE_FILE = 'nexora-widget.json';
const LIGHTS_KEY = 'lights';

// The Tauri Android webview always says "Android" in its user agent (see googleAuth.ts).
export const widgetSupported = (): boolean =>
  typeof navigator !== 'undefined' && /android/i.test(navigator.userAgent);

/** Room components the widget can switch: the plain on/off ones. */
export const isWidgetLight = (d: Pick<CatalogDevice, 'componentType'>): boolean =>
  d.componentType === 'toggle' || d.componentType === 'dimmer';

/** Room components the widget shows a reading for. */
export const isWidgetReading = (c: Pick<TemplateComponent, 'component_type'>): boolean =>
  c.component_type === 'gauge' || c.component_type === 'sensor';

/** A gauge or sensor as a widget tile: read from the cloud, never switched. */
export const toWidgetReading = (c: TemplateComponent, roomName: string): WidgetLight => ({
  id: c.id,
  name: c.label,
  room: roomName,
  kind: c.component_type,
  deviceId: '',
  cmdKey: '',
});

export const toWidgetLight = (d: CatalogDevice): WidgetLight => ({
  id: d.key,
  name: d.name,
  room: d.roomName,
  kind: d.componentType,
  deviceId: d.deviceId,
  cmdKey: d.cmdSuffix ?? 'cmd',
});

/**
 * A command as a widget tile. Lights, dimmers and TV power go in `actions` the
 * way applyCommand sends them, so the widget can send them over the LAN
 * itself. An AC needs its whole IR state, which only the app tracks; neither
 * the widget nor the server's command run can switch one.
 */
export function toWidgetCommand(cmd: Command, catalog: Record<string, CatalogDevice>): WidgetLight {
  const actions: WidgetAction[] = [];
  let allLan = true;
  Object.entries(cmd.actions).forEach(([key, target]) => {
    const dev = catalog[key];
    if (!dev) return; // Gone: it switches nothing anywhere.
    const on = target === 'on';
    const base = { componentId: key, deviceId: dev.deviceId, on };
    if (dev.componentType === 'toggle') actions.push({ ...base, key: dev.cmdSuffix ?? 'cmd', payload: on ? 'ON' : 'OFF' });
    else if (dev.componentType === 'dimmer') actions.push({ ...base, key: dev.cmdSuffix ?? 'cmd', payload: on ? '100' : '0' });
    else if (dev.componentType === 'tv') actions.push({ ...base, key: `${dev.topicSuffix}/power_cmd`, payload: on ? 'ON' : 'OFF' });
    else allLan = false;
  });
  return {
    id: cmd.id, name: cmd.name, room: '', kind: 'command', deviceId: '', cmdKey: '',
    type: 'command', icon: cmd.icon, color: cmd.color, actions, allLan,
  };
}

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
  return ((await store.get<WidgetLight[]>(LIGHTS_KEY)) ?? []).slice(0, WIDGET_MAX_LIGHTS);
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
 * Who the widget acts for, and the LAN keys only the owner's app has (see
 * lanKeysOf): each device's own key, and `lanSecret` for devices set up
 * before device logins. Other members' widgets go through the cloud, as
 * their app does.
 */
export function setWidgetAccount(account: {
  apiUrl: string;
  homeId: string;
  lanSecret: string | null;
  lanKeys: Record<string, string>;
}): Promise<void> {
  return configure(account);
}

export type WidgetStatus = { placed: boolean; canPin: boolean };

/** Whether the widget is on the home screen, and whether the launcher can place it when asked. */
export async function widgetStatus(): Promise<WidgetStatus> {
  if (!widgetSupported()) return { placed: false, canPin: false };
  try {
    return await invoke<WidgetStatus>('plugin:nexora-widget|status');
  } catch (e) {
    console.warn('[widget] status failed', e);
    return { placed: false, canPin: false };
  }
}

/** Opens the launcher's "add to home screen" dialog for the widget. False when it can't. */
export async function requestWidgetPin(): Promise<boolean> {
  if (!widgetSupported()) return false;
  try {
    return (await invoke<{ requested: boolean }>('plugin:nexora-widget|request_pin')).requested;
  } catch (e) {
    console.warn('[widget] pin request failed', e);
    return false;
  }
}

/** How many tiles a first widget gets; the user adds more if they want. */
const STARTER_TILES = 4;

/**
 * Something to show on a widget that has nothing picked yet: the commands on
 * the home screen, then lights, up to four to start from.
 */
export function starterTiles(
  commands: Command[],
  catalog: Record<string, CatalogDevice>,
): WidgetLight[] {
  const tiles = commands.filter(c => c.show_on_home).map(c => toWidgetCommand(c, catalog));
  Object.values(catalog).filter(isWidgetLight).forEach(d => tiles.push(toWidgetLight(d)));
  return tiles.slice(0, STARTER_TILES);
}

/**
 * Has the widget re-read its lights (after `delayMs`, so a change made just
 * now has reached the server). Called when the app goes to the background:
 * the widget only refreshed on its own every half hour, so a light switched
 * in the app kept its old state there.
 */
export async function refreshWidget(delayMs = 1500): Promise<void> {
  if (!widgetSupported()) return;
  try {
    await invoke('plugin:nexora-widget|refresh', { delayMs });
  } catch (e) {
    console.warn('[widget] refresh failed', e);
  }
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
