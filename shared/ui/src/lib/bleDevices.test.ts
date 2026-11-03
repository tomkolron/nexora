import { describe, expect, it } from 'vitest';
import { isMissingCharacteristic, isNexoraDevice, pickDevice, PROV_SVC, type ScannedDevice } from './bleDevices';

const dev = (name: string, rssi: number, services: string[] = []): ScannedDevice =>
  ({ address: `addr-${name}`, name, rssi, services });

describe('picking the unit to set up from a scan', () => {
  const headphones = dev('WH-1000XM5', -40);
  const near = dev('Nexora AABBCC', -50, [PROV_SVC]);
  const far = dev('Nexora DDEEFF', -80, [PROV_SVC.toUpperCase()]);

  it('knows a Nexora unit by its service, or by name when the phone drops services', () => {
    expect(isNexoraDevice(near)).toBe(true);
    expect(isNexoraDevice(far)).toBe(true);
    expect(isNexoraDevice(dev('Nexora 112233', -60))).toBe(true);
    expect(isNexoraDevice(headphones)).toBe(false);
    expect(isNexoraDevice(dev('NexoraBand', -60))).toBe(false);
  });

  it('picks the closest Nexora unit and never anything else', () => {
    expect(pickDevice([headphones, far, near])).toBe(near);
    expect(pickDevice([headphones])).toBeUndefined();
    expect(pickDevice([])).toBeUndefined();
  });

  it('picks the unit named on the QR label even when another is closer', () => {
    expect(pickDevice([near, far], 'Nexora DDEEFF')).toBe(far);
    expect(pickDevice([near], 'Nexora DDEEFF')).toBeUndefined();
  });
});

describe('optional characteristics', () => {
  it('only treats a missing characteristic as skippable', () => {
    expect(isMissingCharacteristic('Characteristic 4e585209-4f54-4120-8000-00805f9b34fb not available')).toBe(true);
    expect(isMissingCharacteristic(new Error('Characteristic x not available'))).toBe(true);
    expect(isMissingCharacteristic('Device disconnected')).toBe(false);
  });
});
