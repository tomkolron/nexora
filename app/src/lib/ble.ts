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
  return invoke<BleDevice[]>('ble_scan');
}

/**
 * Scan for nearby devices and connect to the first one found.
 * Compatible with the original 0-arg Capacitor API used by provision/page.tsx.
 * For a device-picker UI, call bleScan() + bleConnectById() directly.
 */
export async function bleConnect(): Promise<BleSession> {
  const devices = await bleScan();
  if (devices.length === 0) throw new Error('No Nexora device found nearby');
  return bleConnectById(devices[0].deviceId);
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
  // btleplug is compiled in on desktop; always available in the Tauri context.
  return true;
}
