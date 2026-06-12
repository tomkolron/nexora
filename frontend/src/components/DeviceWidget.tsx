'use client';
import { Box, HStack, Text } from '@chakra-ui/react';
import { TemplateComponent } from '@/lib/api';

export function parseComponentColor(config: string): string {
  try { return JSON.parse(config)?.color || '#a78bfa'; } catch { return '#a78bfa'; }
}

function parseConfig(raw: string): Record<string, unknown> {
  try { return JSON.parse(raw) ?? {}; } catch { return {}; }
}

// Math-convention polar → Cartesian (0°=East, +y down matches SVG)
function polar(r: number, deg: number): [number, number] {
  const a = (deg * Math.PI) / 180;
  return [48 + r * Math.cos(a), 48 + r * Math.sin(a)];
}

function buildArcPath(r: number, startDeg: number, sweepDeg: number): string {
  const [x0, y0] = polar(r, startDeg);
  const [x1, y1] = polar(r, startDeg + sweepDeg);
  const large = Math.abs(sweepDeg) > 180 ? 1 : 0;
  return `M${x0.toFixed(2)} ${y0.toFixed(2)} A${r} ${r} 0 ${large} 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`;
}

const GAUGE_R = 40;
const GAUGE_START = 150;
const GAUGE_SWEEP = 240;
const trackPath = buildArcPath(GAUGE_R, GAUGE_START, GAUGE_SWEEP);

type Props = {
  component: TemplateComponent;
  state: string | undefined;
  connected: boolean;
  onCommand: (cmdSuffix: string, value: string) => void;
  /** undefined = room-editor embedded mode; 'wide'/'narrow' = dashboard card/tile */
  layout?: 'wide' | 'narrow';
};

