import { afterEach, describe, expect, it } from 'vitest';
import {
  applySchedule,
  defaultStartupValue,
  isValidTime,
  parseSchedule,
  posixTimezone,
  supportsStartup,
  validateRule,
} from './startup';

describe('validateRule', () => {
  const rule = (value: string, from = '18:00', to = '23:30') => ({ from, to, value });

  it('accepts what the firmware accepts', () => {
    expect(validateRule(rule('ON'), 'toggle')).toBeNull();
    expect(validateRule(rule('OFF'), 'toggle')).toBeNull();
    expect(validateRule(rule('0'), 'dimmer')).toBeNull();
    expect(validateRule(rule('100'), 'dimmer')).toBeNull();
    expect(validateRule(rule('#a1B2c3'), 'rgb')).toBeNull();
    expect(validateRule(rule('ON', '22:00', '06:00'), 'toggle')).toBeNull(); // wraps midnight
  });

  it.each([
    ['toggle', 'on', 'State must be ON or OFF'],
    ['dimmer', '101', 'Brightness must be 0–100'],
    ['dimmer', '-1', 'Brightness must be 0–100'],
    ['dimmer', '50.5', 'Brightness must be 0–100'],
    ['dimmer', 'abc', 'Brightness must be 0–100'],
    ['rgb', '#fff', 'Colour must be #RRGGBB'],
    ['rgb', 'ffffff', 'Colour must be #RRGGBB'],
  ])('%s rejects %j', (type, value, error) => {
    expect(validateRule(rule(value), type)).toBe(error);
  });

  it.each(['24:00', '7:00', '07:60', '', '07:00:00'])('rejects time %j', t => {
    expect(isValidTime(t)).toBe(false);
    expect(validateRule(rule('ON', t), 'toggle')).toBe('Times must be HH:MM');
  });
});

describe('component support', () => {
  it('only on/off-able components get startup states', () => {
    expect(['toggle', 'dimmer', 'rgb'].every(supportsStartup)).toBe(true);
    expect(['gauge', 'ac', 'tv', 'sensor'].some(supportsStartup)).toBe(false);
  });

  it('new rules default to fully on', () => {
    expect(defaultStartupValue('toggle')).toBe('ON');
    expect(defaultStartupValue('dimmer')).toBe('100');
    expect(defaultStartupValue('rgb')).toBe('#ffffff');
  });
});

describe('parseSchedule / applySchedule', () => {
  it('round-trips through a component config', () => {
    const schedule = { tz: 'UTC0', fallback: 'OFF', rules: [{ from: '18:00', to: '23:00', value: 'ON' }] };
    const config = applySchedule({ deviceId: 'd1' }, schedule);
    expect(config).toEqual({ deviceId: 'd1', startup: schedule });
    expect(parseSchedule(JSON.parse(JSON.stringify(config)))).toEqual(schedule);
  });

  it('removes the key when there is nothing to bake in', () => {
    // An empty `startup` would emit an empty managed region into every sketch.
    const config = { deviceId: 'd1', startup: { rules: [] } };
    expect(applySchedule(config, { tz: 'UTC0', fallback: '', rules: [] })).toEqual({ deviceId: 'd1' });
    expect(applySchedule({ startup: {} }, null)).toEqual({});
  });

  it('drops rules with invalid times but keeps the rest', () => {
    const config = applySchedule({}, {
      tz: 'UTC0',
      fallback: '',
      rules: [{ from: '25:00', to: '01:00', value: 'ON' }, { from: '06:00', to: '07:00', value: 'ON' }],
    });
    expect((config.startup as { rules: unknown[] }).rules).toEqual([{ from: '06:00', to: '07:00', value: 'ON' }]);
  });

  it('tolerates junk in stored configs', () => {
    expect(parseSchedule(null)).toBeNull();
    expect(parseSchedule('x')).toBeNull();
    expect(parseSchedule({})).toBeNull();
    expect(parseSchedule({ startup: 'x' })).toBeNull();
    const parsed = parseSchedule({ startup: { tz: 'UTC0', fallback: 3, rules: [null, 'x', { from: '01:00' }, { from: '01:00', to: '02:00', value: 7 }] } });
    expect(parsed).toEqual({ tz: 'UTC0', fallback: '', rules: [{ from: '01:00', to: '02:00', value: '' }] });
  });
});

/**
 * The browser's zone becomes a POSIX TZ string that the ESP32 evaluates with
 * no tz database. The offsets and transition rules below are the ones the tz
 * database itself ships for these zones (the trailing POSIX line of each
 * zoneinfo file); the DST offset is always written out (`EST5EDT4`), which
 * POSIX treats the same as leaving it implied.
 *
 * Zone names are compared as `N`: they're decoration the device never prints,
 * and which ones Intl offers ("BST" vs "GMT+1") depends on the ICU build.
 */
describe('posixTimezone', () => {
  const original = process.env.TZ;
  afterEach(() => {
    process.env.TZ = original;
  });
  const at = (tz: string) => {
    process.env.TZ = tz;
    return posixTimezone(new Date(Date.UTC(2026, 5, 1)));
  };
  const NAME = /(?<![A-Za-z])[A-Za-z]{3,}(?![A-Za-z])/g;

  it.each([
    ['UTC', 'N0'],
    ['Europe/London', 'N0N-1,M3.5.0/1,M10.5.0'],
    ['America/New_York', 'N5N4,M3.2.0,M11.1.0'],
    ['Europe/Berlin', 'N-1N-2,M3.5.0,M10.5.0/3'],
    ['Asia/Kolkata', 'N-5:30'],
    // Friday before the last Sunday of March: only expressible with a carried hour.
    ['Asia/Jerusalem', 'N-2N-3,M3.4.4/26,M10.5.0'],
    // Southern hemisphere: DST runs across January.
    ['Australia/Sydney', 'N-10N-11,M10.1.0,M4.1.0/3'],
  ])('%s → %s', (tz, shape) => {
    const posix = at(tz);
    expect(posix.replace(NAME, 'N')).toBe(shape);
    // Every name is something newlib's TZ parser accepts.
    expect(posix.replace(NAME, '')).not.toMatch(/[A-Za-z]{2,}|[+:]\D/);
  });
});
