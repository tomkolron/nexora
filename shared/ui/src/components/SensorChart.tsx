'use client';
// A sensor on Home. Collapsed it's one tile: the reading, a gauge with today's
// low–high range, and the range as a caption. Tapped, it widens to two grid
// columns in place and shows its history (1h / 6h / 24h / 7d) with a hover
// readout. Only one sensor is open at a time.

import { useCallback, useEffect, useRef, useState } from 'react';
import { Droplet, Gauge, LineChart, Thermometer, X, type LucideIcon } from 'lucide-react';
import { SensorReading, getDeviceReadings } from '@/lib/api';
import { buildSeries, nearestPoint, parseUtc, seriesPath, type SeriesPoint } from '../lib/chartSeries';
import { useExpandedSensor } from '../lib/homeUi';
import { alpha, clock, FONT, T } from '../tokens';
import type { GaugeKind } from './DeviceWidget';

type TimeRange = '1h' | '6h' | '24h' | '7d';

const RANGES: TimeRange[] = ['1h', '6h', '24h', '7d'];
const RANGE_SECONDS: Record<TimeRange, number> = {
  '1h': 3600, '6h': 6 * 3600, '24h': 24 * 3600, '7d': 7 * 24 * 3600,
};
const RANGE_WORDS: Record<TimeRange, string> = {
  '1h': 'Last hour', '6h': 'Last 6 hours', '24h': 'Last 24 hours', '7d': 'Last 7 days',
};

/** Re-read the open history this often, and today's range less often. */
const REFRESH_MS = 30_000;
const TODAY_REFRESH_MS = 5 * 60_000;

const ICON: Record<GaugeKind, LucideIcon> = { temperature: Thermometer, humidity: Droplet, range: Gauge };

const fmt = (v: number) => v.toFixed(1);

