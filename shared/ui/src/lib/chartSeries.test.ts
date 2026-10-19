import { describe, expect, it } from 'vitest';
import { buildSeries, nearestPoint, parseUtc, seriesPath, type Reading } from './chartSeries';

const T0 = Date.UTC(2026, 0, 1);
const MIN = 60_000;
const at = (min: number, value: number): Reading => ({
  // Backend format: UTC, no zone suffix.
  recorded_at: new Date(T0 + min * MIN).toISOString().replace('Z', ''),
  value,
});

describe('parseUtc', () => {
  it('reads zone-less backend timestamps as UTC, not local time', () => {
    expect(parseUtc('2026-01-01T00:00:00')).toBe(T0);
    expect(parseUtc('2026-01-01T00:00:00Z')).toBe(T0);
    expect(parseUtc('2026-01-01T02:00:00+02:00')).toBe(T0);
  });
});

describe('buildSeries', () => {
  it('places points by time, not by index', () => {
    const pts = buildSeries([at(0, 1), at(10, 2), at(100, 3)], T0, T0 + 100 * MIN, { buckets: 100 });
    expect(pts.map(p => Math.round(p.x))).toEqual([0, 10, 100]);
  });

  it('averages readings that share a bucket', () => {
    const pts = buildSeries([at(0, 10), at(0.5, 20)], T0, T0 + 60 * MIN, { buckets: 10 });
    expect(pts).toHaveLength(1);
    expect(pts[0].value).toBe(15);
  });

  it("doesn't zoom a small wobble to fill the chart", () => {
    const wobble = buildSeries([at(0, 21.0), at(30, 21.1)], T0, T0 + 60 * MIN, { minSpan: 10 });
    const ys = wobble.map(p => p.y);
    expect(Math.max(...ys) - Math.min(...ys)).toBeLessThan(2);
    expect(ys.every(y => y > 0 && y < 100)).toBe(true);
  });

  it('marks a gap where the sensor went quiet so the line lifts', () => {
    const pts = buildSeries([at(0, 1), at(1, 1), at(50, 1), at(51, 1)], T0, T0 + 60 * MIN, { buckets: 60 });
    expect(pts.map(p => p.gapBefore)).toEqual([false, false, true, false]);
    expect(seriesPath(pts)).toMatch(/^M [\d.]+ [\d.]+ L [\d.]+ [\d.]+ M /);
  });

  it('drops readings outside the window or unparseable', () => {
    const pts = buildSeries(
      [at(-5, 1), at(5, 2), at(500, 3), { recorded_at: 'nope', value: 4 }, { recorded_at: at(6, 0).recorded_at, value: NaN }],
      T0,
      T0 + 60 * MIN,
    );
    expect(pts.map(p => p.value)).toEqual([2]);
  });

  it('returns nothing for an empty or inverted window', () => {
    expect(buildSeries([], T0, T0 + MIN)).toEqual([]);
    expect(buildSeries([at(0, 1)], T0 + MIN, T0)).toEqual([]);
  });
});

describe('nearestPoint', () => {
  it('finds the closest point to the pointer', () => {
    const pts = buildSeries([at(0, 1), at(30, 2), at(60, 3)], T0, T0 + 60 * MIN);
    expect(nearestPoint(pts, 40)).toBe(1);
    expect(nearestPoint(pts, 99)).toBe(2);
    expect(nearestPoint([], 50)).toBeNull();
  });
});
