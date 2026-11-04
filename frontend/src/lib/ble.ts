// BLE provisioning over Web Bluetooth (web build). Native BLE lives in the
// Tauri app (app/); this module is web-only.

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
/** The home's LAN key (signs direct LAN control). */
export const LANK_CHAR = '4e585209-4f54-4120-8000-00805f9b34fb';
/** Read: the device's Wi-Fi Easy Connect (DPP) URI (see app/src/lib/ble.ts). */
export const DPP_CHAR  = '4e58520a-4f54-4120-8000-00805f9b34fb';

// ── Session interface ─────────────────────────────────────────────────────────

export interface BleSession {
  deviceName: string;
  /** Write a value to a characteristic.
   *  If the characteristic doesn't exist and required=false, silently skips.
   *  Any other error (write failure, disconnection) always throws. */
  write(charUUID: string, value: string, required?: boolean): Promise<void>;
  /** A characteristic's value; empty if the device doesn't have it. */
  read(charUUID: string): Promise<string>;
  disconnect(): Promise<void>;
}

/** Wi-Fi Easy Connect needs the Android app; a browser can't open Android's
 *  "Share Wi-Fi" sheet. */
export async function easyConnectStatus(): Promise<{ supported: boolean; reason: string | null }> {
  return { supported: false, reason: null };
}

export async function easyConnect(_uri: string): Promise<{ ok: boolean; error: string | null }> {
  throw new Error('Wi-Fi Easy Connect needs the Nexora Android app');
}

// ── Public entry point ────────────────────────────────────────────────────────

/** Pick a Nexora device nearby. With `name` ("Nexora DDEEFF", from a unit's
 *  QR label) the browser's picker lists only that unit. */
export async function bleConnect(name?: string): Promise<BleSession> {
  return connectWeb(name);
}

export function isBleAvailable(): boolean {
  return typeof navigator !== 'undefined' && 'bluetooth' in navigator;
}

/** Why Bluetooth setup can't run here, or null if it can. */
export function bleUnavailableReason(): string | null {
  return isBleAvailable()
    ? null
    : 'This browser can’t use Bluetooth. Open this page in Chrome on an Android phone or a computer.';
}

// ── WiFi credential storage ───────────────────────────────────────────────────

export async function saveProvWifi(ssid: string, pass: string): Promise<void> {
  try { localStorage.setItem('nexora_ota_wifi', JSON.stringify({ wifiSsid: ssid, wifiPass: pass })); }
  catch { /* ignore */ }
}

export async function loadProvWifi(): Promise<{ ssid: string; pass: string }> {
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

async function connectWeb(name?: string): Promise<BleSession> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const bt = (navigator as any).bluetooth;
  const device = await bt.requestDevice({
    filters: [name ? { name, services: [PROV_SVC] } : { services: [PROV_SVC] }],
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
    async read(charUUID) {
      try {
        const char = await svc.getCharacteristic(charUUID);
        return new TextDecoder().decode(await char.readValue());
      } catch { return ''; }
    },
    async disconnect() {
      try { device.gatt.disconnect(); } catch { /* ignore */ }
    },
  };
}
