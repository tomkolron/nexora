import { describe, expect, it } from 'vitest';
import {
  Automation, automationsFor, describeAutomation, describeCountdown, describeDays, describeInstant,
  describeTrigger, describeWindow, draftError, formatClock, nextLocalTime, nextTimerFor, normalizeMac,
  commandTargets, Person, quickTimer, shortCountdown, SwitchTarget, targetKey, thisDeviceWord, zonedToUtc,
  parseEdge, sunEdge, usesSun,
} from './automations';

const tom: Person = {
  id: 'p1', name: 'Tom', mac: 'aa:bb:cc:dd:ee:01', is_home: false,
  last_seen_at: null, changed_at: null, created_at: '2026-10-01T00:00:00Z',
};
const porch: SwitchTarget = { key: 'component:c1', target: { kind: 'component', id: 'c1' }, name: 'Porch light', roomName: 'Outside' };
const living: SwitchTarget = { key: 'integration_device:i1', target: { kind: 'integration_device', id: 'i1' }, name: 'Living room', roomName: 'Living' };
const targets = { [porch.key]: porch, [living.key]: living };

function automation(over: Partial<Automation>): Automation {
  return {
    id: 'a', name: '', enabled: true,
    trigger: { type: 'arrive', who: { kind: 'anyone' } },
    condition: {}, actions: [], next_fire_at: null, last_fired_at: null,
    created_at: '2026-10-01T00:00:00Z', ...over,
  };
}

describe('plain-language descriptions', () => {
  it('reads the user’s two examples as sentences', () => {
    const porchRule = describeAutomation({
      trigger: { type: 'arrive', who: { kind: 'person', person_id: 'p1' } },
      condition: { window: { from: '18:00', to: '00:00' } },
      actions: [{ target: porch.target, state: 'on' }],
    }, [tom], targets, undefined, true);
    expect(porchRule).toEqual({ when: 'When Tom arrives home between 6:00 PM and midnight', then: 'Turn on Porch light' });

    const livingRule = describeAutomation({
      trigger: { type: 'arrive', who: { kind: 'anyone' } },
      condition: {},
      actions: [{ target: living.target, state: 'on' }],
    }, [tom], targets, undefined, true);
    expect(livingRule).toEqual({ when: 'When anyone arrives home', then: 'Turn on Living room' });
  });

  it('describes presence triggers for every audience', () => {
    expect(describeTrigger({ type: 'arrive', who: { kind: 'everyone' } }, [])).toBe('When the first person arrives home');
    expect(describeTrigger({ type: 'leave', who: { kind: 'everyone' } }, [])).toBe('When everyone has left');
    expect(describeTrigger({ type: 'leave', who: { kind: 'person', person_id: 'gone' } }, [])).toBe('When someone (removed) leaves');
  });

  it('describes weekly timers by their days', () => {
    expect(describeTrigger({ type: 'weekly', time: '07:00', days: [0, 1, 2, 3, 4] }, [], undefined, true)).toBe('Weekdays at 7:00 AM');
    expect(describeTrigger({ type: 'weekly', time: '22:30', days: [6, 5, 4, 3, 2, 1, 0] }, [], undefined, false)).toBe('Every day at 22:30');
    expect(describeDays([4, 0, 2])).toBe('on Mon, Wed and Fri');
    expect(describeDays([5, 6])).toBe('on weekends');
  });

  it('describes windows, including ones that wrap midnight', () => {
    expect(describeWindow({ from: '18:00', to: '00:00' }, true)).toBe('between 6:00 PM and midnight');
    expect(describeWindow({ from: '00:00', to: '07:00' }, true)).toBe('between midnight and 7:00 AM');
    expect(describeWindow({ from: '22:00', to: '06:00' }, true)).toBe('between 10:00 PM and 6:00 AM');
    expect(describeWindow({ from: '00:00', to: '00:00' }, true)).toBe('at any time');
  });

  it('mixes on and off actions and survives removed devices', () => {
    const d = describeAutomation({
      trigger: { type: 'leave', who: { kind: 'everyone' } },
      condition: {},
      actions: [
        { target: porch.target, state: 'off' },
        { target: living.target, state: 'off' },
        { target: { kind: 'component', id: 'gone' }, state: 'on' },
      ],
    }, [], targets);
    expect(d.then).toBe('Turn on a removed device, and turn off Porch light and Living room');
  });

  it('formats clocks in both conventions', () => {
    expect(formatClock('00:05', true)).toBe('12:05 AM');
    expect(formatClock('12:00', true)).toBe('12:00 PM');
    expect(formatClock('9:30', false)).toBe('09:30');
  });

  it('describes instants relative to now', () => {
    const now = new Date(2026, 9, 19, 15, 0);
    expect(describeInstant(new Date(2026, 9, 19, 22, 30), now, true)).toBe('today at 10:30 PM');
    expect(describeInstant(new Date(2026, 9, 20, 7, 0), now, true)).toBe('tomorrow at 7:00 AM');
    expect(describeInstant(new Date(2026, 9, 24, 9, 0), now, true)).toBe('Sat 24 Oct at 9:00 AM');
    expect(describeCountdown(new Date(2026, 9, 19, 15, 25), now)).toBe('in 25 min');
    expect(describeCountdown(new Date(2026, 9, 19, 16, 30), now)).toBe('in 1 h 30 min');
    expect(shortCountdown(new Date(2026, 9, 19, 19, 53), now)).toBe('4h 53m');
    expect(shortCountdown(new Date(2026, 9, 19, 15, 22), now)).toBe('22m');
  });
});

