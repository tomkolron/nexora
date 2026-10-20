import { describe, expect, it } from 'vitest';
import { activeOta, deviceStatus, formatDuration, otaProgress, otaStateTopic } from './otaState';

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

describe('build and update progress', () => {
  const until = NOW / 1000 + 600;

  it('reads the step, its start and the typical build time', () => {
    expect(activeOta(state({ phase: 'building', until, step: 'compiling', since: NOW / 1000 - 60, estimate: 120 }), NOW))
      .toEqual({ phase: 'building', step: 'compiling', since: NOW - 60_000, estimate: 120 });
    expect(activeOta(state({ phase: 'deploying', until, step: 'downloading', progress: 40 }), NOW))
      .toEqual({ phase: 'deploying', step: 'downloading', progress: 40 });
    // Unknown steps from a newer server are dropped, not trusted.
    expect(activeOta(state({ phase: 'building', until, step: 'teleporting' }), NOW)).toEqual({ phase: 'building' });
  });

  it('moves forward through the steps and never claims to be done early', () => {
    const at = (o: object) => otaProgress({ phase: 'building', ...o }, NOW).fraction;
    const queued = at({ step: 'queued', since: NOW - 5_000 });
    const halfway = at({ step: 'compiling', since: NOW - 60_000, estimate: 120 });
    const overdue = at({ step: 'compiling', since: NOW - 600_000, estimate: 120 });
    const downloading = otaProgress({ phase: 'deploying', step: 'downloading', progress: 50 }, NOW).fraction;
    const restarting = otaProgress({ phase: 'deploying', step: 'restarting' }, NOW).fraction;
    expect(queued).toBeLessThan(halfway);
    expect(halfway).toBeLessThan(overdue);
    expect(overdue).toBeLessThan(downloading);
    expect(downloading).toBeLessThan(restarting);
    expect(restarting).toBeLessThan(1);
  });

  it('says how long a build has taken against the usual time', () => {
    expect(otaProgress({ phase: 'building', step: 'compiling', since: NOW - 65_000, estimate: 180 }, NOW).detail)
      .toBe('1:05 of about 3:00');
    expect(otaProgress({ phase: 'building', step: 'compiling', since: NOW - 5_000 }, NOW).detail).toBe('0:05 so far');
    expect(formatDuration(125_000)).toBe('2:05');
  });
});
