'use client';
import { useState, useRef, useEffect } from 'react';
import { Box, HStack, Text } from '@chakra-ui/react';
import { TemplateComponent } from '@/lib/api';

export function parseComponentColor(config: string): string {
  try { return JSON.parse(config)?.color || '#a78bfa'; } catch { return '#a78bfa'; }
}

function parseConfig(raw: string): Record<string, unknown> {
  try { return JSON.parse(raw) ?? {}; } catch { return {}; }
}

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
  /** For ac/tv: resolves sub-topic states like `${topic_suffix}/power` */
  getState?: (topicSuffix: string) => string | undefined;
  connected: boolean;
  onCommand: (cmdSuffix: string, value: string) => void;
  layout?: 'wide' | 'narrow';
};

function hexToRgba(hex: string, alpha: number): string {
  const m = hex.match(/^#([0-9a-f]{6})$/i);
  if (!m) return `rgba(167,139,250,${alpha})`;
  const n = parseInt(m[1], 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${alpha})`;
}

// ─── Pill toggle ──────────────────────────────────────────────────────────────
function PillToggle({ isOn, color }: { isOn: boolean; color: string }) {
  return (
    <div style={{
      width: 52, height: 28, borderRadius: 999, flexShrink: 0,
      background: isOn ? color : '#373d49',
      position: 'relative', transition: 'background 0.18s ease',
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

// ─── Arc gauge ────────────────────────────────────────────────────────────────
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

// ─── AC / TV icons ────────────────────────────────────────────────────────────
const AcIcon = ({ size = 20 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 16 16">
    <g stroke="#16181f" strokeWidth="1.8" strokeLinecap="round">
      <line x1="8" y1="2" x2="8" y2="14" />
      <line x1="2.8" y1="5" x2="13.2" y2="11" />
      <line x1="2.8" y1="11" x2="13.2" y2="5" />
    </g>
  </svg>
);

const TvIcon = ({ size = 20 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 16 16">
    <rect x="2" y="3" width="12" height="8" rx="1.5" fill="none" stroke="#16181f" strokeWidth="1.8" />
    <line x1="6" y1="13.5" x2="10" y2="13.5" stroke="#16181f" strokeWidth="1.8" strokeLinecap="round" />
  </svg>
);

// ─── Segmented button group ───────────────────────────────────────────────────
function SegGroup({ options, current, onSelect }: {
  options: string[]; current: string; onSelect: (v: string) => void;
}) {
  return (
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
      {options.map(opt => {
        const active = opt === current;
        return (
          <button key={opt} onClick={() => onSelect(opt)} style={{
            padding: '9px 15px', borderRadius: 10, fontSize: 13, fontWeight: 700,
            cursor: 'pointer', fontFamily: 'inherit',
            border: active ? '2px solid #a78bfa' : '2px solid #2c313c',
            background: active ? 'rgba(167,139,250,0.13)' : '#1b1e26',
            color: active ? '#f4f1fd' : '#c6cad4',
            transition: 'background 0.15s ease, border-color 0.15s ease, color 0.15s ease',
          }}>{opt}</button>
        );
      })}
    </div>
  );
}

// ─── Step button (temperature / volume) ──────────────────────────────────────
function StepBtn({ label, onClick, small }: { label: string; onClick: () => void; small?: boolean }) {
  const sz = small ? 44 : 52;
  return (
    <button onClick={onClick} style={{
      width: sz, height: sz, borderRadius: small ? 12 : 13,
      border: '2px solid #2c313c', background: '#1b1e26',
      color: '#e8eaf0', fontSize: small ? 21 : 24, fontWeight: 700,
      cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center',
      flexShrink: 0, fontFamily: 'inherit',
    }}>{label}</button>
  );
}

// ─── Section label ────────────────────────────────────────────────────────────
function SLabel({ text, right }: { text: string; right?: React.ReactNode }) {
  return (
    <div style={{
      fontSize: 12, fontWeight: 700, letterSpacing: '0.04em', color: '#9aa1ad',
      marginBottom: 10, display: 'flex', alignItems: 'center', justifyContent: 'space-between',
    }}>
      {text}{right}
    </div>
  );
}

// ─── Compact icon swatch ──────────────────────────────────────────────────────
function IconSwatch({ icon, size = 38 }: { icon: React.ReactNode; size?: number }) {
  return (
    <span style={{
      width: size, height: size, borderRadius: size === 38 ? 10 : 11,
      background: '#a78bfa', display: 'flex', alignItems: 'center',
      justifyContent: 'center', flexShrink: 0,
    }}>{icon}</span>
  );
}

// ─── Main component ───────────────────────────────────────────────────────────
export default function DeviceWidget({ component, state, getState, connected, onCommand, layout }: Props) {
  const [expanded, setExpanded] = useState(false);
  const [launching, setLaunching] = useState<string | null>(null);
  const launchTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (launchTimer.current) clearTimeout(launchTimer.current); }, []);

  const cfg = parseConfig(component.config);
  const color = (cfg.color as string) || '#a78bfa';
  const base = component.topic_suffix;

  // AC sub-state
  const acOn = (getState?.(`${base}/power`) ?? 'OFF') === 'ON';
  const acTemp = parseInt(getState?.(`${base}/temp`) ?? '22', 10) || 22;
  const acMode = getState?.(`${base}/mode`) ?? 'Cool';
  const acFan  = getState?.(`${base}/fan`)  ?? 'Auto';
  const acSwing = getState?.(`${base}/swing`) ?? 'Off';

  // TV sub-state
  const tvOn  = (getState?.(`${base}/power`) ?? 'OFF') === 'ON';
  const tvVol = parseInt(getState?.(`${base}/volume`) ?? '14', 10) || 14;
  const tvApp = getState?.(`${base}/app`) ?? '';

  const toggleAcPower = (e?: React.MouseEvent) => {
    e?.stopPropagation();
    if (acOn) {
      onCommand(`${base}/power_cmd`, 'OFF');
      return;
    }
    // Turning on: the unit can't report its real settings back, so push the
    // values shown in the app too — otherwise the app may read 24°C while the
    // unit is still on its last physical setting. This keeps display ⇄ unit in sync.
    onCommand(`${base}/power_cmd`, 'ON');
    onCommand(`${base}/temp_cmd`, String(acTemp));
    onCommand(`${base}/mode_cmd`, acMode);
    onCommand(`${base}/fan_cmd`, acFan);
    onCommand(`${base}/swing_cmd`, acSwing);
  };
  const toggleTvPower = (e?: React.MouseEvent) => {
    e?.stopPropagation();
    onCommand(`${base}/power_cmd`, tvOn ? 'OFF' : 'ON');
  };
  const acStep = (d: number) => onCommand(`${base}/temp_cmd`, String(Math.max(16, Math.min(30, acTemp + d))));
  const tvStep = (d: number) => onCommand(`${base}/volume_cmd`, String(Math.max(0, Math.min(30, tvVol + d))));
  const launchApp = (name: string) => {
    if (!tvOn) return;
    onCommand(`${base}/app_cmd`, name);
    setLaunching(name);
    if (launchTimer.current) clearTimeout(launchTimer.current);
    launchTimer.current = setTimeout(() => setLaunching(null), 1100);
  };

  // ── Panel contents ──────────────────────────────────────────────────────────
  const acPanelContent = (
    <>
      {/* Power row */}
      <div style={{
        display: 'flex', alignItems: 'center', justifyContent: 'space-between',
        padding: '13px 16px', borderRadius: 12, background: '#1b1e26',
        border: '2px solid #2c313c', marginBottom: 20,
      }}>
        <span style={{ fontSize: 15, fontWeight: 700, color: '#e8eaf0' }}>Power</span>
        <button onClick={toggleAcPower} style={{ border: 'none', background: 'none', padding: 0, cursor: 'pointer' }}>
          <PillToggle isOn={acOn} color="#a78bfa" />
        </button>
      </div>
      {/* Controls (dim when off) */}
      <div style={{ opacity: acOn ? 1 : 0.38, pointerEvents: acOn ? 'auto' : 'none', transition: 'opacity 0.18s ease' }}>
        {/* Temperature */}
        <div>
          <SLabel text="TEMPERATURE" />
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 14 }}>
            <StepBtn label="−" onClick={() => acStep(-1)} />
            <span style={{ fontSize: 42, fontWeight: 800, color: '#fff', letterSpacing: '-0.02em', lineHeight: 1 }}>{acTemp}°C</span>
            <StepBtn label="+" onClick={() => acStep(1)} />
          </div>
        </div>
        {/* Mode */}
        <div style={{ marginTop: 22 }}>
          <SLabel text="MODE" />
          <SegGroup options={['Cool','Heat','Dry','Fan','Auto']} current={acMode} onSelect={v => onCommand(`${base}/mode_cmd`, v)} />
        </div>
        {/* Fan speed */}
        <div style={{ marginTop: 22 }}>
          <SLabel text="FAN SPEED" />
          <SegGroup options={['Low','Mid','High','Auto']} current={acFan} onSelect={v => onCommand(`${base}/fan_cmd`, v)} />
        </div>
        {/* Swing */}
        <div style={{ marginTop: 22, paddingTop: 18, borderTop: '2px solid #21242c' }}>
          <SLabel text="SWING" />
          <SegGroup options={['Off','Horizontal','Vertical','Both']} current={acSwing} onSelect={v => onCommand(`${base}/swing_cmd`, v)} />
        </div>
      </div>
    </>
  );

  const tvApps = [
    { name: 'Spotify', color: '#1DB954' },
    { name: 'YouTube', color: '#FF4747' },
    { name: 'Netflix', color: '#E50914' },
  ];
  const volPct = Math.round(tvVol / 30 * 100);

  const tvPanelContent = (
    <>
      {/* Power row */}
      <div style={{
        display: 'flex', alignItems: 'center', justifyContent: 'space-between',
        padding: '13px 16px', borderRadius: 12, background: '#1b1e26',
        border: '2px solid #2c313c', marginBottom: 20,
      }}>
        <span style={{ fontSize: 15, fontWeight: 700, color: '#e8eaf0' }}>Power</span>
        <button onClick={toggleTvPower} style={{ border: 'none', background: 'none', padding: 0, cursor: 'pointer' }}>
          <PillToggle isOn={tvOn} color="#a78bfa" />
        </button>
      </div>
      {/* Controls (dim when off) */}
      <div style={{ opacity: tvOn ? 1 : 0.38, pointerEvents: tvOn ? 'auto' : 'none', transition: 'opacity 0.18s ease' }}>
        {/* Apps */}
        <div>
          <SLabel text="OPEN APP" />
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3,1fr)', gap: 10 }}>
            {tvApps.map(a => {
              const isLaunching = launching === a.name;
              return (
                <button key={a.name} onClick={() => launchApp(a.name)} style={{
                  display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 8,
                  padding: '14px 8px', borderRadius: 12, cursor: 'pointer', fontFamily: 'inherit',
                  border: isLaunching ? '2px solid #a78bfa' : '2px solid #2c313c',
                  background: isLaunching ? 'rgba(167,139,250,0.12)' : '#1b1e26',
                  transition: 'background 0.15s ease, border-color 0.15s ease',
                }}>
                  <span style={{ width: 34, height: 34, borderRadius: 10, background: a.color, display: 'block' }} />
                  <span style={{ fontSize: 13, fontWeight: 700, color: '#e8eaf0' }}>{a.name}</span>
                  <span style={{ fontSize: 11, fontWeight: 700, letterSpacing: '0.03em', color: isLaunching ? '#a78bfa' : '#6f7787' }}>
                    {isLaunching ? 'Opening…' : 'Open'}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
        {/* Volume */}
        <div style={{ marginTop: 22, paddingTop: 18, borderTop: '2px solid #21242c' }}>
          <SLabel text="VOLUME" right={<span style={{ fontSize: 13, fontWeight: 800, color: '#e8eaf0' }}>{tvVol}</span>} />
          <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            <StepBtn label="−" onClick={() => tvStep(-2)} small />
            <span style={{ flex: 1, height: 8, borderRadius: 999, background: '#272b34', display: 'block', overflow: 'hidden' }}>
              <span style={{ display: 'block', height: '100%', width: `${volPct}%`, background: '#a78bfa', borderRadius: 999, transition: 'width 0.15s ease' }} />
            </span>
            <StepBtn label="+" onClick={() => tvStep(2)} small />
          </div>
        </div>
      </div>
    </>
  );

  // ── Shared overlay wrapper ──────────────────────────────────────────────────
  const panelHeader = (icon: React.ReactNode, label: string, subtitle: string) => (
    <div style={{ display: 'flex', alignItems: 'center', gap: 13, marginBottom: 18 }}>
      <IconSwatch icon={icon} size={40} />
      <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 3 }}>
        <span style={{ fontSize: 17, fontWeight: 800, color: '#fff' }}>{label}</span>
        <span style={{ fontSize: 12, fontWeight: 600, color: '#6f7787' }}>{subtitle}</span>
      </div>
      <button onClick={() => setExpanded(false)} style={{
        width: 38, height: 38, borderRadius: 11, border: '2px solid #2c313c',
        background: '#1b1e26', color: '#9aa1ad', fontSize: 15, cursor: 'pointer',
        display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0, fontFamily: 'inherit',
      }}>✕</button>
    </div>
  );

  const overlay = (header: React.ReactNode, body: React.ReactNode) => (
    <>
      <div
        onClick={() => setExpanded(false)}
        style={{ position: 'fixed', inset: 0, zIndex: 50, background: 'rgba(8,9,12,0.66)' }}
      />
      <div
        onClick={e => e.stopPropagation()}
        style={{
          position: 'fixed', zIndex: 51,
          background: '#15171d', border: '2px solid #2c313c', padding: 20,
          ...(layout === 'wide' ? {
            top: '50%', left: '50%', transform: 'translate(-50%, -50%)',
            width: 'calc(100% - 48px)', maxWidth: 430, borderRadius: 18,
            maxHeight: '90dvh', overflowY: 'auto',
          } : {
            bottom: 0, left: 0, right: 0,
            borderRadius: '18px 18px 0 0',
            maxHeight: '85dvh', overflowY: 'auto',
          }),
        }}
      >
        {header}
        {body}
      </div>
    </>
  );

  // ── Wide card layout ────────────────────────────────────────────────────────
  if (layout === 'wide') {
    if (component.component_type === 'ac') {
      return (
        <>
          <div
            onClick={() => connected && setExpanded(true)}
            style={{
              display: 'flex', alignItems: 'center', gap: 13,
              padding: '15px 18px', borderRadius: 12,
              background: '#15171d', border: '2px solid #2c313c',
              cursor: connected ? 'pointer' : 'default',
              opacity: connected ? 1 : 0.45,
            }}
          >
            <IconSwatch icon={<AcIcon size={20} />} />
            <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 3, minWidth: 0 }}>
              <span style={{ fontSize: 15, fontWeight: 700, color: '#e8eaf0', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{component.label}</span>
              <span style={{ fontSize: 12, fontWeight: 600, color: '#8a919d' }}>
                {acOn ? `${acTemp}°C · ${acMode}` : 'Off'}
              </span>
            </div>
            <button onClick={toggleAcPower} style={{ border: 'none', background: 'none', padding: 0, cursor: 'pointer' }}>
              <PillToggle isOn={acOn} color="#a78bfa" />
            </button>
          </div>
          {expanded && overlay(panelHeader(<AcIcon size={22} />, component.label, 'Air Conditioner'), acPanelContent)}
        </>
      );
    }

    if (component.component_type === 'tv') {
      const tvStatus = tvOn ? (tvApp || 'Home') : 'Standby';
      return (
        <>
          <div
            onClick={() => connected && setExpanded(true)}
            style={{
              display: 'flex', alignItems: 'center', gap: 13,
              padding: '15px 18px', borderRadius: 12,
              background: '#15171d', border: '2px solid #2c313c',
              cursor: connected ? 'pointer' : 'default',
              opacity: connected ? 1 : 0.45,
            }}
          >
            <IconSwatch icon={<TvIcon size={20} />} />
            <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 3, minWidth: 0 }}>
              <span style={{ fontSize: 15, fontWeight: 700, color: '#e8eaf0', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{component.label}</span>
              <span style={{ fontSize: 12, fontWeight: 700, color: tvOn ? '#a78bfa' : '#6f7787' }}>{tvStatus}</span>
            </div>
            <button onClick={toggleTvPower} style={{ border: 'none', background: 'none', padding: 0, cursor: 'pointer' }}>
              <PillToggle isOn={tvOn} color="#a78bfa" />
            </button>
          </div>
          {expanded && overlay(panelHeader(<TvIcon size={22} />, component.label, 'Television'), tvPanelContent)}
        </>
      );
    }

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
            opacity: connected ? 1 : 0.45, width: '100%', textAlign: 'left',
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
          opacity: connected ? 1 : 0.45, transition: 'opacity 0.18s ease',
        }}>
          <div style={{ position: 'relative', width: 78, height: 78, flexShrink: 0 }}>
            <GaugeArc fraction={fraction} accentColor={color} size={78} strokeWidth={9} />
            <div style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
              <span style={{ fontSize: 15, fontWeight: 800, color: '#ffffff' }}>{label}</span>
            </div>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <span style={{ fontSize: 14, fontWeight: 700, color: '#e8eaf0' }}>{component.label}</span>
            <span style={{ fontSize: 12, color: '#6f7787' }}>{lo} – {hi}</span>
          </div>
        </div>
      );
    }

    return (
      <div style={{
        display: 'flex', alignItems: 'center', gap: 14, padding: '15px 18px', borderRadius: 12,
        background: '#15171d', border: '2px solid #2c313c', opacity: connected ? 1 : 0.45,
      }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 5, flex: 1, minWidth: 0 }}>
          <span style={{ fontSize: 14, fontWeight: 700, color: '#e8eaf0' }}>{component.label}</span>
          <span style={{ fontSize: 15, fontWeight: 800, color: color }}>{state ?? '—'}</span>
        </div>
      </div>
    );
  }

  // ── Narrow tile layout ──────────────────────────────────────────────────────
  if (layout === 'narrow') {
    if (component.component_type === 'ac') {
      return (
        <div>
          <button
            onClick={() => connected && setExpanded(true)}
            style={{
              display: 'flex', flexDirection: 'column', alignItems: 'flex-start',
              justifyContent: 'space-between', gap: 14, padding: 14, borderRadius: 14,
              minHeight: 118, width: '100%', cursor: connected ? 'pointer' : 'default',
              background: acOn ? 'rgba(167,139,250,0.10)' : '#15171d',
              border: `2px solid ${acOn ? '#a78bfa' : '#2c313c'}`,
              opacity: connected ? 1 : 0.45,
              transition: 'background 0.18s ease, border-color 0.18s ease',
            }}
          >
            <span style={{ width: 38, height: 38, borderRadius: 10, background: '#a78bfa', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
              <AcIcon size={18} />
            </span>
            <span style={{ fontSize: 15, fontWeight: 700, color: acOn ? '#f4f1fd' : '#c6cad4', transition: 'color 0.18s ease' }}>
              {component.label}
            </span>
          </button>
          {expanded && overlay(panelHeader(<AcIcon size={22} />, component.label, 'Air Conditioner'), acPanelContent)}
        </div>
      );
    }

    if (component.component_type === 'tv') {
      const tvStatus = tvOn ? (tvApp || 'Home') : 'Standby';
      return (
        <div>
          <button
            onClick={() => connected && setExpanded(true)}
            style={{
              display: 'flex', flexDirection: 'column', alignItems: 'flex-start',
              justifyContent: 'space-between', gap: 14, padding: 14, borderRadius: 14,
              minHeight: 118, width: '100%', cursor: connected ? 'pointer' : 'default',
              background: tvOn ? 'rgba(167,139,250,0.10)' : '#15171d',
              border: `2px solid ${tvOn ? '#a78bfa' : '#2c313c'}`,
              opacity: connected ? 1 : 0.45,
              transition: 'background 0.18s ease, border-color 0.18s ease',
            }}
          >
            <span style={{ width: 38, height: 38, borderRadius: 10, background: '#a78bfa', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
              <TvIcon size={18} />
            </span>
            <span style={{ fontSize: 15, fontWeight: 700, color: tvOn ? '#f4f1fd' : '#c6cad4', transition: 'color 0.18s ease' }}>
              {component.label}
            </span>
          </button>
          {expanded && overlay(panelHeader(<TvIcon size={22} />, component.label, 'Television'), tvPanelContent)}
        </div>
      );
    }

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
          <div style={{ width: 38, height: 38, borderRadius: 11, flexShrink: 0, background: isOn ? color : '#272b34', transition: 'background 0.18s ease' }} />
          <span style={{ fontSize: 15, fontWeight: 700, whiteSpace: 'nowrap', color: isOn ? '#f4f1fd' : '#c6cad4', transition: 'color 0.18s ease' }}>
            {component.label}
          </span>
        </button>
      );
    }

    if (component.component_type === 'gauge') {
      const { label, fraction } = resolveGauge(cfg, state);
      return (
        <div style={{
          display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center',
          minHeight: 118, padding: 14, borderRadius: 14,
          background: '#15171d', border: '2px solid #2c313c', opacity: connected ? 1 : 0.45,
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

    return (
      <div style={{
        display: 'flex', flexDirection: 'column', alignItems: 'flex-start',
        justifyContent: 'space-between', gap: 14,
        padding: 14, borderRadius: 14, minHeight: 118,
        background: '#15171d', border: '2px solid #2c313c', opacity: connected ? 1 : 0.45,
      }}>
        <span style={{ fontSize: 12, fontWeight: 700, color: '#c6cad4' }}>{component.label}</span>
        <span style={{ fontSize: 15, fontWeight: 800, color: color }}>{state ?? '—'}</span>
      </div>
    );
  }

  // ── Room editor embedded mode ───────────────────────────────────────────────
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
            w="90px" h="46px" borderRadius="full"
            bg={isOn ? color : 'gray.600'}
            position="relative" transition="background 0.2s"
            opacity={connected ? 1 : 0.45} cursor={connected ? 'pointer' : 'not-allowed'}
            border="none" p={0} flexShrink={0}
          >
            <Box
              position="absolute" top="5px" left={isOn ? '49px' : '5px'}
              w="36px" h="36px" borderRadius="full" bg="white"
              transition="left 0.2s" boxShadow="0 2px 4px rgba(0,0,0,0.4)"
            />
          </Box>
        </Box>
      </Box>
    );
  }

  if (component.component_type === 'gauge') {
    const { label, fraction, lo, hi } = resolveGauge(cfg, state);
    const displayPct = fraction * 100;
    const legacyArc = (cx: number, cy: number, r: number, startDeg: number, endDeg: number) => {
      const rad = (d: number) => ((d - 90) * Math.PI) / 180;
      const sx = cx + r * Math.cos(rad(startDeg)), sy = cy + r * Math.sin(rad(startDeg));
      const ex = cx + r * Math.cos(rad(endDeg)), ey = cy + r * Math.sin(rad(endDeg));
      const large = (endDeg - startDeg) > 180 ? 1 : 0;
      return `M ${sx.toFixed(2)} ${sy.toFixed(2)} A ${r} ${r} 0 ${large} 1 ${ex.toFixed(2)} ${ey.toFixed(2)}`;
    };
    const CX = 70, CY = 65, R = 50, SW = 8, START = 225, SWEEP = 270;
    const fillEnd = displayPct > 0 ? START + SWEEP * (displayPct / 100) : START;
    return (
      <Box h="full" px={3} pt={2} pb={2} display="flex" flexDirection="column">
        <Text fontSize="xs" color="gray.400" fontWeight="medium" noOfLines={1} mb={0}>{component.label}</Text>
        <Box flex={1} display="flex" flexDirection="column" alignItems="center" justifyContent="center">
          <svg viewBox="0 0 140 115" width="100%" style={{ maxWidth: 160 }}>
            <path d={legacyArc(CX, CY, R, START, START + SWEEP)} fill="none" stroke="#4A5568" strokeWidth={SW} strokeLinecap="round" />
            {displayPct > 0 && <path d={legacyArc(CX, CY, R, START, fillEnd)} fill="none" stroke={color} strokeWidth={SW} strokeLinecap="round" />}
            <text x={CX} y={CY + 7} textAnchor="middle" fill="white" fontSize="15" fontWeight="bold">{label}</text>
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
      <Text fontSize="xs" color="gray.400" fontWeight="medium" noOfLines={1} mb={1}>{component.label}</Text>
      <Box flex={1} display="flex" alignItems="center">
        <Text fontSize="xl" fontWeight="semibold" color={color}>{state ?? '—'}</Text>
      </Box>
    </Box>
  );
}

// ── Gauge computation ─────────────────────────────────────────────────────────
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
