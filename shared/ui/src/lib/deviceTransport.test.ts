import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DeviceTransport,
  REPROBE_INTERVAL_MS,
  RETRY_DELAY_MS,
  type LanEndpoint,
  type TransportDeps,
} from './deviceTransport';

const EP: LanEndpoint = { ip: '192.168.1.50', port: 4210 };

/**
 * A fake device reachable over LAN and MQTT. `lanUp` decides whether a UDP
 * command is ACKed (and applied). Every value that actually reaches the
 * device, by either route, is recorded in order.
 */
function rig() {
  const received: { via: 'lan' | 'mqtt'; key: string; value: string }[] = [];
  const state = { lanUp: true, pingUp: true };
  const deps = {
    lanSend: vi.fn(async (_id: string, _ep: LanEndpoint, key: string, value: string) => {
      if (!state.lanUp) return false;
      received.push({ via: 'lan', key, value });
      return true;
    }),
    lanPing: vi.fn(async () => {
      if (!state.pingUp) throw new Error('timeout');
    }),
    publish: vi.fn((topic: string, value: string) => {
      received.push({ via: 'mqtt', key: topic.split('/').slice(4).join('/'), value });
    }),
  } satisfies TransportDeps;
  const t = new DeviceTransport(deps, 'u1');
  t.setLocalDevices(new Map([['d1', EP]]));
  const last = (key = 'lamp/cmd') => received.filter(r => r.key === key).at(-1)?.value;
  return { t, deps, state, received, last };
}

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>(r => (resolve = r));
  return { promise, resolve };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('DeviceTransport', () => {
  it('sends to a discovered device over LAN only', async () => {
    const { t, deps, received } = rig();
    await t.send('d1', 'lamp/cmd', 'ON');
    expect(deps.publish).not.toHaveBeenCalled();
    expect(received).toEqual([{ via: 'lan', key: 'lamp/cmd', value: 'ON' }]);
  });

  it('publishes to the user-scoped topic for devices not on the LAN', async () => {
    const { t, deps } = rig();
    await t.send('elsewhere', 'lamp/cmd', 'ON');
    expect(deps.publish).toHaveBeenCalledWith('home/u1/devices/elsewhere/lamp/cmd', 'ON');
    expect(deps.lanSend).not.toHaveBeenCalled();
  });

  it('sends nothing without a signed-in user', async () => {
    const { t, deps } = rig();
    t.setUser(undefined);
    await t.send('d1', 'lamp/cmd', 'ON');
    expect(deps.lanSend).not.toHaveBeenCalled();
    expect(deps.publish).not.toHaveBeenCalled();
  });

  it('falls back to MQTT on a missed ACK and downgrades after two in a row', async () => {
    const { t, state, deps } = rig();
    state.lanUp = false;
    await t.send('d1', 'lamp/cmd', 'ON');
    expect(deps.publish).toHaveBeenCalledTimes(1);
    expect(t.modeOf('d1')).toBe('lan');
    await t.send('d1', 'lamp/cmd', 'OFF');
    expect(t.modeOf('d1')).toBe('mqtt');
    expect(deps.publish).toHaveBeenCalledTimes(2);
  });

  it('treats a LAN error like a missed ACK', async () => {
    const { t, deps } = rig();
    deps.lanSend.mockRejectedValueOnce(new Error('EHOSTUNREACH'));
    await t.send('d1', 'lamp/cmd', 'ON');
    expect(deps.publish).toHaveBeenCalledWith('home/u1/devices/d1/lamp/cmd', 'ON');
  });

  it('an ACK resets the miss count', async () => {
    const { t, state } = rig();
    state.lanUp = false;
    await t.send('d1', 'lamp/cmd', 'ON');
    state.lanUp = true;
    await t.send('d1', 'lamp/cmd', 'OFF');
    state.lanUp = false;
    await t.send('d1', 'lamp/cmd', 'ON');
    expect(t.modeOf('d1')).toBe('lan');
  });

  it('a later successful retry re-promotes the device to LAN', async () => {
    const { t, state } = rig();
    state.lanUp = false;
    await t.send('d1', 'lamp/cmd', 'ON');
    await t.send('d1', 'lamp/cmd', 'ON');
    expect(t.modeOf('d1')).toBe('mqtt');
    state.lanUp = true;
    await vi.advanceTimersByTimeAsync(RETRY_DELAY_MS);
    expect(t.modeOf('d1')).toBe('lan');
  });

  // The bug this module was extracted to fix: a delayed LAN retry of an old
  // value arriving after the user's newer command and undoing it.
  it("a retry never undoes the user's latest command", async () => {
    const { t, state, last } = rig();
    state.lanUp = false;
    await t.send('d1', 'lamp/cmd', 'OFF'); // first miss
    await t.send('d1', 'lamp/cmd', 'ON'); // second miss: downgrade, retry of ON queued
    expect(t.modeOf('d1')).toBe('mqtt');

    await vi.advanceTimersByTimeAsync(500);
    await t.send('d1', 'lamp/cmd', 'OFF'); // goes out over MQTT only
    state.lanUp = true; // the device is reachable again when the retry would fire

    await vi.advanceTimersByTimeAsync(RETRY_DELAY_MS * 2);
    expect(last()).toBe('OFF');
  });

  // A failing LAN send can take over a second to give up, while a slider drag
  // sends every ~120 ms, so sends for one key overlap.
  it('a slow failing send that a newer command overtook sends nothing late', async () => {
    const { t, deps, received, last } = rig();
    const slow = deferred<boolean>();
    deps.lanSend.mockImplementationOnce(() => slow.promise);

    const first = t.send('d1', 'dim/cmd', '40');
    await t.send('d1', 'dim/cmd', '60'); // ACKed over LAN
    await t.send('d1', 'dim/cmd', '80'); // ACKed over LAN
    slow.resolve(false); // 40 finally gives up
    await first;
    await vi.advanceTimersByTimeAsync(RETRY_DELAY_MS * 2);

    expect(last('dim/cmd')).toBe('80');
    expect(received.filter(r => r.value === '40')).toEqual([]);
  });

  it('overlapping failed sends leave no untracked retry behind', async () => {
    const { t, deps, state, last } = rig();
    const a = deferred<boolean>();
    const b = deferred<boolean>();
    deps.lanSend.mockImplementationOnce(() => a.promise).mockImplementationOnce(() => b.promise);

    const sendA = t.send('d1', 'lamp/cmd', 'ON');
    const sendB = t.send('d1', 'lamp/cmd', 'OFF');
    a.resolve(false);
    b.resolve(false);
    await Promise.all([sendA, sendB]);

    // Two misses downgraded the device, so C goes out over MQTT; B's retry
    // was pending and must die with it.
    state.lanUp = true;
    await t.send('d1', 'lamp/cmd', 'ON'); // the user's last word
    await vi.advanceTimersByTimeAsync(RETRY_DELAY_MS * 2);
    expect(last()).toBe('ON');
    expect(deps.lanSend).toHaveBeenCalledTimes(2); // A and B only — no stale retry fired
  });

  it("a retry on one key doesn't cancel another key's", async () => {
    const { t, state, deps } = rig();
    state.lanUp = false;
    await t.send('d1', 'lamp/cmd', 'ON');
    await t.send('d1', 'fan/cmd', 'ON');
    deps.lanSend.mockClear();
    state.lanUp = true;
    await vi.advanceTimersByTimeAsync(RETRY_DELAY_MS);
    expect(deps.lanSend.mock.calls.map(c => c[2]).sort()).toEqual(['fan/cmd', 'lamp/cmd']);
  });

  it('no retry fires after the device leaves the LAN', async () => {
    const { t, state, deps } = rig();
    state.lanUp = false;
    await t.send('d1', 'lamp/cmd', 'ON');
    t.setLocalDevices(new Map());
    deps.lanSend.mockClear();
    await vi.advanceTimersByTimeAsync(RETRY_DELAY_MS);
    expect(deps.lanSend).not.toHaveBeenCalled();
  });

  it('a retry goes to the address the device has now, not the one it had', async () => {
    const { t, state, deps } = rig();
    state.lanUp = false;
    await t.send('d1', 'lamp/cmd', 'ON');
    const moved = { ip: '192.168.1.77', port: 4210 };
    t.setLocalDevices(new Map([['d1', moved]]));
    deps.lanSend.mockClear();
    await vi.advanceTimersByTimeAsync(RETRY_DELAY_MS);
    expect(deps.lanSend).toHaveBeenCalledWith('d1', moved, 'lamp/cmd', 'ON');
  });

  it('switching user forgets modes and cancels pending retries', async () => {
    const { t, state, deps } = rig();
    state.lanUp = false;
    await t.send('d1', 'lamp/cmd', 'ON');
    await t.send('d1', 'lamp/cmd', 'ON');
    t.setUser('u2');
    deps.lanSend.mockClear();
    await vi.advanceTimersByTimeAsync(RETRY_DELAY_MS);
    expect(deps.lanSend).not.toHaveBeenCalled();
    t.setLocalDevices(new Map([['d1', EP]]));
    expect(t.modeOf('d1')).toBe('lan');
  });

  it('periodically re-probes MQTT devices still on the LAN', async () => {
    const { t, state, deps } = rig();
    state.lanUp = false;
    await t.send('d1', 'lamp/cmd', 'ON');
    await t.send('d1', 'lamp/cmd', 'ON');
    await vi.advanceTimersByTimeAsync(RETRY_DELAY_MS); // retry fails, stays mqtt
    expect(t.modeOf('d1')).toBe('mqtt');

    t.start();
    state.pingUp = false;
    await vi.advanceTimersByTimeAsync(REPROBE_INTERVAL_MS);
    expect(t.modeOf('d1')).toBe('mqtt');
    state.pingUp = true;
    await vi.advanceTimersByTimeAsync(REPROBE_INTERVAL_MS);
    expect(t.modeOf('d1')).toBe('lan');
    expect(deps.lanPing).toHaveBeenCalledWith('d1', EP);
    t.stop();
  });
});
