// Bluetooth setup of new devices, on desktop and phones, through
// tauri-plugin-blec (btleplug on desktop, its own backend on Android). On
// Android, the nexora-easyconnect plugin then hands the device the phone's
// Wi-Fi through Wi-Fi Easy Connect.
// UUIDs must match NexoraBLEProv.h in firmware.
import { invoke } from '@tauri-apps/api/core';
import {
  checkPermissions, connect, disconnect, getAdapterState, readString, sendString, startScan, stopScan,
  type BleDevice as FoundDevice,
} from '@mnlphlp/plugin-blec';
import { saveProvWifi, loadProvWifi } from './mobileSession';
import { isMissingCharacteristic, isNexoraDevice, pickDevice, PROV_SVC } from '@nexora/ui/lib/bleDevices';

// ── UUIDs — must match NexoraBLEProv.h ────────────────────────────────────────

export { PROV_SVC };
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
/** Read: the device's Wi-Fi Easy Connect (DPP) URI, once a COMMIT of `dpp`
 *  started it; empty until then, or on firmware without Easy Connect. */
export const DPP_CHAR  = '4e58520a-4f54-4120-8000-00805f9b34fb';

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
  /** A characteristic's value; empty if the device doesn't have it. */
  read(charUUID: string): Promise<string>;
  disconnect(): Promise<void>;
}

// ── Scanning ──────────────────────────────────────────────────────────────────

/** How long a scan looks before giving up. A unit in setup mode advertises
 *  several times a second, so it normally shows up within a second or two. */
const SCAN_MS = 6000;

async function readyBluetooth(): Promise<void> {
  if (!(await checkPermissions(true))) {
    throw new Error('Nexora needs the Bluetooth (Nearby devices) permission to set up devices. Allow it in your phone’s settings and try again.');
  }
  if ((await getAdapterState().catch(() => 'Unknown')) === 'Off') {
    throw new Error('Bluetooth is off. Turn it on and try again.');
  }
}

/** Scan until `done` picks a device from what has been found, or the scan
 *  times out. Returns the pick (if any) and every Nexora unit seen. */
async function scanFor(done: (found: FoundDevice[]) => FoundDevice | undefined): Promise<{ pick?: FoundDevice; found: FoundDevice[] }> {
  await readyBluetooth();
  let found: FoundDevice[] = [];
  const pick = await new Promise<FoundDevice | undefined>((resolve, reject) => {
    const timer = setTimeout(() => resolve(undefined), SCAN_MS);
    startScan(devices => {
      found = devices;
      const p = done(devices);
      if (p) { clearTimeout(timer); resolve(p); }
    }, SCAN_MS).catch(e => { clearTimeout(timer); reject(e); });
  });
  await stopScan().catch(() => {});
  return { pick, found: found.filter(isNexoraDevice) };
}

// ── Public API ────────────────────────────────────────────────────────────────

export async function bleScan(): Promise<BleDevice[]> {
  const { found } = await scanFor(() => undefined);
  return found.map(d => ({ deviceId: d.address, name: d.name || d.address }));
}

/**
 * Find a unit in setup mode and connect to it: the one named `name`
 * ("Nexora DDEEFF", from a unit's QR label) or else the closest one. Connects
 * as soon as it shows up instead of waiting for the whole scan.
 */
export async function bleConnect(name?: string): Promise<BleSession> {
  const { pick } = await scanFor(found => pickDevice(found, name));
  if (!pick) {
    throw new Error(name
      ? `Couldn’t find ${name} nearby. Make sure it’s plugged in and in setup mode (its light blinks), then try again.`
      : 'No Nexora device found nearby. Make sure it’s plugged in and in setup mode (its light blinks), then try again.');
  }
  return bleConnectById(pick.address, pick.name);
}

export async function bleConnectById(deviceId: string, name = deviceId): Promise<BleSession> {
  await connect(deviceId, null);
  return {
    deviceName: name,
    async write(charUUID: string, value: string, required = false) {
      try {
        await sendString(charUUID, value, 'withResponse', PROV_SVC);
      } catch (e) {
        // Older firmware lacks some characteristics (the LAN key): skip a
        // missing optional one. Any other failure is real.
        if (required || !isMissingCharacteristic(e)) throw e;
      }
    },
    async read(charUUID: string) {
      try {
        return await readString(charUUID, PROV_SVC);
      } catch (e) {
        if (isMissingCharacteristic(e)) return '';
        throw e;
      }
    },
    async disconnect() {
      await disconnect(deviceId).catch(() => {});
    },
  };
}

/** Bluetooth setup runs in every build of the app: desktop and phones. */
export function isBleAvailable(): boolean {
  return true;
}

/** Why Bluetooth setup can't run here, or null if it can. Problems found
 *  when scanning (permission, Bluetooth off) are thrown from bleConnect. */
export function bleUnavailableReason(): string | null {
  return null;
}

// ── Wi-Fi Easy Connect (Android) ──────────────────────────────────────────────

/** Whether this phone can hand a device its Wi-Fi with Wi-Fi Easy Connect
 *  (the Android app, Android 10+), and if not, why (null: not a phone). */
export async function easyConnectStatus(): Promise<{ supported: boolean; reason: string | null }> {
  try {
    return await invoke<{ supported: boolean; reason: string | null }>('plugin:nexora-easyconnect|supported');
  } catch (e) {
    return { supported: false, reason: `the app couldn’t check (${(e as Error).message ?? e})` };
  }
}

/** Opens Android's "Share Wi-Fi with this device" sheet for a device's DPP
 *  URI. `ok` once Android handed it a network; `error` is why it couldn't
 *  (null when the person closed the sheet). */
export async function easyConnect(uri: string): Promise<{ ok: boolean; error: string | null }> {
  return invoke('plugin:nexora-easyconnect|share', { uri });
}
