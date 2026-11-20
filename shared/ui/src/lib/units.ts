'use client';

/**
 * Units we sell, set up from the QR label on the box (backend/src/products):
 * the label opens /setup?c=<code>, which adds the unit to the home and sends
 * it Wi-Fi over Bluetooth.
 */

import { api } from './api';

export type UnitInfo = {
  model: string;
  /** "Smart Socket" */
  name: string;
  /** What the unit advertises over Bluetooth while it waits for Wi-Fi. */
  ble_name: string;
  /** Already in a home… */
  claimed: boolean;
  /** …the signed-in person's (setting it up again is allowed). */
  in_your_home: boolean;
};

export type ClaimedUnit = {
  device: { id: string; name: string; template_id: string | null };
  /** The unit's own MQTT login and the home's LAN key, to send it over Bluetooth. */
  device_login: { user: string; secret: string; lan_key: string };
  room: { id: string; name: string } | null;
  model: string;
  name: string;
  ble_name: string;
  /** False when it was already in this home. */
  created: boolean;
};

/** Crockford base32, as the backend issues them. */
const CODE_CHARS = /^[0-9A-HJKMNP-TV-Z]{12}$/;

/**
 * The setup code in whatever was scanned or typed: the label's URL
 * (`…/setup?c=…`) or the printed `ABCD-EFGH-JKMN`. Case, spaces and dashes
 * don't matter, and O / I / L read as 0 / 1 / 1 (as on the server).
 * Null if it can't be one.
 */
export function parseSetupCode(input: string): string | null {
  let text = input.trim();
  try {
    const c = new URL(text).searchParams.get('c');
    if (c) text = c;
  } catch {
    // Not a URL: the printed code.
  }
  const code = text
    .toUpperCase()
    .replace(/[\s-]/g, '')
    .replace(/O/g, '0')
    .replace(/[IL]/g, '1');
  return CODE_CHARS.test(code) ? code : null;
}

/** `ABCDEFGHJKMN` → `ABCD-EFGH-JKMN`, as printed on the label. */
export function formatSetupCode(code: string): string {
  return code.match(/.{1,4}/g)?.join('-') ?? code;
}

export async function lookupUnit(code: string): Promise<UnitInfo> {
  const res = await api.post('/units/lookup', { code });
  return res.data;
}

export type RoomChoice = { room_id: string } | { room_name: string } | Record<string, never>;

export async function claimUnit(code: string, room: RoomChoice, name?: string): Promise<ClaimedUnit> {
  const res = await api.post('/units/claim', { code, ...room, name: name?.trim() || undefined });
  return res.data;
}

/**
 * The Bluetooth name in a wall panel's setup QR (com.nexora.app://add?ble=<name>,
 * shown on the panel's own screen: it has no printed label or setup code), or
 * null if `input` isn't one.
 */
export function parsePanelLink(input: string): string | null {
  const text = input.trim();
  if (!text.startsWith('com.nexora.app://add')) return null;
  try {
    return new URL(text).searchParams.get('ble') || null;
  } catch {
    return null;
  }
}
