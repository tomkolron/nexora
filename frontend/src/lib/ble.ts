// Unified BLE provisioning — works on web (Web Bluetooth) and native (Capacitor).
// Install @capacitor-community/bluetooth-le for native support.

import { isNative } from './mobileSession';
import { Preferences } from '@capacitor/preferences';

// ── UUIDs — must match NexoraBLEProv.h ────────────────────────────────────────

export const PROV_SVC  = '4e585200-4f54-4120-8000-00805f9b34fb';
export const SSID_CHAR = '4e585201-4f54-4120-8000-00805f9b34fb';
export const PASS_CHAR = '4e585202-4f54-4120-8000-00805f9b34fb';
export const CMIT_CHAR = '4e585203-4f54-4120-8000-00805f9b34fb';
export const DID_CHAR  = '4e585204-4f54-4120-8000-00805f9b34fb';
export const MUSR_CHAR = '4e585205-4f54-4120-8000-00805f9b34fb';
export const MPAS_CHAR = '4e585206-4f54-4120-8000-00805f9b34fb';
export const BRKR_CHAR = '4e585207-4f54-4120-8000-00805f9b34fb';
export const MPRT_CHAR = '4e585208-4f54-4120-8000-00805f9b34fb';

// ── Session interface ─────────────────────────────────────────────────────────

export interface BleSession {
  deviceName: string;
  /** Write a value to a characteristic.
   *  If the characteristic doesn't exist and required=false, silently skips.
   *  Any other error (write failure, disconnection) always throws. */
  write(charUUID: string, value: string, required?: boolean): Promise<void>;
  disconnect(): Promise<void>;
}

// ── Public entry point ────────────────────────────────────────────────────────

// Electron sets window.electronBridge in the preload script.
// @capacitor-community/bluetooth-le has no Electron implementation, so we use
// the Web Bluetooth API that Electron's Chromium provides instead.
const isElectron = () => typeof window !== 'undefined' && !!(window as any).electronBridge;

export async function bleConnect(): Promise<BleSession> {
  if (isNative() && !isElectron()) return connectNative();
  return connectWeb();
}

export function isBleAvailable(): boolean {
  if (isNative() && !isElectron()) return true;
  return typeof navigator !== 'undefined' && 'bluetooth' in navigator;
}

// ── WiFi credential storage (persists across sessions on native) ──────────────

export async function saveProvWifi(ssid: string, pass: string): Promise<void> {
  if (isNative()) {
    await Promise.all([
      Preferences.set({ key: 'prov_wifi_ssid', value: ssid }),
      Preferences.set({ key: 'prov_wifi_pass', value: pass }),
    ]);
  } else {
    try { localStorage.setItem('nexora_ota_wifi', JSON.stringify({ wifiSsid: ssid, wifiPass: pass })); }
    catch { /* ignore */ }
  }
}

export async function loadProvWifi(): Promise<{ ssid: string; pass: string }> {
  if (isNative()) {
    const [s, p] = await Promise.all([
      Preferences.get({ key: 'prov_wifi_ssid' }),
      Preferences.get({ key: 'prov_wifi_pass' }),
    ]);
    return { ssid: s.value ?? '', pass: p.value ?? '' };
  }
  try {
    const raw = localStorage.getItem('nexora_ota_wifi');
    if (raw) {
      const { wifiSsid, wifiPass } = JSON.parse(raw) as { wifiSsid?: string; wifiPass?: string };
      return { ssid: wifiSsid ?? '', pass: wifiPass ?? '' };
    }
  } catch { /* ignore */ }
  return { ssid: '', pass: '' };
}

// ── Web Bluetooth ─────────────────────────────────────────────────────────────

async function connectWeb(): Promise<BleSession> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const bt = (navigator as any).bluetooth;
  const device = await bt.requestDevice({
    filters: [{ services: [PROV_SVC] }],
    optionalServices: [PROV_SVC],
  });
  const server = await device.gatt.connect();
  const svc    = await server.getPrimaryService(PROV_SVC);
  const enc    = new TextEncoder();

  return {
    deviceName: device.name ?? 'Nexora device',
    async write(charUUID, value, required = false) {
      let char;
      try { char = await svc.getCharacteristic(charUUID); }
      catch { if (required) throw new Error(`Characteristic ${charUUID} not found`); return; }
      await char.writeValueWithResponse(enc.encode(value));
    },
    async disconnect() {
      try { device.gatt.disconnect(); } catch { /* ignore */ }
    },
  };
}

// ── Native BLE (Capacitor — requires @capacitor-community/bluetooth-le) ───────

async function connectNative(): Promise<BleSession> {
  // Dynamic import so the web build doesn't hard-fail if the package isn't present.
  const { BleClient } = await import('@capacitor-community/bluetooth-le');
  await BleClient.initialize({ androidNeverForLocation: true });

  const device = await BleClient.requestDevice({ services: [PROV_SVC] });
  await BleClient.connect(device.deviceId);

  const enc = new TextEncoder();
  return {
    deviceName: device.name ?? 'Nexora device',
    async write(charUUID, value, required = false) {
      try {
        const buf = enc.encode(value);
        await BleClient.write(device.deviceId, PROV_SVC, charUUID, new DataView(buf.buffer));
      } catch (e) {
        const msg = (e as Error).message ?? '';
        if (!required && (msg.toLowerCase().includes('not found') || msg.toLowerCase().includes('gatt'))) return;
        throw e;
      }
    },
    async disconnect() {
      try { await BleClient.disconnect(device.deviceId); } catch { /* ignore */ }
    },
  };
}
