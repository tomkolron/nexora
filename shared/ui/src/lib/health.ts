'use client';

/**
 * Home health: every device's connectivity and vitals plus the issues the
 * backend diagnosed (backend/src/health). The backend re-evaluates each home
 * every minute, so the summary badge is current even if nobody opened the app.
 */

import useSWR from 'swr';
import { api } from './api';

export type Severity = 'critical' | 'warning' | 'info';

export type HealthAction =
  | 'restart'
  | 'update_firmware'
  | 'retry_integration'
  | 'reconnect_integration'
  | 'open_devices'
  | 'open_room';

export type HealthSummary = { critical: number; warning: number; info: number };

export type HealthDevice = {
  id: string;
  kind: 'esp32' | 'integration';
  name: string;
  room_id: string | null;
  room_name: string | null;
  integration_id: string | null;
  integration_name: string | null;
  status: 'online' | 'offline' | 'unknown' | 'error';
  last_seen_at: string | null;
  rssi: number | null;
  signal: 'excellent' | 'good' | 'fair' | 'weak' | 'very weak' | null;
  fw_version: string | null;
  uptime_s: number | null;
  free_heap: number | null;
  reconnects_24h: number;
  can_restart: boolean;
  worst: Severity | null;
};

export type HealthIssue = {
  id: string;
  subject_kind: 'device' | 'integration' | 'integration_device';
  subject_id: string;
  subject_name: string;
  code: string;
  severity: Severity;
  title: string;
  detail: string;
  suggestion: string;
  action: HealthAction | null;
  action_target: string | null;
  first_seen_at: string;
};

export type HealthOverview = {
  generated_at: string;
  summary: HealthSummary;
  devices: HealthDevice[];
  issues: HealthIssue[];
};

export const getHealthOverview = async (): Promise<HealthOverview> => {
  const res = await api.get('/home-health');
  return res.data;
};

export const getHealthSummary = async (): Promise<HealthSummary> => {
  const res = await api.get('/home-health/summary');
  return res.data;
};

/** Ask a device to reboot (firmware with the health heartbeat only). */
export const restartDevice = async (deviceId: string): Promise<void> => {
  await api.post(`/devices/${deviceId}/restart`);
};

/** How often the badge refreshes; the backend evaluates once a minute. */
export const SUMMARY_REFRESH_MS = 60_000;

/** Open-issue counts for the nav badge and dashboard banner. Shared SWR key,
 *  so every component that shows it costs one request. */
export const useHealthSummary = () => {
  const { data, mutate } = useSWR<HealthSummary>('/home-health/summary', getHealthSummary, {
    refreshInterval: SUMMARY_REFRESH_MS,
    shouldRetryOnError: false,
    revalidateOnFocus: true,
  });
  return { summary: data, refresh: mutate };
};

/** Issues worth interrupting the user for (info items only show on the page). */
export const attentionCount = (s: HealthSummary | undefined): number =>
  s ? s.critical + s.warning : 0;

export const SEVERITY_RANK: Record<Severity, number> = { critical: 2, warning: 1, info: 0 };

export const SEVERITY_COLOR: Record<Severity, string> = {
  critical: '#ef7a6e',
  warning: '#fbbf24',
  info: '#7dd3fc',
};

export const SEVERITY_LABEL: Record<Severity, string> = {
  critical: 'Needs attention',
  warning: 'Warning',
  info: 'Tip',
};

export const STATUS_COLOR: Record<HealthDevice['status'], string> = {
  online: '#34d27b',
  offline: '#ef7a6e',
  error: '#ef7a6e',
  unknown: '#6f7787',
};

export const STATUS_LABEL: Record<HealthDevice['status'], string> = {
  online: 'Online',
  offline: 'Offline',
  error: 'Error',
  unknown: 'Never connected',
};

/** Signal strength as 0–4 bars (null when the device doesn't report it). */
export function signalBars(rssi: number | null): number | null {
  if (rssi === null || rssi >= 0) return null;
  if (rssi >= -55) return 4;
  if (rssi >= -67) return 3;
  if (rssi > -75) return 2;
  if (rssi > -85) return 1;
  return 0;
}

/** Backend timestamps are naive UTC ("2026-10-19T12:00:00.123"). */
export function parseUtc(ts: string): number {
  return Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(ts) ? ts : `${ts}Z`);
}

/** "just now", "5 min ago", "3 h ago", "2 days ago"; "never" for null. */
export function timeAgo(ts: string | null, now = Date.now()): string {
  if (!ts) return 'never';
  const mins = Math.floor((now - parseUtc(ts)) / 60_000);
  if (!Number.isFinite(mins)) return '—';
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins} min ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 48) return `${hours} h ago`;
  return `${Math.floor(hours / 24)} days ago`;
}

/** 93784 → "1d 2h", 5400 → "1h 30m", 300 → "5m". */
export function formatUptime(seconds: number | null): string {
  if (seconds === null || seconds < 0) return '—';
  const d = Math.floor(seconds / 86_400);
  const h = Math.floor((seconds % 86_400) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}

/** Button text for each one-tap fix. */
export const ACTION_LABEL: Record<HealthAction, string> = {
  restart: 'Restart',
  update_firmware: 'Update firmware',
  retry_integration: 'Retry now',
  reconnect_integration: 'Reconnect',
  open_devices: 'Open devices',
  open_room: 'Open room',
};

/** Stable key for a set of issues, so a dismissed banner returns only when
 *  something new appears. */
export function issuesKey(issues: Pick<HealthIssue, 'id'>[]): string {
  return issues.map(i => i.id).sort().join(',');
}
