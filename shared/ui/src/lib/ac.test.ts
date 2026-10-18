import { describe, expect, it } from 'vitest';
import { acCommandPayload, acStateEntries, readAcState } from './ac';

describe('AC command protocol', () => {
  it('reads the unit state with defaults for unknown fields', () => {
    expect(readAcState(() => undefined)).toEqual({ power: 'OFF', temp: 22, mode: 'Cool', fan: 'Auto', swing: 'Off' });
    const known: Record<string, string> = { power: 'ON', temp: '19', mode: 'Heat', fan: 'High', swing: 'Both' };
    expect(readAcState(f => known[f])).toEqual({ power: 'ON', temp: 19, mode: 'Heat', fan: 'High', swing: 'Both' });
  });

  it('never reports anything but ON as on, and survives a garbage temperature', () => {
    expect(readAcState(f => (f === 'power' ? 'on' : undefined)).power).toBe('OFF');
    expect(readAcState(f => (f === 'temp' ? 'warm' : undefined)).temp).toBe(22);
  });

  it('expands its own payload back into the state topics the UI shows', () => {
    const state = { power: 'ON' as const, temp: 24, mode: 'Dry', fan: 'Low', swing: 'Vertical' };
    expect(acStateEntries('d1/ac', acCommandPayload(state))).toEqual({
      'd1/ac/power': 'ON',
      'd1/ac/temp': '24',
      'd1/ac/mode': 'Dry',
      'd1/ac/fan': 'Low',
      'd1/ac/swing': 'Vertical',
    });
  });

  it('ignores partial and malformed payloads instead of throwing', () => {
    expect(acStateEntries('ac', '{"temp": 18}')).toEqual({ 'ac/temp': '18' });
    expect(acStateEntries('ac', 'not json')).toEqual({});
  });
});
