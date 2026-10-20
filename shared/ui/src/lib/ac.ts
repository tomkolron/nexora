// ── AC command protocol ───────────────────────────────────────────────────────
// A real IR air-conditioner encodes its *entire* state (power, temp, mode, fan,
// swing) in every IR frame and beeps once per frame. Sending each field on its
// own MQTT topic therefore meant one IR frame — and one beep — per field, so
// turning the unit on (5 fields) made it beep ~5-7 times.
//
// Instead we send the WHOLE desired state in a single JSON message on one
// command topic (`<topic_suffix>/ac_cmd`). The firmware builds one IR frame from
// it and transmits it once → exactly one beep per action. The device still
// echoes the individual state topics (power/temp/mode/fan/swing) back for the
// app to display, so the read side is unchanged.

export type AcMode = 'Cool' | 'Heat' | 'Dry' | 'Fan' | 'Auto';
export type AcFan = 'Low' | 'Mid' | 'High' | 'Auto';
export type AcSwing = 'Off' | 'Horizontal' | 'Vertical' | 'Both';

export type AcState = {
  power: 'ON' | 'OFF';
  temp: number;
  mode: string;
  fan: string;
  swing: string;
};

export const AC_MODES: AcMode[] = ['Cool', 'Heat', 'Dry', 'Fan', 'Auto'];
export const AC_FANS: AcFan[] = ['Low', 'Mid', 'High', 'Auto'];
export const AC_SWINGS: AcSwing[] = ['Off', 'Horizontal', 'Vertical', 'Both'];

export const AC_TEMP_MIN = 16;
export const AC_TEMP_MAX = 30;

/** Single MQTT topic that carries the full AC state as JSON. */
export const AC_CMD_SUFFIX = 'ac_cmd';

/**
 * Read the current AC state from the individual state topics, falling back to
 * sensible defaults. `get` resolves a field name (e.g. "temp") to its value;
 * each caller adapts it to its own getState shape.
 */
export function readAcState(get: (field: string) => string | undefined): AcState {
  return {
    power: (get('power') ?? 'OFF') === 'ON' ? 'ON' : 'OFF',
    temp: parseInt(get('temp') ?? '22', 10) || 22,
    mode: get('mode') ?? 'Cool',
    fan: get('fan') ?? 'Auto',
    swing: get('swing') ?? 'Off',
  };
}

/** Serialize a full AC state into the consolidated `ac_cmd` payload. */
export function acCommandPayload(state: AcState): string {
  return JSON.stringify(state);
}

/**
 * Expand an `ac_cmd` JSON payload into the individual state-topic entries so the
 * UI can optimistically reflect the change. `keyPrefix` is the caller's
 * optimistic-state key prefix (e.g. `<deviceId>/<topic_suffix>` on the dashboard
 * or just `<topic_suffix>` in the room view). Returns {} on malformed input.
 */
export function acStateEntries(keyPrefix: string, payload: string): Record<string, string> {
  try {
    const s = JSON.parse(payload) as Partial<AcState>;
    const e: Record<string, string> = {};
    if (s.power !== undefined) e[`${keyPrefix}/power`] = s.power;
    if (s.temp !== undefined) e[`${keyPrefix}/temp`] = String(s.temp);
    if (s.mode !== undefined) e[`${keyPrefix}/mode`] = s.mode;
    if (s.fan !== undefined) e[`${keyPrefix}/fan`] = s.fan;
    if (s.swing !== undefined) e[`${keyPrefix}/swing`] = s.swing;
    return e;
  } catch {
    return {};
  }
}

// ── Cloud link status ─────────────────────────────────────────────────────────
// Cloud-controlled ACs (AUX) report their link on `<topic_suffix>/cloud`: "ok",
// or "<reason>: <detail>" (reasons from the firmware's nexoraAuxResultName).

const CLOUD_ISSUES: Record<string, string> = {
  not_ready: 'Connecting to the AC cloud…',
  session_expired: 'Cloud login expired — reconnecting…',
  bad_credentials: 'Cloud account rejected the email or password',
  rate_limited: 'Cloud is rate-limiting — retrying',
  device_error: 'AC is offline or rejected the command',
  network_error: "Can't reach the AC cloud",
  server_error: 'AC cloud error',
};

/**
 * A short, user-facing description of a cloud AC's link problem, or null when
 * it's fine (or the AC isn't cloud-controlled and never reports a status).
 */
export function acCloudIssue(status: string | undefined): string | null {
  if (!status || status === 'ok') return null;
  const reason = status.split(':', 1)[0].trim();
  return CLOUD_ISSUES[reason] ?? CLOUD_ISSUES.server_error;
}
