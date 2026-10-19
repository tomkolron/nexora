import { describe, expect, it } from 'vitest';
import { attentionCount, formatUptime, issuesKey, parseUtc, signalBars, timeAgo } from './health';

describe('home health helpers', () => {
  it('buckets signal strength like the backend labels it', () => {
    expect(signalBars(-50)).toBe(4);
    expect(signalBars(-67)).toBe(3);
    expect(signalBars(-72)).toBe(2);
    expect(signalBars(-75)).toBe(1);
    expect(signalBars(-85)).toBe(0);
    expect(signalBars(null)).toBeNull();
    expect(signalBars(0)).toBeNull();
  });

  it('reads naive backend timestamps as UTC', () => {
    expect(parseUtc('2026-10-19T12:00:00')).toBe(Date.UTC(2026, 9, 19, 12));
    expect(parseUtc('2026-10-19T12:00:00Z')).toBe(Date.UTC(2026, 9, 19, 12));
  });

  it('says how long ago in plain words', () => {
    const now = Date.UTC(2026, 9, 19, 12);
    expect(timeAgo(null, now)).toBe('never');
    expect(timeAgo('2026-10-19T11:59:40', now)).toBe('just now');
    expect(timeAgo('2026-10-19T11:55:00', now)).toBe('5 min ago');
    expect(timeAgo('2026-10-19T09:00:00', now)).toBe('3 h ago');
    expect(timeAgo('2026-10-16T12:00:00', now)).toBe('3 days ago');
  });

  it('formats uptime compactly', () => {
    expect(formatUptime(300)).toBe('5m');
    expect(formatUptime(5400)).toBe('1h 30m');
    expect(formatUptime(93_784)).toBe('1d 2h');
    expect(formatUptime(null)).toBe('—');
  });

  it('only counts issues worth interrupting for', () => {
    expect(attentionCount(undefined)).toBe(0);
    expect(attentionCount({ critical: 1, warning: 2, info: 5 })).toBe(3);
  });

  it('keys an issue set independently of order', () => {
    expect(issuesKey([{ id: 'b' }, { id: 'a' }])).toBe(issuesKey([{ id: 'a' }, { id: 'b' }]));
  });
});