describe('timers', () => {
  it('builds a one-shot quick timer', () => {
    const now = new Date('2026-10-19T12:00:00Z');
    const t = quickTimer(porch.target, 'off', 30, now);
    expect(t.trigger).toEqual({ type: 'once', at: '2026-10-19T12:30:00.000Z' });
    expect(t.actions).toEqual([{ target: porch.target, state: 'off' }]);
    expect(draftError(t, now)).toBeNull();
  });

  it('picks today or tomorrow for a clock time', () => {
    const now = new Date(2026, 9, 19, 15, 0);
    expect(nextLocalTime('22:00', now)).toEqual(new Date(2026, 9, 19, 22, 0));
    expect(nextLocalTime('07:00', now)).toEqual(new Date(2026, 9, 20, 7, 0));
    expect(nextLocalTime('15:00', now)).toEqual(new Date(2026, 9, 20, 15, 0));
  });

  it('finds the next pending timer for a device and ignores disabled ones', () => {
    const on = { target: porch.target, state: 'on' as const };
    const all = [
      automation({ id: 'later', trigger: { type: 'weekly', time: '07:00', days: [0] }, actions: [on], next_fire_at: '2026-10-26T07:00:00Z' }),
      automation({ id: 'off', enabled: false, trigger: { type: 'once', at: '2026-10-19T13:00:00Z' }, actions: [on], next_fire_at: null }),
      automation({ id: 'soon', trigger: { type: 'once', at: '2026-10-19T12:30:00Z' }, actions: [{ target: porch.target, state: 'off' }], next_fire_at: '2026-10-19T12:30:00Z' }),
      automation({ id: 'other', trigger: { type: 'once', at: '2026-10-19T12:10:00Z' }, actions: [{ target: living.target, state: 'off' }], next_fire_at: '2026-10-19T12:10:00Z' }),
      automation({ id: 'presence', actions: [on] }),
    ];
    expect(automationsFor(all, targetKey(porch.target)).map(a => a.id)).toEqual(['soon', 'later', 'off', 'presence']);
    expect(nextTimerFor(all, porch.key)).toMatchObject({ automation: { id: 'soon' }, state: 'off' });
    expect(nextTimerFor([], porch.key)).toBeNull();
  });

  it('flags drafts that cannot be saved', () => {
    expect(draftError({ name: '', enabled: true, trigger: { type: 'weekly', time: '07:00', days: [] }, condition: {}, actions: [{ target: porch.target, state: 'on' }] })).toMatch(/day/);
    expect(draftError({ name: '', enabled: true, trigger: { type: 'arrive', who: { kind: 'anyone' } }, condition: {}, actions: [] })).toMatch(/device/);
  });
});

describe('home timezone', () => {
  it('computes the next wall-clock time in the home zone, not the device one', () => {
    // 15:00 UTC on Mon 19 Oct 2026 is 11:00 in New York (EDT) and 00:00 Tue in Tokyo.
    const now = new Date('2026-10-19T15:00:00Z');
    expect(nextLocalTime('18:00', now, 'America/New_York').toISOString()).toBe('2026-10-19T22:00:00.000Z');
    expect(nextLocalTime('07:00', now, 'America/New_York').toISOString()).toBe('2026-10-20T11:00:00.000Z');
    expect(nextLocalTime('07:00', now, 'Asia/Tokyo').toISOString()).toBe('2026-10-19T22:00:00.000Z');
  });

  it('describes instants in the home zone', () => {
    const now = new Date('2026-10-19T15:00:00Z');
    expect(describeInstant('2026-10-19T22:00:00Z', now, true, 'America/New_York')).toBe('today at 6:00 PM');
    expect(describeInstant('2026-10-19T22:00:00Z', now, false, 'Asia/Tokyo')).toBe('today at 07:00');
    expect(describeInstant('2026-10-19T22:00:00Z', now, false, 'Europe/London')).toBe('today at 23:00');
  });

  it('handles daylight-saving changes', () => {
    // London switches to GMT on 25 Oct 2026: 09:00 that day is 09:00 UTC, the day before 08:00 UTC.
    expect(zonedToUtc(2026, 10, 25, 9, 0, 'Europe/London').toISOString()).toBe('2026-10-25T09:00:00.000Z');
    expect(zonedToUtc(2026, 10, 24, 9, 0, 'Europe/London').toISOString()).toBe('2026-10-24T08:00:00.000Z');
  });
});

