import { describe, expect, it } from 'vitest';
import { BROKER_GRACE_MS, FIRST_PONG_GRACE_MS, connectingUntil } from './connecting';
import { deviceStatus } from './otaState';

describe('connecting grace', () => {
  it('waits for the broker, then for a first pong', () => {
    expect(connectingUntil(1000, null)).toBe(1000 + BROKER_GRACE_MS);
    expect(connectingUntil(1000, 30_000)).toBe(30_000 + FIRST_PONG_GRACE_MS);
  });

  it('a silent device is connecting during the grace, offline after', () => {
    expect(deviceStatus(false, null, true)).toBe('connecting');
    expect(deviceStatus(false, null, false)).toBe('offline');
    expect(deviceStatus(true, null, true)).toBe('online');
    expect(deviceStatus(false, { phase: 'deploying' }, true)).toBe('updating');
  });
});
