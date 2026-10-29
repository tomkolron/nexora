import { DeviceDashboard, ManagedDevice, Template, TemplateComponent, resolveComponentDevice } from '@/lib/api';
import { mutations } from './localMutations';
import { acCommandPayload, readAcState } from '@/lib/ac';

// ── Types ───────────────────────────────────────────────────────────────────

export type CommandIcon = 'moon' | 'power' | 'bolt' | 'home' | 'sun' | 'film';

/** A device's target within a command. Absent key = Ignore (device untouched). */
export type ActionState = 'on' | 'off';

export type Command = {
  id: string;
  name: string;
  icon: CommandIcon;
  color: string;
  /** Map of catalog device key → target state. */
  actions: Record<string, ActionState>;
  /** When true, the command appears as a one-tap button on the home screen. */
  show_on_home: boolean;
};

// ── Tokens ────────────────────────────────────────────────────────────────────

export const COMMAND_ICONS: CommandIcon[] = ['moon', 'power', 'bolt', 'home', 'sun', 'film'];

export const COMMAND_COLORS = [
  '#b197fc', // purple (default)
  '#6fb7f0', // blue
  '#6ee7b7', // green
  '#f0b86e', // amber
  '#f08a7a', // red
  '#8b94a4', // slate
];

export const DEFAULT_ICON: CommandIcon = 'moon';
export const DEFAULT_COLOR = '#b197fc';

// ── Device catalog ──────────────────────────────────────────────────────────
// A "command device" is any controllable component (toggle / ac / tv / dimmer)
// belonging to a room. Gauges, plain sensors, and rgb (no on/off semantic) are
// read-only from a scene's perspective and therefore excluded.

export type CatalogDevice = {
  /** Stable key used in Command.actions — the component id. */
  key: string;
  name: string;
  roomId: string;
  roomName: string;
  deviceId: string;
  componentType: TemplateComponent['component_type'];
  topicSuffix: string;
  cmdSuffix: string | null;
};

export type CatalogRoom = {
  roomId: string;
  roomName: string;
  devices: CatalogDevice[];
};

const CONTROLLABLE: TemplateComponent['component_type'][] = ['toggle', 'ac', 'tv', 'dimmer'];

/**
 * Build the catalog of controllable devices, grouped by room, from the loaded
 * dashboards. `rooms` provides ordering/labels; `dashboards` is keyed by template id.
 * `roomDevicesByTemplate` (oldest-first per room) lets components resolve to their
 * assigned device in multi-device rooms; without it everything targets the board device.
 */
export function buildCatalog(
  rooms: Template[],
  dashboards: Record<string, DeviceDashboard>,
  roomDevicesByTemplate?: Record<string, ManagedDevice[]>,
): CatalogRoom[] {
  return rooms
    .map(room => {
      const board = dashboards[room.id];
      if (!board) return null;
      const roomDevs = roomDevicesByTemplate?.[room.id];
      const devices: CatalogDevice[] = board.components
        .filter(c => CONTROLLABLE.includes(c.component_type))
        .sort((a, b) => (a.grid_y !== b.grid_y ? a.grid_y - b.grid_y : a.grid_x - b.grid_x))
        .map(c => ({
          key: c.id,
          name: c.label,
          roomId: room.id,
          roomName: room.name,
          deviceId: (roomDevs?.length ? resolveComponentDevice(c, roomDevs)?.id : undefined) ?? board.device.id,
          componentType: c.component_type,
          topicSuffix: c.topic_suffix,
          cmdSuffix: c.cmd_suffix,
        }));
      if (devices.length === 0) return null;
      return { roomId: room.id, roomName: room.name, devices };
    })
    .filter((r): r is CatalogRoom => r !== null);
}

/** Flat lookup of every catalog device by its key. */
export function flattenCatalog(catalog: CatalogRoom[]): Record<string, CatalogDevice> {
  const map: Record<string, CatalogDevice> = {};
  catalog.forEach(room => room.devices.forEach(d => { map[d.key] = d; }));
  return map;
}

// ── Summary text ──────────────────────────────────────────────────────────────

export function commandSummary(cmd: Command): string {
  const vals = Object.values(cmd.actions);
  const on = vals.filter(v => v === 'on').length;
  const off = vals.filter(v => v === 'off').length;
  const total = on + off;
  if (total === 0) return 'No devices set';
  if (off === 0) return `Turns ${on} device${on === 1 ? '' : 's'} on`;
  if (on === 0) return `Turns ${off} device${off === 1 ? '' : 's'} off`;
  return `${on} on · ${off} off`;
}

export function isCommandValid(name: string, actions: Record<string, ActionState>): boolean {
  return name.trim().length > 0 && Object.keys(actions).length > 0;
}

// ── Apply (the actual multi-device control) ─────────────────────────────────

/**
 * Issue a single device command identified by (deviceId, cmdSuffix, value).
 * Callers wire this to the dashboard's handleCommand so a command run does the
 * exact same publish + optimistic-state update as tapping the widget by hand.
 */