function startOfToday(): number {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

function tooltipTime(ms: number, range: TimeRange): string {
  if (range !== '7d') return clock(ms);
  return `${new Date(ms).toLocaleDateString('en-GB', { weekday: 'short' })} ${clock(ms)}`;
}

/** Today's lowest and highest reading, including the live one. */
function useTodayRange(deviceId: string | undefined, topic: string, live: number | null) {
  const [range, setRange] = useState<{ lo: number; hi: number } | null>(null);
  useEffect(() => {
    if (!deviceId) return;
    let cancelled = false;
    const load = () => getDeviceReadings(deviceId, topic, new Date(startOfToday()).toISOString()).then(rows => {
      if (cancelled) return;
      const vals = rows.map(r => r.value).filter(Number.isFinite);
      setRange(vals.length ? { lo: Math.min(...vals), hi: Math.max(...vals) } : null);
    }).catch(() => { /* keep the last good range */ });
    load();
    const t = setInterval(load, TODAY_REFRESH_MS);
    return () => { cancelled = true; clearInterval(t); };
  }, [deviceId, topic]);
  if (live === null) return range;
  if (!range) return { lo: live, hi: live };
  return { lo: Math.min(range.lo, live), hi: Math.max(range.hi, live) };
}

/** The value with its unit set smaller in mono. */
function Reading({ value, unit }: { value: number | null; unit: string }) {
  return (
    <span style={{ display: 'inline-flex', alignItems: 'baseline', gap: 2, flexShrink: 0 }}>
      <span style={{ fontFamily: FONT.display, fontSize: 22, fontWeight: 500, letterSpacing: '-0.02em', color: T.text, fontVariantNumeric: 'tabular-nums', lineHeight: 1 }}>
        {value === null ? '—' : fmt(value)}
      </span>
      {value !== null && unit && <span style={{ fontFamily: FONT.mono, fontSize: 11.5, color: T.muted }}>{unit}</span>}
    </span>
  );
}

function IconCircle({ icon: Icon, size }: { icon: LucideIcon; size: number }) {
  return (
    <span style={{
      width: size, height: size, borderRadius: '50%', background: T.chip, color: T.text2, flexShrink: 0,
      display: 'flex', alignItems: 'center', justifyContent: 'center',
    }}>
      <Icon size={size >= 40 ? 19 : 16} strokeWidth={1.75} aria-hidden />
    </span>
  );
}

/** Area under each unbroken run of the line. */
function areaPath(points: SeriesPoint[]): string {
  const runs: SeriesPoint[][] = [];
  for (const p of points) {
    if (runs.length === 0 || p.gapBefore) runs.push([]);
    runs[runs.length - 1].push(p);
  }
  return runs.filter(r => r.length > 1).map(r =>
    `M ${r[0].x.toFixed(2)} 100 ${r.map(p => `L ${p.x.toFixed(2)} ${p.y.toFixed(2)}`).join(' ')} L ${r[r.length - 1].x.toFixed(2)} 100 Z`,
  ).join(' ');
}

export default function SensorChart({
  id, deviceId, topic, componentLabel, value, unit, min, max, kind, connected,
}: {
  /** Unique per tile, for "one sensor open at a time". */
  id: string;
  deviceId: string | undefined;
  topic: string;
  componentLabel: string;
  value: number | null;
  unit: string;
  /** The gauge's scale. */
  min: number;
  max: number;
  kind: GaugeKind;
  connected: boolean;
  layout: 'wide' | 'narrow';
}) {
  const [open, setOpen] = useExpandedSensor(id);
  const [range, setRange] = useState<TimeRange>('24h');
  const [readings, setReadings] = useState<SensorReading[]>([]);
  const [win, setWin] = useState<{ start: number; end: number }>({ start: 0, end: 0 });
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const plotRef = useRef<HTMLDivElement>(null);
  const today = useTodayRange(deviceId, topic, value);
  const Icon = ICON[kind];

  // History is only fetched while the tile is open.
  useEffect(() => {
    if (!open || !deviceId) { setReadings([]); return; }
    setHoverIdx(null);
    let cancelled = false;
    const load = () => {
      const end = Date.now();
      const start = end - RANGE_SECONDS[range] * 1000;
      getDeviceReadings(deviceId, topic, new Date(start).toISOString()).then(rows => {
        if (cancelled) return;
        setReadings(rows);
        setWin({ start, end });
      }).catch(() => { /* keep the last good history */ });
    };
    load();
    const timer = setInterval(load, REFRESH_MS);
    return () => { cancelled = true; clearInterval(timer); };
  }, [open, deviceId, topic, range]);

  // Never zoom in past 5 % of the gauge's own range, so noise doesn't look like swings.
  const minSpan = max > min ? (max - min) * 0.05 : 1;
  const points = buildSeries(readings, win.start, win.end, { buckets: 120, minSpan });
  const n = points.length;

  const handlePointerMove = useCallback((e: React.PointerEvent) => {
    if (!plotRef.current || n < 2) return;
    const rect = plotRef.current.getBoundingClientRect();
    const x = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width)) * 100;
    const next = nearestPoint(points, x);
    setHoverIdx(prev => prev === next ? prev : next);
  // points is rebuilt every render; its length and the window identify it.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [n, win.start, win.end]);

  const pos = (v: number) => `${Math.min(100, Math.max(0, ((v - min) / (max - min || 1)) * 100))}%`;
  const hover = hoverIdx !== null ? points[hoverIdx] ?? null : null;

  if (!open) {
    return (
      <div
        role="button"
        tabIndex={0}
        onClick={() => setOpen(true)}
        onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setOpen(true); } }}
        aria-label={`${componentLabel}: ${value === null ? 'no reading' : `${fmt(value)}${unit}`}. Show history`}
        style={{
          minHeight: 148, minWidth: 0, boxSizing: 'border-box', padding: '14px 14px 16px 16px', borderRadius: 16,
          display: 'flex', flexDirection: 'column', justifyContent: 'space-between', gap: 16,
          background: T.surface, border: `1px solid ${T.border}`, cursor: 'pointer',
          opacity: connected ? 1 : 0.55, userSelect: 'none',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between' }}>
          <IconCircle icon={Icon} size={40} />
          <LineChart size={16} strokeWidth={1.75} color={T.faint} aria-hidden style={{ marginTop: 4 }} />
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8, minWidth: 0 }}>
          <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, minWidth: 0 }}>
            <span style={{ flex: 1, minWidth: 0, fontSize: 15, fontWeight: 600, color: T.text2, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
              {componentLabel}
            </span>
            <Reading value={value} unit={unit} />
          </div>
          <div style={{ position: 'relative', height: 4, borderRadius: 999, background: T.border }}>
            {today && (
              <div style={{
                position: 'absolute', top: 0, bottom: 0, left: pos(today.lo),
                width: `calc(${pos(today.hi)} - ${pos(today.lo)})`, minWidth: 4, borderRadius: 999, background: T.range,
              }} />
            )}
            {value !== null && (
              <div style={{
                position: 'absolute', top: '50%', left: pos(value), width: 8, height: 8, borderRadius: '50%',
                background: T.text, boxShadow: `0 0 0 2px ${T.surface}`, transform: 'translate(-50%, -50%)',
                transition: 'left 0.4s ease',
              }} />
            )}
          </div>
          <span style={{ fontFamily: FONT.mono, fontSize: 11, color: connected ? T.faint : T.reconnecting }}>
            {!connected ? 'Offline' : today ? `${fmt(today.lo)}–${fmt(today.hi)} today` : 'No readings today'}
          </span>
        </div>
      </div>
    );
  }

  const vals = readings
    .filter(r => { const t = parseUtc(r.recorded_at); return t >= win.start && t <= win.end && Number.isFinite(r.value); })
    .map(r => r.value);
  const stats = vals.length ? {
    lo: Math.min(...vals), hi: Math.max(...vals), avg: vals.reduce((a, b) => a + b, 0) / vals.length,
  } : null;
  const u = unit.startsWith('°') || unit === '%' ? unit : unit ? ` ${unit}` : '';

  return (
    <div style={{
      gridColumn: 'span 2', minWidth: 0, boxSizing: 'border-box', padding: '14px 14px 14px 16px', borderRadius: 16,
      display: 'flex', flexDirection: 'column', gap: 10, background: T.surface, border: `1px solid ${T.borderStrong}`,
    }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        <IconCircle icon={Icon} size={32} />
        <div style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
          <span style={{ fontSize: 13.5, fontWeight: 500, color: T.muted, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{componentLabel}</span>
          <Reading value={value} unit={unit} />
        </div>
        <span style={{ flex: 1 }} />
        <div role="radiogroup" aria-label="History range" style={{
          display: 'flex', padding: 3, borderRadius: 9, background: T.bg, border: `1px solid ${T.border}`,
        }}>
          {RANGES.map(r => {
            const sel = r === range;
            return (
              <button key={r} type="button" role="radio" aria-checked={sel} onClick={() => { setRange(r); setHoverIdx(null); }} style={{
                padding: '5px 10px', borderRadius: 6, border: 'none', cursor: 'pointer', fontFamily: 'inherit',
                fontSize: 12.5, fontWeight: 500, background: sel ? T.border : 'transparent', color: sel ? T.text : T.muted,
              }}>{r}</button>
            );
          })}
        </div>
        <button type="button" onClick={() => setOpen(false)} aria-label="Close history" style={{
          width: 32, height: 32, borderRadius: 9, border: 'none', background: T.surface2, color: T.text2, cursor: 'pointer',
          display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 0, flexShrink: 0,
        }}><X size={16} strokeWidth={1.75} aria-hidden /></button>
      </div>

      <div data-no-swipe style={{ position: 'relative', height: 96, touchAction: 'pan-y' }}>
        {n >= 2 ? (
          <div
            ref={plotRef}
            onPointerMove={handlePointerMove}
            onPointerDown={handlePointerMove}
            onPointerLeave={() => setHoverIdx(null)}
            style={{ position: 'absolute', left: 0, right: 0, top: 26, bottom: 0, cursor: 'crosshair' }}
          >
            <svg width="100%" height="100%" viewBox="0 0 100 100" preserveAspectRatio="none" style={{ overflow: 'visible', display: 'block' }}>
              {[25, 50, 75].map(y => (
                <line key={y} x1="0" y1={y} x2="100" y2={y} stroke={T.hairline} strokeWidth="1" vectorEffect="non-scaling-stroke" />
              ))}
              <path d={areaPath(points)} fill={alpha(T.accent, 0.1)} stroke="none" />
              <path d={seriesPath(points)} fill="none" stroke={T.chartLine} strokeWidth="1.8"
                vectorEffect="non-scaling-stroke" strokeLinejoin="round" strokeLinecap="round" />
            </svg>
            {hover && (
              <>
                <div style={{ position: 'absolute', left: `${hover.x}%`, top: 0, bottom: 0, borderLeft: `1px dashed ${T.range}`, pointerEvents: 'none' }} />
                <div style={{
                  position: 'absolute', left: `${hover.x}%`, top: `${hover.y}%`, width: 10, height: 10, borderRadius: '50%',
                  background: T.chartLine, boxShadow: `0 0 0 2px ${T.surface}`, transform: 'translate(-50%, -50%)', pointerEvents: 'none',
                }} />
                <div style={{
                  position: 'absolute', top: -26, left: `${hover.x}%`, pointerEvents: 'none', whiteSpace: 'nowrap', zIndex: 5,
                  // Clamped to the chart's edges.
                  transform: hover.x < 15 ? 'translateX(-4px)' : hover.x > 85 ? 'translateX(calc(-100% + 4px))' : 'translateX(-50%)',
                  display: 'flex', alignItems: 'baseline', gap: 8, padding: '5px 10px', borderRadius: 8,
                  background: T.surface2, border: `1px solid ${T.borderStrong}`,
                }}>
                  <span style={{ fontFamily: FONT.mono, fontSize: 11, color: T.muted }}>{tooltipTime(hover.t, range)}</span>
                  <span style={{ fontSize: 14, fontWeight: 600, color: T.text }}>{fmt(hover.value)}{u}</span>
                </div>
              </>
            )}
          </div>
        ) : (
          <div style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', fontFamily: FONT.mono, fontSize: 11.5, color: T.faint }}>
            {!deviceId ? 'No device' : 'No readings in this range'}
          </div>
        )}
      </div>

      <div style={{ display: 'flex', flexWrap: 'wrap', columnGap: 16, rowGap: 4, fontFamily: FONT.mono, fontSize: 11.5, color: T.muted }}>
        <span>{RANGE_WORDS[range]}</span>
        {stats && <span>Low {fmt(stats.lo)}{u}</span>}
        {stats && <span>High {fmt(stats.hi)}{u}</span>}
        {stats && <span>Avg {fmt(stats.avg)}{u}</span>}
      </div>
    </div>
  );
}
