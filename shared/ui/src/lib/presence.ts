'use client';

// Presence detection — API client and pairing helpers.
//
// Presence lives entirely on the server: the ESP nodes probe, the backend
// decides, and this module only reads and edits configuration. Nothing here is
// part of the local-first sync set, so it calls the API directly rather than
// going through `mutations`.

import { api } from './api';

// ── Types ─────────────────────────────────────────────────────────────────────

export type PresenceState = 'home' | 'away';

export type PresenceSubject = {
  subject: string;
  mac: string;
  last_known_ip: string;
  /** Unix seconds, or null if never seen. */
  last_seen: number | null;
  state: PresenceState;
};

export type PresenceAutomation = {
  enabled: boolean;
  subject: string;
  /** Component ids — the same stable key commands use. */
  turn_off_on_away: string[];
  turn_on_on_home: string[];
  away_delay_secs: number;
  require_dark: boolean;
  require_room_empty: boolean;
};

export type PresenceLocation = { latitude: number; longitude: number };

export type PresenceSettings = {
  subject: PresenceSubject | null;
  automation: PresenceAutomation;
  location: PresenceLocation | null;
};

/** One host seen on the subnet by the fallback picker. */
export type SweepEntry = {
  ip: string;
  mac: string;
  /** Locally-administered bit set — a randomized address, so likely a phone. */
  randomized: boolean;
  vendor: string | null;
};

export const DEFAULT_AWAY_DELAY_SECS = 600;

// ── Reads ─────────────────────────────────────────────────────────────────────

export async function getPresence(): Promise<PresenceSettings> {
  const res = await api.get('/presence');
  return res.data;
}

// ── Pairing ───────────────────────────────────────────────────────────────────

/**
 * The app's own address on the home network, or null when it cannot be read.
 *
 * Only available in the native shell — a browser has no access to local
 * interfaces, so the web build falls back to the subnet picker.
 */
export async function localIp(): Promise<string | null> {
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    return (await invoke<string | null>('lan_local_ip')) ?? null;
  } catch {
    return null;
  }
}

export class PairingError extends Error {}

/**
 * Pairs the phone by reporting its own address for the nodes to resolve.
 *
 * The ARP reply for the app's own address *is* the phone, by construction —
 * there is no device list and nothing for the user to disambiguate.
 */
export async function pairPhone(ip: string): Promise<PresenceSubject> {
  try {
    const res = await api.post('/presence/pair', { ip });
    return res.data;
  } catch (err: unknown) {
    throw new PairingError(errorMessage(err));
  }
}

/** Pairs against an entry chosen from the subnet picker. */
export async function pickPhone(mac: string, ip: string): Promise<PresenceSubject> {
  try {
    const res = await api.post('/presence/pick', { mac, ip });
    return res.data;
  } catch (err: unknown) {
    throw new PairingError(errorMessage(err));
  }
}

export async function unpairPhone(): Promise<void> {
  await api.delete('/presence/subject');
}

/**
 * Re-resolves the stored address in the background.
 *
 * Called whenever the app opens on home WiFi. This is what keeps the pairing
 * alive across Android MAC rotation, a factory reset, or a new phone, so the
 * user never runs into a feature that quietly stopped working. Failures are
 * swallowed: it is an optimisation, not something the user asked for.
 */
export async function refreshPairing(): Promise<void> {
  try {
    const ip = await localIp();
    if (!ip) return;
    await api.post('/presence/refresh', { ip });
  } catch {
    /* silent by design */
  }
}

/** Enumerates the subnet for the manual picker. Slow — several seconds. */
export async function sweepSubnet(): Promise<SweepEntry[]> {
  const res = await api.post('/presence/sweep');
  return res.data.entries ?? [];
}

// ── Writes ────────────────────────────────────────────────────────────────────

export type AutomationInput = Omit<PresenceAutomation, 'subject'> & {
  latitude?: number | null;
  longitude?: number | null;
};

export async function saveAutomation(input: AutomationInput): Promise<PresenceAutomation> {
  try {
    const res = await api.put('/presence/automation', input);
    return res.data;
  } catch (err: unknown) {
    throw new PairingError(errorMessage(err));
  }
}

// ── Presentation ──────────────────────────────────────────────────────────────

/** Extracts the server's message, which is written for the user to read. */
function errorMessage(err: unknown): string {
  const e = err as { response?: { data?: { error?: string } } };
  return e?.response?.data?.error ?? 'Something went wrong. Please try again.';
}

/** Last three octets are enough to recognise a phone without showing all of it. */
export function shortMac(mac: string): string {
  const parts = mac.split(':');
  return parts.length === 6 ? parts.slice(3).join(':') : mac;
}

export function formatLastSeen(unixSeconds: number | null): string {
  if (!unixSeconds) return 'Never seen';
  const secs = Math.max(0, Math.floor(Date.now() / 1000 - unixSeconds));
  if (secs < 90) return 'Just now';
  const mins = Math.round(secs / 60);
  if (mins < 60) return `${mins} min ago`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `${hours} hour${hours === 1 ? '' : 's'} ago`;
  const days = Math.round(hours / 24);
  return `${days} day${days === 1 ? '' : 's'} ago`;
}

export const minutesFromSecs = (secs: number): number => Math.round(secs / 60);
export const secsFromMinutes = (mins: number): number => Math.round(mins * 60);

/**
 * Whether the master toggle may be switched on.
 *
 * An automation that controls nothing looks broken and generates a support
 * question, so the toggle stays locked until something is selected.
 */
export function canEnable(a: Pick<PresenceAutomation, 'turn_off_on_away' | 'turn_on_on_home'>): boolean {
  return a.turn_off_on_away.length > 0 || a.turn_on_on_home.length > 0;
}
