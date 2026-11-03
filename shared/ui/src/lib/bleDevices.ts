// Picking the unit to set up from a Bluetooth scan. Pure, so it's tested here;
// app/src/lib/ble.ts does the scanning.

/** The provisioning service every unit in setup mode advertises (NexoraBLEProv.h). */
export const PROV_SVC = '4e585200-4f54-4120-8000-00805f9b34fb';

/** What a scan reports about a device (a subset of tauri-plugin-blec's BleDevice). */
export interface ScannedDevice {
  address: string;
  name: string;
  rssi: number;
  services: string[];
}

/** A unit in setup mode: it advertises the provisioning service. The name is
 *  the fallback for phones that drop service UUIDs from scan results. */
export function isNexoraDevice(d: Pick<ScannedDevice, 'name' | 'services'>): boolean {
  return d.services.some(u => u.toLowerCase() === PROV_SVC) || /^nexora\b/i.test(d.name);
}

/** The unit to set up among those found: the one named `name` when given
 *  (from the QR label), else the closest Nexora unit. */
export function pickDevice<D extends ScannedDevice>(devices: D[], name?: string): D | undefined {
  const nexora = devices.filter(isNexoraDevice);
  if (name) return nexora.find(d => d.name === name) ?? devices.find(d => d.name === name);
  return [...nexora].sort((a, b) => b.rssi - a.rssi)[0];
}

/** blec's error for a characteristic the unit doesn't have. */
export function isMissingCharacteristic(e: unknown): boolean {
  return /characteristic .* not available/i.test(String((e as Error)?.message ?? e));
}
