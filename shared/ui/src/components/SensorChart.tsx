'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { SensorReading, getDeviceReadings } from '@/lib/api';

type TimeRange = '1h' | '6h' | '24h' | '7d';

const RANGE_SECONDS: Record<TimeRange, number> = {
  '1h': 3600, '6h': 6 * 3600, '24h': 24 * 3600, '7d': 7 * 24 * 3600,
};

function formatTooltipTime(iso: string, range: TimeRange): string {
  const d = new Date(iso);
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
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  // The history is opt-in: a full-height chart on every gauge makes each grid
  // row as tall as its tallest tile, which leaves big holes next to the compact
  // toggles. Collapsed, every gauge is the same height as a toggle.
  const [open, setOpen] = useState(false);
  const plotRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!deviceId || !open) { setReadings([]); return; }
    setHoverIdx(null);
    const since = new Date(Date.now() - RANGE_SECONDS[range] * 1000).toISOString();
    getDeviceReadings(deviceId, topic, since).then(setReadings);
  }, [deviceId, topic, range, open]);

  const handleMouseMove = useCallback((e: React.MouseEvent) => {
    if (!plotRef.current || readings.length < 2) return;
    const rect = plotRef.current.getBoundingClientRect();
    const frac = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const newIdx = Math.round(frac * (readings.length - 1));
    setHoverIdx(prev => prev === newIdx ? prev : newIdx);
  }, [readings.length]);

  const handleMouseLeave = useCallback(() => setHoverIdx(null), []);

  const n = readings.length;
  let pathD = '';
  const points: { x: number; y: number }[] = [];

  if (n >= 2) {
    const vals = readings.map(r => r.value);
    const dmin = Math.min(...vals);
    const dmax = Math.max(...vals);
    const pad = (dmax - dmin) * 0.18 || 1;
    const loY = dmin - pad;
    const hiY = dmax + pad;
    for (let i = 0; i < n; i++) {
      points.push({
        x: i / (n - 1) * 100,
        y: (1 - (readings[i].value - loY) / (hiY - loY)) * 100,
      });
    }
    pathD = points.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x.toFixed(2)} ${p.y.toFixed(2)}`).join(' ');
  }

  const hoverX = hoverIdx !== null && points[hoverIdx] ? points[hoverIdx].x : null;
  const hoverY = hoverIdx !== null && points[hoverIdx] ? points[hoverIdx].y : null;
  const hoverReading = hoverIdx !== null ? readings[hoverIdx] : null;

  const tooltipTransform = (() => {
    if (hoverX === null) return 'translateX(-50%)';
    if (hoverX < 20) return 'translateX(-12px)';
    if (hoverX > 80) return 'translateX(calc(-100% + 12px))';
    return 'translateX(-50%)';
  })();

  const isNarrow = layout === 'narrow';

  return (
    <div style={{
      display: 'flex', flexDirection: 'column', gap: 0,
      padding: '15px 18px', borderRadius: 12,
      background: '#15171d', border: '2px solid #2c313c',
      minWidth: 0, opacity: connected ? 1 : 0.45,
      gridColumn: isNarrow ? '1 / -1' : undefined,
    }}>
      {/* Header row */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 9 }}>
        <span style={{ fontSize: isNarrow ? 13 : 14, fontWeight: 700, color: isNarrow ? '#c6cad4' : '#e8eaf0' }}>
          {componentLabel}
        </span>
        <span style={{
          width: isNarrow ? 6 : 7, height: isNarrow ? 6 : 7, borderRadius: '50%', flexShrink: 0,
          background: connected ? '#34d27b' : '#6f7787',
        }} />
        <span style={{ flex: 1 }} />
        <span style={{ fontSize: isNarrow ? 24 : 26, fontWeight: 800, color: '#fff', letterSpacing: '-0.02em', lineHeight: 1 }}>
          {currentValueLabel}
        </span>
        <button
          type="button"
          onClick={() => setOpen(o => !o)}
          aria-expanded={open}
          aria-label={open ? `Hide ${componentLabel} history` : `Show ${componentLabel} history`}
          title={open ? 'Hide history' : 'Show history'}
          style={{
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            width: 24, height: 24, flexShrink: 0, marginLeft: 2,
            padding: 0, border: 'none', borderRadius: 7,
            background: 'transparent', color: '#8a919d', cursor: 'pointer',
            transition: 'color 0.15s ease, background 0.15s ease',
          }}
        >
          <svg
            width="13" height="13" viewBox="0 0 24 24" fill="none"
            stroke="currentColor" strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round"
            style={{ transform: open ? 'rotate(0deg)' : 'rotate(180deg)', transition: 'transform 0.2s ease' }}
          >
            <polyline points="5 15 12 8 19 15" />
          </svg>
        </button>
      </div>

      {/* Gauge */}
      <div>
        <div style={{ width: '100%', height: isNarrow ? 6 : 7, borderRadius: 999, background: '#272b34', overflow: 'hidden' }}>
          <div style={{
            height: '100%', borderRadius: 999, background: color,
            width: `${Math.min(100, Math.round(fraction * 100))}%`,
            transition: 'width 0.4s ease',
          }} />
        </div>
        <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: 6, fontSize: 11, color: '#6f7787' }}>
          <span>{lo}</span>
          <span>{hi}</span>
        </div>
      </div>

      {/* Range pills — only with the history open */}
      {open && (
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
      )}

      {/* Sparkline */}
      {open && (
      <div style={{ position: 'relative', height: 78, width: '100%' }}>
        {n >= 2 ? (
          <div
            ref={plotRef}
            onMouseMove={handleMouseMove}
            onMouseLeave={handleMouseLeave}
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

            {hoverIdx !== null && hoverX !== null && hoverY !== null && hoverReading && (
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
                    {formatTooltipTime(hoverReading.recorded_at, range)}
                  </span>
                  <span style={{ fontSize: 13, fontWeight: 800, color: '#fff' }}>
                    {hoverReading.value.toFixed(1)}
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
      )}
    </div>
  );
}
