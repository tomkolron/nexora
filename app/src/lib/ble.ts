// Unified BLE provisioning — uses Tauri btleplug plugin on desktop.
// UUIDs must match NexoraBLEProv.h in firmware.
import { invoke } from '@tauri-apps/api/core';
import { saveProvWifi, loadProvWifi } from './mobileSession';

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

// Re-export for convenience
export { saveProvWifi, loadProvWifi };

// ── BleSession interface ──────────────────────────────────────────────────────

export interface BleDevice {
  deviceId: string;
  name: string;
}

export interface BleSession {
  deviceName: string;
  write(charUUID: string, value: string, required?: boolean): Promise<void>;
  disconnect(): Promise<void>;
}

// ── Public API ────────────────────────────────────────────────────────────────

export async function bleScan(): Promise<BleDevice[]> {
  // The phone builds don't register the BLE commands; say why instead of
  // surfacing Tauri's "Command ble_scan not found".
  const unavailable = bleUnavailableReason();
  if (unavailable) throw new Error(unavailable);
  return invoke<BleDevice[]>('ble_scan');
}

/**
 * Scan for nearby devices and connect to the first one found, or to the one
 * named `name` ("Nexora DDEEFF", from a unit's QR label).
 * For a device-picker UI, call bleScan() + bleConnectById() directly.
 */
export async function bleConnect(name?: string): Promise<BleSession> {
  const devices = await bleScan();
  const device = name ? devices.find(d => d.name === name) : devices[0];
  if (!device) {
    throw new Error(name ? `Couldn’t find ${name} nearby` : 'No Nexora device found nearby');
  }
  return bleConnectById(device.deviceId);
}

export async function bleConnectById(deviceId: string): Promise<BleSession> {
  await invoke('ble_connect', { deviceId });

  return {
    deviceName: deviceId,
    async write(charUUID: string, value: string, _required = false) {
      // Rust side silently skips if characteristic not found (mirrors original behaviour).
      await invoke('ble_write_char', { charUuid: charUUID, value });
    },
    async disconnect() {
      await invoke('ble_disconnect').catch(() => {});
    },
  };
}

export function isBleAvailable(): boolean {
  return bleUnavailableReason() === null;
}

/** Why Bluetooth setup can't run here, or null if it can. The phone apps
 *  don't have a Bluetooth plugin yet (src-tauri/src/plugins/ble.rs is
 *  desktop-only). */
export function bleUnavailableReason(): string | null {
  // UA, not plugin-os: see isMobilePlatform in googleAuth.ts.
  const mobile = typeof navigator !== 'undefined' && /android|iphone|ipad|ipod/i.test(navigator.userAgent);
  return mobile
    ? 'Setting up over Bluetooth isn’t in the phone app yet. Open this page in Chrome on an Android phone or a computer, or use the Nexora desktop app.'
    : null;
}
