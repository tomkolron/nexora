// The monitoring panel's data (backend/src/monitoring.rs) and the logic behind
// it, kept apart from components/MonitoringPanel.tsx so it can be tested.

import { parseUtc, type Severity } from './health';

export type Severities = { critical: number; warning: number; info: number };
export type DeviceStatus = 'online' | 'offline' | 'unknown';
export type MonitoredDevice = {
  id: string; name: string; home_id: string; owner_name: string; owner_email: string;
  model: string | null; serial: string | null; created_at: string;
  status: DeviceStatus; status_changed_at: string | null; last_seen_at: string | null;
  uptime_s: number | null; rssi: number | null; free_heap: number | null; min_free_heap: number | null;
  reset_reason: string | null;
  version: string | null; target_version: string | null; ota_status: string | null; ota_error: string | null;
  open_alerts: Severities;
  /** Older than the newest version any device reports (the server compares them). */
  behind: boolean;
};
export type MonitoredAlert = {
  id: string; home_id: string; owner_name: string; owner_email: string;
  subject_kind: string; subject_id: string; subject_name: string | null;
  code: string; severity: Severity; title: string; detail: string;
  first_seen_at: string; last_seen_at: string; resolved_at: string | null; dismissed_at: string | null;
};
export type MonitoringOverview = {
  summary: {
    homes: number; devices: number; online: number; offline: number; unknown: number;
    alerts: Severities; versions: { version: string | null; devices: number; newest: boolean }[]; newest_version: string | null;
  };
  devices: MonitoredDevice[];
  alerts: MonitoredAlert[];
};
export type ConnectionEvent = { kind: 'connect' | 'disconnect' | 'reboot'; detail: string | null; created_at: string };
export type MonitoredDeviceDetail = {
  device: MonitoredDevice;
  /** Newest first. */
  events: ConnectionEvent[];
  alerts: MonitoredAlert[];
  updates: { version: string; phase: string; detail: string | null; created_at: string }[];
};

export type DeviceFilter = 'all' | DeviceStatus | 'alerts' | 'behind';

export const worstSeverity = (s: Severities): Severity | null =>
  (s.critical ? 'critical' : s.warning ? 'warning' : s.info ? 'info' : null);

const matches = (query: string, ...fields: (string | null)[]) => {
  const q = query.trim().toLowerCase();
  return !q || fields.some(f => f?.toLowerCase().includes(q));
};

/** The devices table's rows: `owner` is a home id ('' for all). */
export function filterDevices(
  devices: MonitoredDevice[],
  o: { filter: DeviceFilter; query: string; owner: string },
): MonitoredDevice[] {
  return devices.filter(d => {
    if (o.owner && d.home_id !== o.owner) return false;
    if (o.filter === 'alerts' && !worstSeverity(d.open_alerts)) return false;
    if (o.filter === 'behind' && !d.behind) return false;
    if ((o.filter === 'online' || o.filter === 'offline' || o.filter === 'unknown') && d.status !== o.filter) return false;
    return matches(o.query, d.name, d.owner_name, d.owner_email, d.version, d.model, d.serial, d.id);
  });
}

export function filterAlerts(alerts: MonitoredAlert[], o: { query: string; owner: string }): MonitoredAlert[] {
  return alerts.filter(a =>
    (!o.owner || a.home_id === o.owner) && matches(o.query, a.title, a.owner_name, a.owner_email, a.subject_name, a.code));
}

export type OwnerOption = { home_id: string; email: string; name: string; devices: number };

/** One per home, by email. */
export function ownerOptions(devices: MonitoredDevice[]): OwnerOption[] {
  const m = new Map<string, OwnerOption>();
  for (const d of devices) {
    const o = m.get(d.home_id) ?? { home_id: d.home_id, email: d.owner_email, name: d.owner_name, devices: 0 };
    o.devices += 1;
    m.set(d.home_id, o);
  }
  return Array.from(m.values()).sort((a, b) => a.email.localeCompare(b.email));
}

/** A stretch of time: online (true), offline (false), or unknown (null). */
export type Segment = { from: number; to: number; up: boolean | null };
export type Timeline = {
  start: number;
  end: number;
  segments: Segment[];
  /** Of the time the device's state is known, the share it was online (0–1). */
  onlineShare: number | null;
  reboots: { at: number; detail: string | null }[];
};

const DAY = 86_400_000;

/**
 * The device's online/offline history over the last `days`, from its
 * connect/disconnect log, with its current status for the time since the last
 * change. Before it was added, and before the first change when nothing says
 * how it was, it's unknown.
 */
export function uptimeTimeline(detail: MonitoredDeviceDetail, now: number, days = 7): Timeline {
  const start = now - days * DAY;
  const added = parseUtc(detail.device.created_at);
  const changes = detail.events
    .filter(e => e.kind !== 'reboot')
    .map(e => ({ at: parseUtc(e.created_at), up: e.kind === 'connect' }))
    .filter(c => c.at <= now)
    .sort((a, b) => a.at - b.at);
  const before = changes.filter(c => c.at <= start).pop();
  const inWindow = changes.filter(c => c.at > start);
  const current = detail.device.status === 'unknown' ? null : detail.device.status === 'online';

  // The state up to the first change in the window: what the last change
  // before it said, else the opposite of that first change, else (no changes
  // at all) the current status.
  let state: boolean | null = before ? before.up : inWindow.length ? !inWindow[0].up : current;
  const raw: Segment[] = [];
  let t = start;
  for (const c of inWindow) {
    if (c.at > t) raw.push({ from: t, to: c.at, up: state });
    t = c.at;
    state = c.up;
  }
  if (now > t) raw.push({ from: t, to: now, up: current });

  // Nothing is known about the time before the device was added.
  const segments: Segment[] = [];
  for (const s of raw) {
    if (s.to <= added) segments.push({ ...s, up: null });
    else if (s.from < added) segments.push({ from: s.from, to: added, up: null }, { from: added, to: s.to, up: s.up });
    else segments.push(s);
  }
  const known = segments.filter(s => s.up !== null).reduce((n, s) => n + (s.to - s.from), 0);
  const up = segments.filter(s => s.up).reduce((n, s) => n + (s.to - s.from), 0);
  const reboots = detail.events
    .filter(e => e.kind === 'reboot')
    .map(e => ({ at: parseUtc(e.created_at), detail: e.detail }))
    .filter(r => r.at > start && r.at <= now);
  return { start, end: now, segments, onlineShare: known > 0 ? up / known : null, reboots };
}
