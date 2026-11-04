/**
 * A device's firmware build / update progress as the backend publishes it
 * (retained, on `home/{user}/devices/{device}/ota/state`; see
 * backend/src/ota/state.rs). Every client reads the same message, so a build
 * started from the app shows on the website too, and vice versa.
 */

export type OtaPhase = 'building' | 'deploying';

export type OtaStep = 'queued' | 'compiling' | 'sending' | 'downloading' | 'restarting';

export interface ActiveOta {
  phase: OtaPhase;
  version?: string;
  /** Finer progress, from servers that report it. */
  step?: OtaStep;
  /** Epoch ms the current step began. */
  since?: number;
  /** Typical compile time in seconds (while compiling). */
  estimate?: number;
  /** Download percent, from firmware that reports it. */
  progress?: number;
}

const STEPS: readonly OtaStep[] = ['queued', 'compiling', 'sending', 'downloading', 'restarting'];

/** Online / offline from pongs, overridden by an update in progress.
 *  'connecting': the page hasn't had a fair chance to hear from it yet. */
export type DeviceStatus = 'online' | 'offline' | 'updating' | 'connecting';

/** Dot colours shared by every page that shows a device's status. */
export const DEVICE_STATUS_COLOR: Record<DeviceStatus, string> = {
  online: '#7ccf9a',
  offline: '#6a6775',
  updating: '#e8c172',
  connecting: '#9db4d6',
};

export const DEVICE_STATUS_LABEL: Record<DeviceStatus, string> = {
  online: 'Online',
  offline: 'Offline',
  updating: 'Updating',
  connecting: 'Reconnecting',
};

export function otaStateTopic(userId: string, deviceId: string) {
  return `home/${userId}/devices/${deviceId}/ota/state`;
}

/**
 * The build or update in progress, or null when idle. A state past its
 * `until` is ignored: the server may have died before it could publish idle.
 */
export function activeOta(raw: string | undefined, now = Date.now()): ActiveOta | null {
  if (!raw) return null;
  let s: { phase?: unknown; version?: unknown; until?: unknown; step?: unknown; since?: unknown; estimate?: unknown; progress?: unknown };
  try {
    s = JSON.parse(raw);
  } catch {
    return null;
  }
  if (s.phase !== 'building' && s.phase !== 'deploying') return null;
  if (typeof s.until !== 'number' || s.until * 1000 <= now) return null;
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
  const since = num(s.since);
  return {
    phase: s.phase,
    ...(typeof s.version === 'string' ? { version: s.version } : {}),
    ...(STEPS.includes(s.step as OtaStep) ? { step: s.step as OtaStep } : {}),
    ...(since !== undefined ? { since: since * 1000 } : {}),
    ...(num(s.estimate) !== undefined ? { estimate: num(s.estimate) } : {}),
    ...(num(s.progress) !== undefined ? { progress: num(s.progress) } : {}),
  };
}

/**
 * A device mid-update reboots and stops answering pings, so without this it
 * would show as offline exactly while it is being updated.
 */
export function deviceStatus(online: boolean, ota: ActiveOta | null, connecting = false): DeviceStatus {
  if (ota?.phase === 'deploying') return 'updating';
  return online ? 'online' : connecting ? 'connecting' : 'offline';
}

/** "2:05" */
export function formatDuration(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

/**
 * Where a build or update is, for a progress bar: 0–1 overall (compiling is
 * the long part, scaled by the typical build time and capped short of done),
 * and a sentence for each step.
 */
export function otaProgress(ota: ActiveOta, now = Date.now()): { fraction: number; label: string; detail: string } {
  const elapsed = ota.since !== undefined ? now - ota.since : undefined;
  const took = elapsed !== undefined ? formatDuration(elapsed) : null;
  switch (ota.step ?? (ota.phase === 'building' ? 'compiling' : 'sending')) {
    case 'queued':
      return { fraction: 0.03, label: 'Waiting for another update to finish', detail: took ? `Queued for ${took}` : 'Queued' };
    case 'compiling': {
      const est = ota.estimate ? ota.estimate * 1000 : undefined;
      const part = est && elapsed !== undefined ? Math.min(elapsed / est, 0.95) : 0.3;
      const detail = took
        ? est ? `${took} of about ${formatDuration(est)}` : `${took} so far`
        : 'Preparing';
      return { fraction: 0.05 + part * 0.65, label: 'Preparing the update', detail };
    }
    case 'sending':
      return { fraction: 0.72, label: 'Sending the update to the device', detail: 'Waiting for the device to start the download' };
    case 'downloading': {
      const p = ota.progress;
      return {
        fraction: 0.75 + ((p ?? 30) / 100) * 0.2,
        label: 'Device is downloading the update',
        detail: p !== undefined ? `${p}%` : 'Downloading',
      };
    }
    case 'restarting':
      return { fraction: 0.97, label: 'Device is restarting', detail: 'Almost done' };
  }
}