function hexToRgba(hex: string, alpha: number): string {
  const m = hex.match(/^#([0-9a-f]{6})$/i);
  if (!m) return `rgba(167,139,250,${alpha})`;
  const n = parseInt(m[1], 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${alpha})`;
}

// ─── Flat pill toggle (visual only, used in wide layout) ─────────────────────
function PillToggle({ isOn, color }: { isOn: boolean; color: string }) {
  return (
    <div style={{
      width: 52, height: 28, borderRadius: 999, flexShrink: 0,
      background: isOn ? color : '#373d49',
      position: 'relative',
      transition: 'background 0.18s ease',
    }}>
      <div style={{
        position: 'absolute', width: 22, height: 22, borderRadius: '50%',
        background: '#ffffff', top: 3, left: 3,
        transition: 'transform 0.18s ease',
        transform: isOn ? 'translateX(24px)' : 'translateX(0)',
      }} />
    </div>
  );
}

// ─── Arc gauge SVG ────────────────────────────────────────────────────────────
function GaugeArc({ fraction, accentColor, size, strokeWidth }: {
  fraction: number; accentColor: string; size: number; strokeWidth: number;
}) {
  const valuePath = fraction > 0
    ? buildArcPath(GAUGE_R, GAUGE_START, GAUGE_SWEEP * Math.min(fraction, 0.9999))
    : null;
  return (
    <svg viewBox="0 0 96 96" width={size} height={size}>
      <path d={trackPath} fill="none" stroke="#272b34" strokeWidth={strokeWidth} strokeLinecap="round" />
      {valuePath && (
        <path d={valuePath} fill="none" stroke={accentColor} strokeWidth={strokeWidth} strokeLinecap="round" />
      )}
    </svg>
  );
}

export default function DeviceWidget({ component, state, connected, onCommand, layout }: Props) {
  const cfg = parseConfig(component.config);
  const color = (cfg.color as string) || '#a78bfa';

  // ── Dashboard wide card layout ──────────────────────────────────────────────
  if (layout === 'wide') {
    if (component.component_type === 'toggle') {
      const isOn = state === 'ON';
      return (
        <button
          onClick={() => connected && onCommand(component.cmd_suffix ?? 'cmd', isOn ? 'OFF' : 'ON')}
          style={{
            display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 14,
            padding: '15px 18px', borderRadius: 12,
            background: '#15171d', border: '2px solid #2c313c',
            cursor: connected ? 'pointer' : 'default',
            opacity: connected ? 1 : 0.45,
            width: '100%', textAlign: 'left',
            transition: 'opacity 0.18s ease',
          }}
        >
          <div style={{ display: 'flex', flexDirection: 'column', gap: 5, flex: 1, minWidth: 0 }}>
            <span style={{ fontSize: 15, fontWeight: 700, color: '#e8eaf0', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
              {component.label}
            </span>
            <span style={{ fontSize: 12, fontWeight: 800, letterSpacing: '0.1em', color: isOn ? color : '#6f7787', transition: 'color 0.18s ease' }}>
              {isOn ? 'ON' : 'OFF'}
            </span>
          </div>
          <PillToggle isOn={isOn} color={color} />
        </button>
      );
    }

    if (component.component_type === 'gauge') {
      const { label, fraction, lo, hi } = resolveGauge(cfg, state);
      return (
        <div style={{
          display: 'flex', alignItems: 'center', gap: 16,
          padding: '13px 18px', borderRadius: 12,
          background: '#15171d', border: '2px solid #2c313c',
          opacity: connected ? 1 : 0.45,
          transition: 'opacity 0.18s ease',
        }}>
          <div style={{ position: 'relative', width: 78, height: 78, flexShrink: 0 }}>
            <GaugeArc fraction={fraction} accentColor={color} size={78} strokeWidth={9} />
            <div style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
              <span style={{ fontSize: 15, fontWeight: 800, color: '#ffffff' }}>{label}</span>
            </div>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <span style={{ fontSize: 14, fontWeight: 700, color: '#e8eaf0' }}>{component.label}</span>
            <span style={{ fontSize: 12, fontWeight: 400, color: '#6f7787' }}>{lo} – {hi}</span>
          </div>
        </div>
      );
    }

    // generic read-only wide card
    return (
      <div style={{
        display: 'flex', alignItems: 'center', gap: 14,
        padding: '15px 18px', borderRadius: 12,
        background: '#15171d', border: '2px solid #2c313c',
        opacity: connected ? 1 : 0.45,
      }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 5, flex: 1, minWidth: 0 }}>
          <span style={{ fontSize: 14, fontWeight: 700, color: '#e8eaf0' }}>{component.label}</span>
          <span style={{ fontSize: 15, fontWeight: 800, color: color }}>{state ?? '—'}</span>
        </div>
      </div>
    );
  }

  // ── Dashboard narrow tile layout ────────────────────────────────────────────
  if (layout === 'narrow') {
    if (component.component_type === 'toggle') {
      const isOn = state === 'ON';
      return (
        <button
          onClick={() => connected && onCommand(component.cmd_suffix ?? 'cmd', isOn ? 'OFF' : 'ON')}
          style={{
            display: 'flex', flexDirection: 'column', alignItems: 'flex-start',
            justifyContent: 'space-between', gap: 14,
            padding: 14, borderRadius: 14, minHeight: 118,
            cursor: connected ? 'pointer' : 'default',
            width: '100%', textAlign: 'left',
            background: isOn ? hexToRgba(color, 0.10) : '#15171d',
            border: `2px solid ${isOn ? color : '#2c313c'}`,
            opacity: connected ? 1 : 0.45,
            transition: 'background 0.18s ease, border-color 0.18s ease, opacity 0.18s ease',
          }}
        >
          <div style={{
            width: 38, height: 38, borderRadius: 11, flexShrink: 0,
            background: isOn ? color : '#272b34',
            transition: 'background 0.18s ease',
          }} />
          <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
            <span style={{
              fontSize: 15, fontWeight: 700, whiteSpace: 'nowrap',
              color: isOn ? '#f4f1fd' : '#c6cad4',
              transition: 'color 0.18s ease',
            }}>
              {component.label}
            </span>
            <span style={{
              fontSize: 15, fontWeight: 800, letterSpacing: '0.06em',
              color: isOn ? color : '#6f7787',
              transition: 'color 0.18s ease',
            }}>
              {isOn ? 'ON' : 'OFF'}
            </span>
          </div>
        </button>
      );
    }

    if (component.component_type === 'gauge') {
      const { label, fraction } = resolveGauge(cfg, state);
      return (
        <div style={{
          display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center',
          minHeight: 118, padding: 14, borderRadius: 14,
          background: '#15171d', border: '2px solid #2c313c',
          opacity: connected ? 1 : 0.45,
        }}>
          <div style={{ position: 'relative', width: 62, height: 62, flexShrink: 0 }}>
            <GaugeArc fraction={fraction} accentColor={color} size={62} strokeWidth={10} />
            <div style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
              <span style={{ fontSize: 12, fontWeight: 800, color: '#ffffff' }}>{label}</span>
            </div>
          </div>
          <span style={{ fontSize: 12, fontWeight: 700, color: '#c6cad4', marginTop: 6, textAlign: 'center' }}>
            {component.label}
          </span>
        </div>
      );
    }

    // generic read-only narrow tile
    return (
      <div style={{
        display: 'flex', flexDirection: 'column', alignItems: 'flex-start',
        justifyContent: 'space-between', gap: 14,
        padding: 14, borderRadius: 14, minHeight: 118,
        background: '#15171d', border: '2px solid #2c313c',
        opacity: connected ? 1 : 0.45,
      }}>
        <span style={{ fontSize: 12, fontWeight: 700, color: '#c6cad4' }}>{component.label}</span>
        <span style={{ fontSize: 15, fontWeight: 800, color: color }}>{state ?? '—'}</span>
      </div>
    );
  }

  // ── Room editor embedded mode (original rendering) ──────────────────────────
  if (component.component_type === 'toggle') {
    const isOn = state === 'ON';
    return (
      <Box h="full" px={3} pt={2} pb={3} display="flex" flexDirection="column">
        <Text fontSize="xs" color="gray.400" fontWeight="medium" noOfLines={1} mb={1}>
          {component.label}
        </Text>
        <Box flex={1} display="flex" flexDirection="column" justifyContent="center" alignItems="center" gap={3}>
          <Text fontSize="sm" fontWeight="semibold" color={isOn ? color : 'gray.500'}>
            {state ?? '—'}
          </Text>
          <Box
            as="button"
            onClick={() => connected && onCommand(component.cmd_suffix ?? 'cmd', isOn ? 'OFF' : 'ON')}
            w="90px" h="46px"
            borderRadius="full"
            bg={isOn ? color : 'gray.600'}
            position="relative"
            transition="background 0.2s"
            opacity={connected ? 1 : 0.45}
            cursor={connected ? 'pointer' : 'not-allowed'}
            border="none"
            p={0}
            flexShrink={0}
          >
            <Box
              position="absolute"
              top="5px"
              left={isOn ? '49px' : '5px'}
              w="36px" h="36px"
              borderRadius="full"
              bg="white"
              transition="left 0.2s"
              boxShadow="0 2px 4px rgba(0,0,0,0.4)"
            />
          </Box>
        </Box>
      </Box>
    );
  }

  if (component.component_type === 'gauge') {
    const { label, fraction, lo, hi } = resolveGauge(cfg, state);
    const displayPct = fraction * 100;

    // Legacy arc helper for the room editor's larger gauge
    const legacyArc = (cx: number, cy: number, r: number, startDeg: number, endDeg: number) => {
      const rad = (d: number) => ((d - 90) * Math.PI) / 180;
      const sx = cx + r * Math.cos(rad(startDeg)), sy = cy + r * Math.sin(rad(startDeg));
      const ex = cx + r * Math.cos(rad(endDeg)), ey = cy + r * Math.sin(rad(endDeg));
      const large = (endDeg - startDeg) > 180 ? 1 : 0;
      return `M ${sx.toFixed(2)} ${sy.toFixed(2)} A ${r} ${r} 0 ${large} 1 ${ex.toFixed(2)} ${ey.toFixed(2)}`;
    };

    const CX = 70, CY = 65, R = 50, SW = 8;
    const START = 225, SWEEP = 270;
    const fillEnd = displayPct > 0 ? START + SWEEP * (displayPct / 100) : START;

    return (
      <Box h="full" px={3} pt={2} pb={2} display="flex" flexDirection="column">
        <Text fontSize="xs" color="gray.400" fontWeight="medium" noOfLines={1} mb={0}>
          {component.label}
        </Text>
        <Box flex={1} display="flex" flexDirection="column" alignItems="center" justifyContent="center">
          <svg viewBox="0 0 140 115" width="100%" style={{ maxWidth: 160 }}>
            <path
              d={legacyArc(CX, CY, R, START, START + SWEEP)}
              fill="none" stroke="#4A5568" strokeWidth={SW} strokeLinecap="round"
            />
            {displayPct > 0 && (
              <path
                d={legacyArc(CX, CY, R, START, fillEnd)}
                fill="none" stroke={color} strokeWidth={SW} strokeLinecap="round"
              />
            )}
            <text x={CX} y={CY + 7} textAnchor="middle" fill="white" fontSize="15" fontWeight="bold">
              {label}
            </text>
          </svg>
          <HStack justify="space-between" w="100%" maxW="160px" mt={-2} px={3}>
            <Text fontSize="xs" color="gray.500">{lo}</Text>
            <Text fontSize="xs" color="gray.500">{hi}</Text>
          </HStack>
        </Box>
      </Box>
    );
  }

  return (
    <Box h="full" px={3} pt={2} pb={3} display="flex" flexDirection="column">
      <Text fontSize="xs" color="gray.400" fontWeight="medium" noOfLines={1} mb={1}>
        {component.label}
      </Text>
      <Box flex={1} display="flex" alignItems="center">
        <Text fontSize="xl" fontWeight="semibold" color={color}>{state ?? '—'}</Text>
      </Box>
    </Box>
  );
}

// ── Shared gauge computation ──────────────────────────────────────────────────
function resolveGauge(cfg: Record<string, unknown>, state: string | undefined) {
  const preset = (cfg.preset as string) ?? 'percentage';
  const num = state !== undefined ? parseFloat(state) : NaN;
  let label = '—', fraction = 0, lo = '0', hi = '100';

  if (preset === 'temperature') {
    const scale = (cfg.scale as string) === 'F' ? 'F' : 'C';
    const unit = scale === 'F' ? '°F' : '°C';
    const [tlo, thi] = scale === 'F' ? [32, 212] : [-40, 100];
    label = state !== undefined ? `${state}${unit}` : '—';
    fraction = isNaN(num) ? 0 : Math.min(1, Math.max(0, (num - tlo) / (thi - tlo)));
    lo = `${tlo}${unit}`; hi = `${thi}${unit}`;
  } else if (preset === 'range') {
    const min = (cfg.min as number) ?? 0;
    const max = (cfg.max as number) ?? 100;
    const unit = (cfg.unit as string) ?? '';
    label = state !== undefined ? `${state}${unit ? ` ${unit}` : ''}` : '—';
    fraction = isNaN(num) ? 0 : Math.min(1, Math.max(0, (num - min) / (max - min)));
    lo = `${min}`; hi = `${max}`;
  } else {
    label = state !== undefined ? `${state}%` : '—';
    fraction = isNaN(num) ? 0 : Math.min(1, Math.max(0, num / 100));
  }

  return { label, fraction, lo, hi };
}
