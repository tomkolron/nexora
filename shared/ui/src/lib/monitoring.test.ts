import { describe, expect, it } from 'vitest';
import {
  type MonitoredAlert, type MonitoredDevice, type MonitoredDeviceDetail,
  filterAlerts, filterDevices, ownerOptions, uptimeTimeline,
} from './monitoring';

const HOUR = 3_600_000;
const NOW = Date.parse('2026-11-06T12:00:00Z');
/** Naive UTC, like the backend sends. */
const at = (hoursAgo: number) => new Date(NOW - hoursAgo * HOUR).toISOString().replace('Z', '');

const device = (o: Partial<MonitoredDevice> = {}): MonitoredDevice => ({
  id: 'd1', name: 'Porch', home_id: 'h1', owner_name: 'Maya', owner_email: 'maya@example.com',
  model: 'smart_socket', serial: 'NX-1', created_at: at(24 * 30),
  status: 'online', status_changed_at: at(1), last_seen_at: at(0),
  uptime_s: 60, rssi: -60, free_heap: 1, min_free_heap: 1, reset_reason: null,
  version: '1.6.0', target_version: null, ota_status: 'idle', ota_error: null,
  open_alerts: { critical: 0, warning: 0, info: 0 }, ...o,
});

const detail = (events: [number, 'connect' | 'disconnect' | 'reboot'][], o: Partial<MonitoredDevice> = {}): MonitoredDeviceDetail => ({
  device: device(o),
  events: events.map(([h, kind]) => ({ kind, detail: null, created_at: at(h) })).reverse(),
  alerts: [],
  updates: [],
});

describe('uptimeTimeline', () => {
  it('splits the week at each connect and disconnect', () => {
    // Online all week except 24 h offline, 48 to 24 h ago.
    const t = uptimeTimeline(detail([[48, 'disconnect'], [24, 'connect']]), NOW);
    expect(t.segments.map(s => s.up)).toEqual([true, false, true]);
    expect(t.onlineShare).toBeCloseTo(6 / 7);
  });

  it('takes the state before the window from the last change before it', () => {
    // Went offline 10 days ago and is still offline.
    const t = uptimeTimeline(detail([[240, 'disconnect']], { status: 'offline' }), NOW);
    expect(t.segments).toEqual([{ from: NOW - 168 * HOUR, to: NOW, up: false }]);
    expect(t.onlineShare).toBe(0);
  });

  it('knows nothing about the time before the device was added', () => {
    // Added 24 h ago and online since.
    const t = uptimeTimeline(detail([[24, 'connect']], { created_at: at(24) }), NOW);
    expect(t.segments.map(s => s.up)).toEqual([null, true]);
    expect(t.onlineShare).toBe(1);
  });

  it('splits a stretch the device was added in the middle of', () => {
    // No changes; added 36 h ago, online now: online for those 36 h only.
    const t = uptimeTimeline(detail([], { created_at: at(36) }), NOW);
    expect(t.segments).toEqual([
      { from: NOW - 168 * HOUR, to: NOW - 36 * HOUR, up: null },
      { from: NOW - 36 * HOUR, to: NOW, up: true },
    ]);
    expect(t.onlineShare).toBe(1);
  });

  it('has no share for a device that never connected', () => {
    const t = uptimeTimeline(detail([], { status: 'unknown', created_at: at(2) }), NOW);
    expect(t.onlineShare).toBeNull();
  });

  it('marks reboots in the window, not as changes', () => {
    const t = uptimeTimeline(detail([[200, 'reboot'], [5, 'reboot']]), NOW);
    expect(t.reboots.map(r => r.at)).toEqual([NOW - 5 * HOUR]);
    expect(t.segments).toHaveLength(1);
  });
});

describe('filters', () => {
  const devices = [
    device({ id: 'a', home_id: 'h1', owner_email: 'maya@example.com', version: '1.6.0' }),
    device({ id: 'b', home_id: 'h2', owner_email: 'dan@example.com', version: '1.5.2', status: 'offline' }),
    device({ id: 'c', home_id: 'h2', owner_email: 'dan@example.com', version: null, open_alerts: { critical: 1, warning: 0, info: 0 } }),
  ];
  const base = { filter: 'all' as const, query: '', owner: '', newest: '1.6.0' };
  const ids = (ds: { id: string }[]) => ds.map(d => d.id);

  it('filters by owner, status, alerts and version', () => {
    expect(ids(filterDevices(devices, { ...base, owner: 'h2' }))).toEqual(['b', 'c']);
    expect(ids(filterDevices(devices, { ...base, filter: 'offline' }))).toEqual(['b']);
    expect(ids(filterDevices(devices, { ...base, filter: 'alerts' }))).toEqual(['c']);
    // Not reported isn't "behind": there's nothing to compare.
    expect(ids(filterDevices(devices, { ...base, filter: 'behind' }))).toEqual(['b']);
    expect(ids(filterDevices(devices, { ...base, filter: 'behind', newest: null }))).toEqual([]);
  });

  it('searches emails and versions, case-insensitively', () => {
    expect(ids(filterDevices(devices, { ...base, query: ' DAN@ ' }))).toEqual(['b', 'c']);
    expect(ids(filterDevices(devices, { ...base, query: '1.5' }))).toEqual(['b']);
  });

  it('lists each home once, by email, with its device count', () => {
    expect(ownerOptions(devices)).toEqual([
      { home_id: 'h2', email: 'dan@example.com', name: 'Maya', devices: 2 },
      { home_id: 'h1', email: 'maya@example.com', name: 'Maya', devices: 1 },
    ]);
  });

  it('filters alerts by owner and text', () => {
    const alert = (id: string, home_id: string, title: string) => ({ id, home_id, title, owner_email: '', owner_name: '', subject_name: null, code: 'x' }) as unknown as MonitoredAlert;
    const alerts = [alert('1', 'h1', 'Porch is offline'), alert('2', 'h2', 'Fan crashed')];
    expect(filterAlerts(alerts, { query: '', owner: 'h2' }).map(a => a.id)).toEqual(['2']);
    expect(filterAlerts(alerts, { query: 'offline', owner: '' }).map(a => a.id)).toEqual(['1']);
  });
});