describe('MAC addresses', () => {
  it('normalises the spellings phones and routers show', () => {
    expect(normalizeMac('AA-BB-CC-DD-EE-0F')).toBe('aa:bb:cc:dd:ee:0f');
    expect(normalizeMac('aabb.ccdd.ee0f')).toBe('aa:bb:cc:dd:ee:0f');
    expect(normalizeMac('aa:bb:cc:dd:ee')).toBeNull();
    expect(normalizeMac('ff:ff:ff:ff:ff:ff')).toBeNull();
  });
});

describe('what the app calls the device it runs on', () => {
  it('a phone on Android or iOS, a device on desktops', () => {
    expect(thisDeviceWord('Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Mobile Safari/537.36')).toBe('phone');
    expect(thisDeviceWord('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Mobile/15E148')).toBe('phone');
    expect(thisDeviceWord('Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko)')).toBe('device');
    expect(thisDeviceWord('Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/130.0 Safari/537.36')).toBe('device');
  });
});

describe('running a saved command', () => {
  const [morning] = commandTargets([{ id: 'k1', name: 'Morning' }]);
  const all = { ...targets, [morning.key]: morning };

  it('is listed under Commands with its own key', () => {
    expect(morning).toEqual({ key: 'command:k1', target: { kind: 'command', id: 'k1' }, name: 'Morning', roomName: 'Commands' });
  });

  it('reads as "run", before any devices', () => {
    const a = automation({
      trigger: { type: 'weekly', time: '09:00', days: [0, 1, 2, 3, 4] },
      condition: { presence: 'someone_home' },
      actions: [
        { target: porch.target, state: 'off' },
        { target: morning.target, state: 'on' },
      ],
    });
    expect(describeAutomation(a, [tom], all, undefined, false).then).toBe('Run Morning, and turn off Porch light');
  });

  it('a deleted command is named as such', () => {
    const a = automation({ actions: [{ target: { kind: 'command', id: 'gone' }, state: 'on' }] });
    expect(describeAutomation(a, [], all).then).toBe('Run a removed command');
  });
});

describe('sun rules', () => {
  it('describes sun triggers and windows', () => {
    expect(describeTrigger({ type: 'sun', event: 'sunset', offset_min: 0, days: [0, 1, 2, 3, 4, 5, 6] }, [])).toBe('Every day at sunset');
    expect(describeTrigger({ type: 'sun', event: 'sunrise', offset_min: -30, days: [0, 1, 2, 3, 4] }, [])).toBe('Weekdays at 30 min before sunrise');
    expect(describeTrigger({ type: 'sun', event: 'dusk', offset_min: 90, days: [5, 6] }, [])).toBe('Weekends at 1 h 30 min after dusk');
    expect(describeWindow({ from: 'sunset', to: 'sunrise' })).toBe('after dark');
    expect(describeWindow({ from: 'dusk+15', to: '23:00' }, false)).toBe('between 15 min after dusk and 23:00');
    expect(describeWindow({ from: '00:00', to: 'dawn' }, false)).toBe('between midnight and dawn');
  });

  it('parses window edges and knows when a rule needs the location', () => {
    expect(parseEdge('sunrise+30')).toEqual({ sun: 'sunrise', offset: 30, time: '' });
    expect(parseEdge('dusk-15')).toEqual({ sun: 'dusk', offset: -15, time: '' });
    expect(parseEdge('18:00').sun).toBeNull();
    expect(sunEdge('sunset', -10)).toBe('sunset-10');
    expect(sunEdge('dawn')).toBe('dawn');
    const arrive = { type: 'arrive', who: { kind: 'anyone' } } as const;
    expect(usesSun({ trigger: arrive, condition: { window: { from: 'sunset', to: 'sunrise' } } })).toBe(true);
    expect(usesSun({ trigger: arrive, condition: { window: { from: '18:00', to: '00:00' } } })).toBe(false);
    expect(usesSun({ trigger: { type: 'sun', event: 'dawn', offset_min: 0, days: [0] }, condition: {} })).toBe(true);
  });
});
