import { describe, expect, it } from 'vitest';
import {
  canAuthor, canManage, deviceLevel, homeIdOf, integrationDeviceLevel, lanKeysOf, roomLevel,
  type HomeInfo,
} from './home';

const me = (home?: Partial<HomeInfo>) => ({
  id: 'kid', mqtt_secret: 'kid-secret',
  home: home && { id: 'olivia', role: 'guest', owner_name: 'Olivia', shared: true, restricted: true, access: [], lan_keys: null, ...home } as HomeInfo,
});

describe('shared homes on the client', () => {
  it('uses the joined home, or its own on older servers', () => {
    expect(homeIdOf(me({}))).toBe('olivia');
    expect(homeIdOf({ id: 'solo', mqtt_secret: 's' })).toBe('solo');
    expect(homeIdOf(undefined)).toBeUndefined();
  });

  it('maps roles to rights', () => {
    expect([canManage(me({ role: 'admin' })), canAuthor(me({ role: 'admin' }))]).toEqual([true, true]);
    expect([canManage(me({ role: 'member' })), canAuthor(me({ role: 'member' }))]).toEqual([false, true]);
    expect([canManage(me({ role: 'guest' })), canAuthor(me({ role: 'guest' }))]).toEqual([false, false]);
    expect(canManage({ id: 'solo', mqtt_secret: 's' })).toBe(true);
  });

  it('signs LAN control with each device\'s own key, for the owner only', () => {
    expect(lanKeysOf(me({ role: 'admin', lan_keys: { lamp: 'k' } }))).toBeUndefined();
    expect(lanKeysOf(me({ role: 'owner', lan_keys: { lamp: 'k' } }))).toEqual({ fallback: 'kid-secret', devices: { lamp: 'k' } });
    expect(lanKeysOf(me({ role: 'owner', lan_keys: null }))).toEqual({ fallback: 'kid-secret', devices: {} });
    expect(lanKeysOf({ id: 'solo', mqtt_secret: 's' })).toEqual({ fallback: 's', devices: {} });
  });

  it('resolves limits like the server: a device beats its room', () => {
    const kid = me({ access: [
      { kind: 'room', id: 'study', level: 'none' },
      { kind: 'device', id: 'nightlight', level: 'control' },
      { kind: 'integration_device', id: 'hue', level: 'view' },
    ] });
    expect(roomLevel(kid, 'study')).toBe('none');
    expect(deviceLevel(kid, 'lamp', 'study')).toBe('none');
    expect(deviceLevel(kid, 'nightlight', 'study')).toBe('control');
    expect(deviceLevel(kid, 'lamp', 'living')).toBe('control');
    expect(integrationDeviceLevel(kid, 'hue', 'living')).toBe('view');
    expect(roomLevel(me({ role: 'admin', access: [{ kind: 'room', id: 'study', level: 'none' }] }), 'study')).toBe('control');
  });
});
