'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { SensorReading, getDeviceReadings } from '@/lib/api';
import { buildSeries, nearestPoint, seriesPath } from '../lib/chartSeries';
import { ChartLine } from 'lucide-react';
import { Sheet } from './AutomationUI';

type TimeRange = '1h' | '6h' | '24h' | '7d';

const RANGE_SECONDS: Record<TimeRange, number> = {
  '1h': 3600, '6h': 6 * 3600, '24h': 24 * 3600, '7d': 7 * 24 * 3600,
};

/** Re-read the history this often while the chart is on screen. */
const REFRESH_MS = 30_000;

function formatTooltipTime(ms: number, range: TimeRange): string {
  const d = new Date(ms);
  if (range === '7d') return d.toLocaleDateString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' });
  return d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
}

function hexToRgba(hex: string, alpha: number): string {
  const m = hex.match(/^#([0-9a-f]{6})$/i);
  if (!m) return `rgba(167,139,250,${alpha})`;
  const n = parseInt(m[1], 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${alpha})`;
}

export default function SensorChart({
  deviceId, topic, color, componentLabel, currentValueLabel,
  fraction, lo, hi, connected, layout,
}: {
  deviceId: string | undefined;
  topic: string;
  color: string;
  componentLabel: string;
  currentValueLabel: string;
  fraction: number;
  lo: string;
  hi: string;
  connected: boolean;
  layout: 'wide' | 'narrow';
}) {
  const [range, setRange] = useState<TimeRange>('6h');
  const [readings, setReadings] = useState<SensorReading[]>([]);
  const [win, setWin] = useState<{ start: number; end: number }>({ start: 0, end: 0 });
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  // The tile is compact (a toggle's size); its history opens in a sheet, and
  // is only fetched while that sheet is open.
  const [open, setOpen] = useState(false);
  const plotRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    if (!deviceId) { setReadings([]); return; }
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

  // Never zoom in past 5 % of the gauge's own range (e.g. 4 °C on a 0–80 °C
  // gauge), so sensor noise doesn't look like wild swings.
  const gaugeSpan = parseFloat(hi) - parseFloat(lo);
  const minSpan = Number.isFinite(gaugeSpan) && gaugeSpan > 0 ? gaugeSpan * 0.05 : 1;
  const points = buildSeries(readings, win.start, win.end, { buckets: 120, minSpan });
  const n = points.length;
  const pathD = seriesPath(points);

  const handlePointerMove = useCallback((e: React.PointerEvent) => {
    if (!plotRef.current || n < 2) return;
    const rect = plotRef.current.getBoundingClientRect();
    const x = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width)) * 100;
    const newIdx = nearestPoint(points, x);
    setHoverIdx(prev => prev === newIdx ? prev : newIdx);
  // points is rebuilt every render; its length and the window identify it.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [n, win.start, win.end]);

  const handlePointerLeave = useCallback(() => setHoverIdx(null), []);

  const hoverX = hoverIdx !== null && points[hoverIdx] ? points[hoverIdx].x : null;
  const hoverY = hoverIdx !== null && points[hoverIdx] ? points[hoverIdx].y : null;
  const hoverPoint = hoverIdx !== null ? points[hoverIdx] ?? null : null;

  const tooltipTransform = (() => {
    if (hoverX === null) return 'translateX(-50%)';
    if (hoverX < 20) return 'translateX(-12px)';
    if (hoverX > 80) return 'translateX(calc(-100% + 12px))';
    return 'translateX(-50%)';
  })();

  const isNarrow = layout === 'narrow';
  const pct = `${Math.min(100, Math.round(fraction * 100))}%`;
  const dot = (size: number) => (
    <span style={{
      width: size, height: size, borderRadius: '50%', flexShrink: 0,
      background: connected ? '#34d27b' : '#6f7787',
    }} />
  );
  const bar = (height: number) => (
    <div style={{ width: '100%', height, borderRadius: 999, background: '#272b34', overflow: 'hidden' }}>
      <div style={{ height: '100%', borderRadius: 999, background: color, width: pct, transition: 'width 0.4s ease' }} />
    </div>
  );

  // Compact tile: same footprint as a toggle in each layout.
  const tile = (
    <button
      type="button"
      onClick={() => setOpen(true)}
      aria-label={`${componentLabel}: ${currentValueLabel}. Show history`}
      style={isNarrow ? {
        display: 'flex', flexDirection: 'column', justifyContent: 'space-between', gap: 10,
        padding: 14, borderRadius: 14, minHeight: 118, width: '100%', textAlign: 'left',
        background: '#15171d', border: '2px solid #2c313c', cursor: 'pointer', fontFamily: 'inherit',
        opacity: connected ? 1 : 0.45, minWidth: 0,
      } : {
        display: 'flex', alignItems: 'center', gap: 14, padding: '15px 18px', borderRadius: 12,
        width: '100%', textAlign: 'left', background: '#15171d', border: '2px solid #2c313c',
        cursor: 'pointer', fontFamily: 'inherit', opacity: connected ? 1 : 0.45, minWidth: 0,
      }}
    >
      {isNarrow ? (
        <>
          <div style={{ display: 'flex', alignItems: 'center', gap: 7, width: '100%' }}>
            <span style={{ fontSize: 24, fontWeight: 800, color: '#fff', letterSpacing: '-0.02em', lineHeight: 1 }}>{currentValueLabel}</span>
            <span style={{ flex: 1 }} />
            <ChartLine size={16} color="#6f7787" aria-hidden />
          </div>
          <div style={{ width: '100%', display: 'flex', flexDirection: 'column', gap: 8 }}>
            {bar(5)}
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
              <span style={{ fontSize: 15, fontWeight: 700, color: '#c6cad4', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{componentLabel}</span>
              {dot(6)}
            </div>
          </div>
        </>
      ) : (
        <>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8, flex: 1, minWidth: 0 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span style={{ fontSize: 14, fontWeight: 700, color: '#e8eaf0', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{componentLabel}</span>
              {dot(7)}
            </div>
            {bar(6)}
          </div>
          <span style={{ fontSize: 24, fontWeight: 800, color: '#fff', letterSpacing: '-0.02em', lineHeight: 1, flexShrink: 0 }}>{currentValueLabel}</span>
          <ChartLine size={16} color="#6f7787" aria-hidden style={{ flexShrink: 0 }} />
        </>
      )}
    </button>
  );

  return (
    <>
    {tile}
    <Sheet
      open={open}
      // Drop the history on close, so reopening never flashes an old range.
      onClose={() => { setOpen(false); setHoverIdx(null); setReadings([]); }}
      title={componentLabel}
      subtitle="History"
    >
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      {/* Current value and gauge */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 9 }}>
        {dot(7)}
        <span style={{ fontSize: 13, color: '#9aa1ad' }}>{connected ? 'Live' : 'Last known'}</span>
        <span style={{ flex: 1 }} />
        <span style={{ fontSize: 28, fontWeight: 800, color: '#fff', letterSpacing: '-0.02em', lineHeight: 1 }}>
          {currentValueLabel}
        </span>
      </div>
      <div>
        {bar(7)}
        <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: 6, fontSize: 11, color: '#6f7787' }}>
          <span>{lo}</span>
          <span>{hi}</span>
        </div>
      </div>

      {/* Range pills */}
      <div style={{ display: 'flex', gap: 5, justifyContent: 'flex-end' }}>
        {(['1h', '6h', '24h', '7d'] as TimeRange[]).map(r => {
          const active = r === range;
          return (
            <button key={r} onClick={() => { setRange(r); setHoverIdx(null); }} style={{
              padding: '5px 11px', borderRadius: 9, fontSize: 12, fontWeight: 700,
              cursor: 'pointer', fontFamily: 'inherit',
              border: `2px solid ${active ? color : '#2c313c'}`,
              background: active ? hexToRgba(color, 0.13) : '#1b1e26',
              color: active ? '#f4f1fd' : '#9aa1ad',
              transition: 'background 0.15s ease, border-color 0.15s ease, color 0.15s ease',
            }}>{r}</button>
          );
        })}
      </div>

      {/* Sparkline */}
      <div data-no-swipe style={{ position: 'relative', height: 150, width: '100%', touchAction: 'pan-y' }}>
        {n >= 2 ? (
          <div
            ref={plotRef}
            onPointerMove={handlePointerMove}
            onPointerDown={handlePointerMove}
            onPointerLeave={handlePointerLeave}
            style={{ position: 'absolute', left: 0, right: 0, top: 28, bottom: 2, cursor: 'crosshair' }}
          >
            <svg width="100%" height="100%" viewBox="0 0 100 100" preserveAspectRatio="none" style={{ overflow: 'visible' }}>
              <line x1="0" y1="50" x2="100" y2="50"
                stroke="#23262f" strokeWidth="1" strokeDasharray="2 5"
                vectorEffect="non-scaling-stroke"
              />
              <path d={pathD} fill="none" stroke={color} strokeWidth="2.2"
                vectorEffect="non-scaling-stroke" strokeLinejoin="round" strokeLinecap="round"
              />
            </svg>

            {hoverIdx !== null && hoverX !== null && hoverY !== null && hoverPoint && (
              <>
                <div style={{
                  position: 'absolute', left: `${hoverX}%`, top: 0, bottom: 0,
                  borderLeft: '1px dashed #545b6b', pointerEvents: 'none',
                }} />
                <div style={{
                  position: 'absolute', left: `${hoverX}%`, top: `${hoverY}%`,
                  width: 11, height: 11, borderRadius: '50%',
                  background: color, border: '2px solid #15171d',
                  boxShadow: `0 0 0 2px ${color}`,
                  transform: 'translate(-50%, -50%)', pointerEvents: 'none',
                }} />
                <div style={{
                  position: 'absolute', top: -30, left: `${hoverX}%`,
                  background: '#1b1e26', border: '2px solid #2c313c', borderRadius: 10,
                  padding: '6px 10px', boxShadow: '0 8px 20px rgba(0,0,0,0.45)',
                  pointerEvents: 'none', whiteSpace: 'nowrap', zIndex: 5,
                  transform: tooltipTransform,
                  display: 'flex', flexDirection: 'column', gap: 2,
                }}>
                  <span style={{ fontSize: 11, fontWeight: 700, color: '#9aa1ad' }}>
                    {formatTooltipTime(hoverPoint.t, range)}
                  </span>
                  <span style={{ fontSize: 13, fontWeight: 800, color: '#fff' }}>
                    {hoverPoint.value.toFixed(1)}
                  </span>
                </div>
              </>
            )}
          </div>
        ) : (
          <div style={{
            position: 'absolute', inset: 0, display: 'flex',
            alignItems: 'center', justifyContent: 'center',
            fontSize: 12, color: '#6f7787',
          }}>
            {!deviceId ? 'No device' : 'No data yet'}
          </div>
        )}
      </div>
    </div>
    </Sheet>
    </>
  );
}
