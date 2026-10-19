/**
 * A device's firmware build / update progress as the backend publishes it
 * (retained, on `home/{user}/devices/{device}/ota/state`; see
 * backend/src/ota/state.rs). Every client reads the same message, so a build
 * started from the app shows on the website too, and vice versa.
 */

export type OtaPhase = 'building' | 'deploying';

export interface ActiveOta {
  phase: OtaPhase;
  version?: string;
}

/** Online / offline from pongs, overridden by an update in progress. */
export type DeviceStatus = 'online' | 'offline' | 'updating';

/** Dot colours shared by every page that shows a device's status. */
export const DEVICE_STATUS_COLOR: Record<DeviceStatus, string> = {
  online: '#34d27b',
  offline: '#6f7787',
  updating: '#fbbf24',
};

export const DEVICE_STATUS_LABEL: Record<DeviceStatus, string> = {
  online: 'ONLINE',
  offline: 'OFFLINE',
  updating: 'UPDATING',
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
  let s: { phase?: unknown; version?: unknown; until?: unknown };
  try {
    s = JSON.parse(raw);
  } catch {
    return null;
  }
  if (s.phase !== 'building' && s.phase !== 'deploying') return null;
  if (typeof s.until !== 'number' || s.until * 1000 <= now) return null;
  return {
    phase: s.phase,
    ...(typeof s.version === 'string' ? { version: s.version } : {}),
  };
}

/**
 * A device mid-update reboots and stops answering pings, so without this it
 * would show as offline exactly while it is being updated.
 */
export function deviceStatus(online: boolean, ota: ActiveOta | null): DeviceStatus {
  if (ota?.phase === 'deploying') return 'updating';
  return online ? 'online' : 'offline';
}
