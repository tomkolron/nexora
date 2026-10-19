import { describe, expect, it } from 'vitest';
import { activeOta, deviceStatus, otaStateTopic } from './otaState';

const NOW = 1_800_000_000_000;
const state = (s: object) => JSON.stringify(s);

describe('OTA state published by the backend', () => {
  it('reads a build or update in progress', () => {
    const until = NOW / 1000 + 60;
    expect(activeOta(state({ phase: 'building', version: '0.0.7', until }), NOW))
      .toEqual({ phase: 'building', version: '0.0.7' });
    expect(activeOta(state({ phase: 'deploying', until }), NOW)).toEqual({ phase: 'deploying' });
  });

  it('is idle when the server says so, or says nothing', () => {
    expect(activeOta(state({ phase: 'idle' }), NOW)).toBeNull();
    expect(activeOta(undefined, NOW)).toBeNull();
    expect(activeOta('', NOW)).toBeNull();
  });

  it('stops trusting a state past its expiry, so a dead server cannot lock the device', () => {
    expect(activeOta(state({ phase: 'building', until: NOW / 1000 }), NOW)).toBeNull();
    expect(activeOta(state({ phase: 'deploying' }), NOW)).toBeNull();
  });

  it('ignores malformed or unknown payloads instead of throwing', () => {
    expect(activeOta('not json', NOW)).toBeNull();
    expect(activeOta(state({ phase: 'exploding', until: NOW / 1000 + 60 }), NOW)).toBeNull();
  });

  it('uses the topic the backend publishes on', () => {
    expect(otaStateTopic('u1', 'd1')).toBe('home/u1/devices/d1/ota/state');
  });
});

describe('device status', () => {
  it('shows a device mid-update as updating, not offline, while it reboots', () => {
    expect(deviceStatus(false, { phase: 'deploying' })).toBe('updating');
    expect(deviceStatus(true, { phase: 'deploying' })).toBe('updating');
  });

  it('a build alone does not touch the device, so it keeps its connectivity', () => {
    expect(deviceStatus(true, { phase: 'building' })).toBe('online');
    expect(deviceStatus(false, { phase: 'building' })).toBe('offline');
    expect(deviceStatus(true, null)).toBe('online');
    expect(deviceStatus(false, null)).toBe('offline');
  });
});