export type SendCommand = (deviceId: string, cmdSuffix: string, value: string) => void;
type GetState = (deviceId: string, topicSuffix: string) => string | undefined;

/**
 * Apply a single device action. Mirrors DeviceWidget's control semantics so a
 * command produces exactly the same effect as tapping the widget by hand.
 */
function applyDeviceAction(
  dev: CatalogDevice,
  target: ActionState,
  send: SendCommand,
  getState: GetState,
): void {
  const value = target === 'on' ? 'ON' : 'OFF';

  if (dev.componentType === 'toggle') {
    send(dev.deviceId, dev.cmdSuffix ?? 'cmd', value);
    return;
  }

  if (dev.componentType === 'dimmer') {
    send(dev.deviceId, dev.cmdSuffix ?? 'cmd', target === 'on' ? '100' : '0');
    return;
  }

  if (dev.componentType === 'tv') {
    send(dev.deviceId, `${dev.topicSuffix}/power_cmd`, value);
    return;
  }

  if (dev.componentType === 'ac') {
    // Send the whole AC state in one ac_cmd → a single IR frame (one beep).
    // Keep the unit's other settings (temp/mode/fan/swing) as the app shows them
    // so display ⇄ unit stay in sync, exactly like DeviceWidget.
    const state = readAcState(s => getState(dev.deviceId, `${dev.topicSuffix}/${s}`));
    state.power = target === 'on' ? 'ON' : 'OFF';
    send(dev.deviceId, `${dev.topicSuffix}/ac_cmd`, acCommandPayload(state));
  }
}

/**
 * Apply a map of device-key → target. Devices that are no longer in the
 * catalog (e.g. deleted) are skipped.
 */
export function applyActions(
  actions: Record<string, ActionState>,
  catalog: Record<string, CatalogDevice>,
  send: SendCommand,
  getState: GetState,
): void {
  Object.entries(actions).forEach(([key, target]) => {
    const dev = catalog[key];
    if (dev) applyDeviceAction(dev, target, send, getState);
  });
}

/**
 * Run a command: apply every device action to live device state.
 */
export function applyCommand(
  cmd: Command,
  catalog: Record<string, CatalogDevice>,
  send: SendCommand,
  getState: GetState,
): void {
  applyActions(cmd.actions, catalog, send, getState);
}

/**
 * Build an on/off actions map covering every controllable device in one room.
 * Used by the per-room "All on" / "All off" quick menu.
 */
export function roomActions(
  catalog: Record<string, CatalogDevice>,
  roomId: string,
  target: ActionState,
): Record<string, ActionState> {
  const actions: Record<string, ActionState> = {};
  Object.values(catalog).forEach(dev => {
    if (dev.roomId === roomId) actions[dev.key] = target;
  });
  return actions;
}

// ── Persistence (backend API, scoped to the authenticated user) ──────────────

export type CommandInput = Omit<Command, 'id'>;

export async function listCommands(): Promise<Command[]> {
  return mutations.listCommands() as unknown as Promise<Command[]>;
}

export async function createCommand(input: CommandInput): Promise<Command> {
  return mutations.createCommand(input) as unknown as Promise<Command>;
}

export async function updateCommand(id: string, input: CommandInput): Promise<void> {
  return mutations.updateCommand(id, input);
}

export async function deleteCommand(id: string): Promise<void> {
  return mutations.deleteCommand(id);
}

/** Whether a controllable device is on right now (same reading as its tile). */
export function isDeviceOn(dev: CatalogDevice, getState: GetState): boolean {
  const s = (suffix: string) => getState(dev.deviceId, suffix);
  switch (dev.componentType) {
    case 'toggle': return s(dev.topicSuffix) === 'ON';
    case 'dimmer': return (parseInt(s(dev.topicSuffix) ?? '0', 10) || 0) > 0;
    case 'tv': return s(`${dev.topicSuffix}/power`) === 'ON';
    case 'ac': return readAcState(f => s(`${dev.topicSuffix}/${f}`)).power === 'ON';
    default: return false;
  }
}

/** A light rather than a fan, plug or heater, going by its type and name. */
export function isLight(dev: Pick<CatalogDevice, 'componentType' | 'name'>): boolean {
  if (dev.componentType === 'dimmer') return true;
  return dev.componentType === 'toggle' && !/fan|plug|socket|outlet|heat|boiler/i.test(dev.name);
}

/** "Turns off 6 devices in 3 rooms", for a command's card. */
export function commandDetail(cmd: Command, catalog: Record<string, CatalogDevice>): string {
  const keys = Object.keys(cmd.actions).filter(k => catalog[k]);
  if (keys.length === 0) return 'No devices set';
  const rooms = new Set(keys.map(k => catalog[k].roomId)).size;
  const vals = keys.map(k => cmd.actions[k]);
  const verb = vals.every(v => v === 'off') ? 'Turns off' : vals.every(v => v === 'on') ? 'Turns on' : 'Sets';
  return `${verb} ${keys.length} device${keys.length === 1 ? '' : 's'} in ${rooms} room${rooms === 1 ? '' : 's'}`;
}
