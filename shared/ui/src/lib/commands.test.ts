import { describe, expect, it, vi } from 'vitest';
import type { DeviceDashboard, ManagedDevice, Template, TemplateComponent } from './api';
import { resolveComponentDevice, sortRoomDevices } from './api';
import {
  applyCommand,
  buildCatalog,
  commandSummary,
  flattenCatalog,
  isCommandValid,
  roomActions,
  type Command,
} from './commands';

const room = (id: string, name: string): Template => ({ id, user_id: 'u1', name, created_at: '', position: 0 });
const device = (id: string, template_id: string, created_at = '2026-01-01T00:00:00'): ManagedDevice => ({
  id, user_id: 'u1', template_id, name: id, created_at,
});
let n = 0;
const comp = (
  component_type: TemplateComponent['component_type'],
  extra: Partial<TemplateComponent> = {},
): TemplateComponent => ({
  id: `c${++n}`, template_id: 'r1', component_type, label: component_type, topic_suffix: component_type,
  cmd_suffix: `${component_type}/cmd`, config: '{}', grid_x: 0, grid_y: n, grid_w: 2, grid_h: 2, created_at: '',
  ...extra,
});
const board = (r: Template, dev: ManagedDevice, components: TemplateComponent[]): DeviceDashboard => ({
  device: dev, template: r, components, states: {},
});

describe('buildCatalog', () => {
  it('lists only controllable components, in grid order, grouped by room', () => {
    const kitchen = room('r1', 'Kitchen');
    const empty = room('r2', 'Hall');
    const lamp = comp('toggle', { grid_y: 1, grid_x: 2 });
    const dim = comp('dimmer', { grid_y: 0 });
    const catalog = buildCatalog(
      [kitchen, empty],
      {
        r1: board(kitchen, device('esp', 'r1'), [comp('gauge'), lamp, comp('rgb'), dim, comp('sensor')]),
        r2: board(empty, device('esp2', 'r2'), [comp('gauge')]),
      },
    );
    expect(catalog.map(r => r.roomId)).toEqual(['r1']);
    expect(catalog[0].devices.map(d => d.key)).toEqual([dim.id, lamp.id]);
    expect(catalog[0].devices.every(d => d.deviceId === 'esp')).toBe(true);
  });

  it('routes a pinned component to its own device in a multi-device room', () => {
    const r = room('r1', 'Lounge');
    const older = device('older', 'r1', '2026-01-01T00:00:00');
    const newer = device('newer', 'r1', '2026-02-01T00:00:00');
    const pinned = comp('toggle', { config: JSON.stringify({ deviceId: 'newer' }) });
    const unpinned = comp('toggle');
    const stale = comp('toggle', { config: JSON.stringify({ deviceId: 'removed' }) });
    const catalog = flattenCatalog(buildCatalog(
      [r],
      { r1: board(r, older, [pinned, unpinned, stale]) },
      { r1: sortRoomDevices([newer, older]) },
    ));
    expect(catalog[pinned.id].deviceId).toBe('newer');
    expect(catalog[unpinned.id].deviceId).toBe('older');
    // A pin to a device that left the room falls back to the room's default.
    expect(catalog[stale.id].deviceId).toBe('older');
  });
});

describe('resolveComponentDevice', () => {
  it('is null for a room with no devices', () => {
    expect(resolveComponentDevice({ config: '{"deviceId":"x"}' }, [])).toBeNull();
  });
  it('treats malformed config as unpinned', () => {
    expect(resolveComponentDevice({ config: '{' }, [device('a', 'r1')])?.id).toBe('a');
  });
});

describe('applyCommand', () => {
  const r = room('r1', 'Room');
  const esp = device('esp', 'r1');
  const toggle = comp('toggle');
  const dimmer = comp('dimmer');
  const tv = comp('tv', { topic_suffix: 'tv' });
  const ac = comp('ac', { topic_suffix: 'ac' });
  const catalog = flattenCatalog(buildCatalog([r], { r1: board(r, esp, [toggle, dimmer, tv, ac]) }));

  const run = (actions: Command['actions'], states: Record<string, string> = {}) => {
    const send = vi.fn();
    const cmd: Command = { id: 'k', name: 'Scene', icon: 'moon', color: '#fff', show_on_home: false, actions };
    applyCommand(cmd, catalog, send, (d, t) => states[`${d}/${t}`]);
    return send.mock.calls;
  };

  it('sends the same payload each widget would', () => {
    expect(run({ [toggle.id]: 'on' })).toEqual([['esp', 'toggle/cmd', 'ON']]);
    expect(run({ [dimmer.id]: 'on' })).toEqual([['esp', 'dimmer/cmd', '100']]);
    expect(run({ [dimmer.id]: 'off' })).toEqual([['esp', 'dimmer/cmd', '0']]);
    expect(run({ [tv.id]: 'off' })).toEqual([['esp', 'tv/power_cmd', 'OFF']]);
  });

  it("turns an AC on in one frame that keeps the unit's other settings", () => {
    const calls = run({ [ac.id]: 'on' }, { 'esp/ac/temp': '19', 'esp/ac/mode': 'Heat', 'esp/ac/power': 'OFF' });
    expect(calls).toHaveLength(1);
    const [deviceId, topic, payload] = calls[0];
    expect([deviceId, topic]).toEqual(['esp', 'ac/ac_cmd']);
    expect(JSON.parse(payload)).toEqual({ power: 'ON', temp: 19, mode: 'Heat', fan: 'Auto', swing: 'Off' });
  });

  it('skips devices that were deleted since the command was saved', () => {
    expect(run({ gone: 'on', [toggle.id]: 'off' })).toEqual([['esp', 'toggle/cmd', 'OFF']]);
  });

  it('builds all-on / all-off for one room only', () => {
    const actions = roomActions({ ...catalog, other: { ...catalog[toggle.id], key: 'other', roomId: 'r9' } }, 'r1', 'off');
    expect(Object.keys(actions).sort()).toEqual([toggle.id, dimmer.id, tv.id, ac.id].sort());
    expect(new Set(Object.values(actions))).toEqual(new Set(['off']));
  });
});

describe('command summary and validation', () => {
  const cmd = (actions: Command['actions']): Command =>
    ({ id: 'k', name: 'x', icon: 'moon', color: '', show_on_home: false, actions });
  it.each([
    [{}, 'No devices set'],
    [{ a: 'on' }, 'Turns 1 device on'],
    [{ a: 'off', b: 'off' }, 'Turns 2 devices off'],
    [{ a: 'on', b: 'off', c: 'on' }, '2 on · 1 off'],
  ] as const)('%j → %s', (actions, text) => {
    expect(commandSummary(cmd(actions))).toBe(text);
  });
  it('needs a name and at least one device', () => {
    expect(isCommandValid('Night', { a: 'on' })).toBe(true);
    expect(isCommandValid('  ', { a: 'on' })).toBe(false);
    expect(isCommandValid('Night', {})).toBe(false);
  });
});
