import { describe, expect, it } from 'vitest';
import { type Rollout, onReleaseShare, progressParts } from './rollouts';

const rollout = (o: Partial<Rollout> = {}): Rollout => ({
  id: 'r', version: '1.6.0', status: 'active', status_reason: null, percent: 10, homes: [],
  per_minute: 20, max_failures: 5, created_by: 'a@x', created_at: '', updated_at: '',
  counts: { waiting: 0, sent: 0, updated: 0, failed: 0, expired: 0, skipped: 0 },
  reach: { homes: 0, devices: 0, on_release: 0 },
  ...o,
});

const asMap = (r: Rollout) => Object.fromEntries(progressParts(r).map(p => [p.key, p.count]));

describe('progressParts', () => {
  it('splits the reached devices and leaves the rest waiting', () => {
    const r = rollout({
      counts: { waiting: 3, sent: 2, updated: 4, failed: 1, expired: 2, skipped: 1 },
      reach: { homes: 5, devices: 20, on_release: 6 },
    });
    // 6 on the release: 4 by this rollout, 2 before it.
    expect(asMap(r)).toEqual({ updated: 4, already: 2, sent: 2, waiting: 3, failed: 1, expired: 2, skipped: 1, unreached: 5 });
    expect(progressParts(r).reduce((n, p) => n + p.count, 0)).toBe(20);
  });

  it('never overflows when the reach shrank below what was sent', () => {
    const r = rollout({
      counts: { waiting: 5, sent: 0, updated: 8, failed: 0, expired: 0, skipped: 0 },
      reach: { homes: 1, devices: 10, on_release: 8 },
    });
    expect(asMap(r)).toEqual({ updated: 8, already: 0, sent: 0, waiting: 2, failed: 0, expired: 0, skipped: 0, unreached: 0 });
  });

  it('is all unreached before the worker gets to it', () => {
    expect(asMap(rollout({ reach: { homes: 2, devices: 3, on_release: 0 } })).unreached).toBe(3);
  });
});

describe('onReleaseShare', () => {
  it('is the share on the release, or null with no devices', () => {
    expect(onReleaseShare(rollout({ reach: { homes: 1, devices: 4, on_release: 1 } }))).toBe(0.25);
    expect(onReleaseShare(rollout())).toBeNull();
  });
});
