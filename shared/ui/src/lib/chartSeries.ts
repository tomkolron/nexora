// Turns raw sensor readings into a sparkline that reads like the sensor, not
// like its noise: points are placed by time (not index), averaged into a fixed
// number of buckets, and the y-axis never zooms in further than `minSpan`, so a
// 0.1° wobble on a 0–80 °C gauge doesn't fill the whole chart.

export type Reading = { value: number; recorded_at: string };

export type SeriesPoint = {
  /** 0–100, left to right across the time window. */
  x: number;
  /** 0–100, top to bottom. */
  y: number;
  /** Bucket mean of the readings' times (ms) and values. */
  t: number;
  value: number;
  /** True when the sensor was silent for a while before this point: don't join it to the previous one. */
  gapBefore: boolean;
};

/** Backend timestamps are UTC without a zone suffix; Date.parse would read them as local time. */
export function parseUtc(ts: string): number {
  return Date.parse(/(?:[zZ]|[+-]\d\d:?\d\d)$/.test(ts) ? ts : `${ts}Z`);
}

export function buildSeries(
  readings: Reading[],
  startMs: number,
  endMs: number,
  { buckets = 120, minSpan = 1 }: { buckets?: number; minSpan?: number } = {},
): SeriesPoint[] {
  const width = endMs - startMs;
  if (width <= 0 || buckets < 1) return [];

  const sums = new Map<number, { t: number; v: number; n: number }>();
  for (const r of readings) {
    const t = parseUtc(r.recorded_at);
    if (!Number.isFinite(t) || !Number.isFinite(r.value) || t < startMs || t > endMs) continue;
    const i = Math.min(buckets - 1, Math.floor(((t - startMs) / width) * buckets));
    const s = sums.get(i) ?? { t: 0, v: 0, n: 0 };
    s.t += t; s.v += r.value; s.n += 1;
    sums.set(i, s);
  }
  const means = Array.from(sums.entries())
    .sort(([a], [b]) => a - b)
    .map(([i, s]) => ({ i, t: s.t / s.n, value: s.v / s.n }));
  if (means.length === 0) return [];

  const vals = means.map(m => m.value);
  const dmin = Math.min(...vals);
  const dmax = Math.max(...vals);
  const span = Math.max(dmax - dmin, minSpan);
  const mid = (dmin + dmax) / 2;
  const lo = mid - span * 0.59; // 18 % headroom above and below the data
  const hi = mid + span * 0.59;

  // More than 3 empty buckets in a row means the sensor stopped reporting.
  const maxStep = 4;
  return means.map((m, k) => ({
    x: ((m.t - startMs) / width) * 100,
    y: (1 - (m.value - lo) / (hi - lo)) * 100,
    t: m.t,
    value: m.value,
    gapBefore: k > 0 && m.i - means[k - 1].i > maxStep,
  }));
}

/** SVG path for the series, lifting the pen across gaps. */
export function seriesPath(points: SeriesPoint[]): string {
  return points
    .map((p, i) => `${i === 0 || p.gapBefore ? 'M' : 'L'} ${p.x.toFixed(2)} ${p.y.toFixed(2)}`)
    .join(' ');
}

/** Index of the point closest to `x` (0–100), or null when there are none. */
export function nearestPoint(points: SeriesPoint[], x: number): number | null {
  let best: number | null = null;
  for (let i = 0; i < points.length; i++) {
    if (best === null || Math.abs(points[i].x - x) < Math.abs(points[best].x - x)) best = i;
  }
  return best;
}
