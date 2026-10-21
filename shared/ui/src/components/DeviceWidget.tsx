'use client';
import { useState, useRef, useEffect } from 'react';
import { Box, HStack, Text } from '@chakra-ui/react';
import { TemplateComponent } from '@/lib/api';
import SensorChart from '@/components/SensorChart';
import Slider from './Slider';
import { useSwipeToClose } from '../lib/swipeToClose';
import {
  AC_FANS, AC_MODES, AC_SWINGS, AC_TEMP_MAX, AC_TEMP_MIN, AcState,
  acCommandPayload, readAcState, acCloudIssue,
} from '@/lib/ac';

export function parseComponentColor(config: string): string {
  try { return JSON.parse(config)?.color || '#a78bfa'; } catch { return '#a78bfa'; }
}

function parseConfig(raw: string): Record<string, unknown> {
  try { return JSON.parse(raw) ?? {}; } catch { return {}; }
}

const HEX_RE = /^#[0-9a-f]{6}$/i;

/** Live rgb color: the device's last-reported hex state, falling back to the
 *  component's static accent color until a state message arrives. */
function resolveRgbColor(state: string | undefined, fallback: string): string {
  return state && HEX_RE.test(state) ? state : fallback;
}

/** Dimmer brightness 0-100 parsed from the device's state string. */
function resolveDimmerPct(state: string | undefined): number {
  const n = state !== undefined ? parseInt(state, 10) : NaN;
  return isNaN(n) ? 0 : Math.min(100, Math.max(0, n));
}


type Props = {
  component: TemplateComponent;
  state: string | undefined;
  /** For ac/tv: resolves sub-topic states like `${topic_suffix}/power` */
  getState?: (topicSuffix: string) => string | undefined;
  connected: boolean;
  onCommand: (cmdSuffix: string, value: string) => void;
  layout?: 'wide' | 'narrow';
  deviceId?: string;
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

// ─── Brightness slider (dimmer) ───────────────────────────────────────────────
function BrightnessSlider({ pct, color, disabled, onChange, width, label }: {
  pct: number; color: string; disabled: boolean; onChange: (v: number) => void; width?: number | string; label: string;
}) {
  return (
    <Slider
      value={pct} color={color} disabled={disabled} width={width}
      ariaLabel={`${label} brightness`} onChange={onChange}
    />
  );
}

// ─── Color swatch (rgb) — native color input, custom-painted button ─────────
function ColorSwatch({ hex, disabled, onChange, size = 40 }: {
  hex: string; disabled: boolean; onChange: (v: string) => void; size?: number;
}) {
  return (
    <label
      onClick={e => e.stopPropagation()}
      style={{
        position: 'relative', width: size, height: size, borderRadius: size >= 36 ? 10 : 999,
        background: hex, border: '2px solid #2c313c', flexShrink: 0,
        display: 'block', cursor: disabled ? 'default' : 'pointer', overflow: 'hidden',
      }}
    >
      <input
        type="color" value={hex} disabled={disabled}
        onChange={e => onChange(e.target.value)}
        style={{ position: 'absolute', inset: -4, width: 'calc(100% + 8px)', height: 'calc(100% + 8px)', opacity: 0, cursor: disabled ? 'default' : 'pointer', border: 'none', padding: 0 }}
      />
    </label>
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
export default function DeviceWidget({ component, state, getState, connected, onCommand, layout, deviceId }: Props) {
  const cfg = parseConfig(component.config);
  const color = (cfg.color as string) || '#a78bfa';

  const [expanded, setExpanded] = useState(false);
  const swipeRef = useSwipeToClose<HTMLDivElement>(() => setExpanded(false), layout !== 'wide');
  const [launching, setLaunching] = useState<string | null>(null);
  const launchTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (launchTimer.current) clearTimeout(launchTimer.current); }, []);
  const base = component.topic_suffix;

  // AC sub-state
  const ac = readAcState(f => getState?.(`${base}/${f}`));
  const acOn = ac.power === 'ON';
  const acTemp = ac.temp;
  const acMode = ac.mode;
  const acFan  = ac.fan;
  const acSwing = ac.swing;
  // Cloud ACs (AUX) report their cloud link; null when fine or not a cloud AC.
  // Gated on the protocol: the topic is retained, so an AC switched to IR (or a
  // new AC reusing the key) would otherwise show a stale cloud error forever.
  const acIssue = cfg.acProtocol === 'aux_cloud'
    ? acCloudIssue(getState?.(`${base}/cloud`))
    : null;

  // TV sub-state
  const tvOn  = (getState?.(`${base}/power`) ?? 'OFF') === 'ON';
  const tvVol = parseInt(getState?.(`${base}/volume`) ?? '14', 10) || 14;
  const tvApp = getState?.(`${base}/app`) ?? '';

  // Every AC control sends the WHOLE desired state in one ac_cmd message, so the
  // unit emits a single IR frame (one beep) per action. Turning on naturally
  // pushes the displayed temp/mode/fan/swing too, keeping display ⇄ unit in sync.
  const sendAc = (patch: Partial<AcState>) =>
    onCommand(`${base}/ac_cmd`, acCommandPayload({ ...ac, ...patch }));

  const toggleAcPower = (e?: React.MouseEvent) => {
    e?.stopPropagation();
    sendAc({ power: acOn ? 'OFF' : 'ON' });
  };
  const toggleTvPower = (e?: React.MouseEvent) => {
    e?.stopPropagation();
    onCommand(`${base}/power_cmd`, tvOn ? 'OFF' : 'ON');
  };
  const acStep = (d: number) => sendAc({ temp: Math.max(AC_TEMP_MIN, Math.min(AC_TEMP_MAX, acTemp + d)) });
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
      {acIssue && (
        <div style={{
          padding: '10px 14px', borderRadius: 12, marginBottom: 14,
          background: 'rgba(251,191,36,0.10)', border: '2px solid rgba(251,191,36,0.45)',
          fontSize: 13, fontWeight: 600, color: '#fbbf24',
        }}>
          {acIssue}
        </div>
      )}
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
          <SegGroup options={AC_MODES} current={acMode} onSelect={v => sendAc({ mode: v })} />
        </div>
        {/* Fan speed */}
        <div style={{ marginTop: 22 }}>
          <SLabel text="FAN SPEED" />
          <SegGroup options={AC_FANS} current={acFan} onSelect={v => sendAc({ fan: v })} />
        </div>
        {/* Swing */}
        <div style={{ marginTop: 22, paddingTop: 18, borderTop: '2px solid #21242c' }}>
          <SLabel text="SWING" />
          <SegGroup options={AC_SWINGS} current={acSwing} onSelect={v => sendAc({ swing: v })} />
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
        ref={swipeRef}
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
            borderRadius: '22px 22px 0 0', borderBottom: 'none',
            padding: '8px 16px calc(20px + env(safe-area-inset-bottom, 0px))',
            maxHeight: '94dvh', overflowY: 'auto',
          }),
        }}
      >
        {layout !== 'wide' && (
          <div style={{ width: 40, height: 5, borderRadius: 999, background: '#373d49', margin: '6px auto 14px' }} />
        )}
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
              <span style={{ fontSize: 12, fontWeight: 600, color: acIssue ? '#fbbf24' : '#8a919d', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {acIssue ?? (acOn ? `${acTemp}°C · ${acMode}` : 'Off')}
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

    if (component.component_type === 'dimmer') {
      const pct = resolveDimmerPct(state);
      return (
        <div style={{
          display: 'flex', alignItems: 'center', gap: 14,
          padding: '15px 18px', borderRadius: 12,
          background: '#15171d', border: '2px solid #2c313c',
          opacity: connected ? 1 : 0.45, transition: 'opacity 0.18s ease',
        }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 5, flex: 1, minWidth: 0 }}>
            <span style={{ fontSize: 15, fontWeight: 700, color: '#e8eaf0', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
              {component.label}
            </span>
            <span style={{ fontSize: 12, fontWeight: 800, letterSpacing: '0.1em', color: pct > 0 ? color : '#6f7787', transition: 'color 0.18s ease' }}>
              {pct}%
            </span>
          </div>
          <BrightnessSlider
            pct={pct} color={color} disabled={!connected} label={component.label} width={130}
            onChange={v => onCommand(component.cmd_suffix ?? 'cmd', String(v))}
          />
        </div>
      );
    }

    if (component.component_type === 'rgb') {
      const hex = resolveRgbColor(state, color);
      return (
        <div style={{
          display: 'flex', alignItems: 'center', gap: 14,
          padding: '15px 18px', borderRadius: 12,
          background: '#15171d', border: '2px solid #2c313c',
          opacity: connected ? 1 : 0.45, transition: 'opacity 0.18s ease',
        }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 5, flex: 1, minWidth: 0 }}>
            <span style={{ fontSize: 15, fontWeight: 700, color: '#e8eaf0', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
              {component.label}
            </span>
            <span style={{ fontSize: 12, fontWeight: 700, color: '#8a919d', textTransform: 'uppercase' }}>{hex}</span>
          </div>
          <ColorSwatch
            hex={hex} disabled={!connected}
            onChange={v => onCommand(component.cmd_suffix ?? 'cmd', v)}
          />
        </div>
      );
    }

    if (component.component_type === 'gauge') {
      const { label, fraction, lo, hi } = resolveGauge(cfg, state);
      return (
        <SensorChart
          deviceId={deviceId}
          topic={component.topic_suffix}
          color={color}
          componentLabel={component.label}
          currentValueLabel={label}
          fraction={fraction}
          lo={lo}
          hi={hi}
          connected={connected}
          layout="wide"
        />
      );
    }

    // Sensor (default wide)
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

    if (component.component_type === 'dimmer') {
      const pct = resolveDimmerPct(state);
      return (
        <div style={{
          display: 'flex', flexDirection: 'column', alignItems: 'flex-start',
          justifyContent: 'space-between', gap: 10,
          padding: 14, borderRadius: 14, minHeight: 118, width: '100%',
          background: pct > 0 ? hexToRgba(color, 0.10) : '#15171d',
          border: `2px solid ${pct > 0 ? color : '#2c313c'}`,
          opacity: connected ? 1 : 0.45,
          transition: 'background 0.18s ease, border-color 0.18s ease, opacity 0.18s ease',
        }}>
          <div style={{ width: 38, height: 38, borderRadius: 11, flexShrink: 0, background: pct > 0 ? color : '#272b34', transition: 'background 0.18s ease' }} />
          <span style={{ fontSize: 15, fontWeight: 700, whiteSpace: 'nowrap', color: pct > 0 ? '#f4f1fd' : '#c6cad4', transition: 'color 0.18s ease' }}>
            {component.label}
          </span>
          <BrightnessSlider
            pct={pct} color={color} disabled={!connected} label={component.label}
            onChange={v => onCommand(component.cmd_suffix ?? 'cmd', String(v))}
          />
        </div>
      );
    }

    if (component.component_type === 'rgb') {
      const hex = resolveRgbColor(state, color);
      return (
        <div style={{
          display: 'flex', flexDirection: 'column', alignItems: 'flex-start',
          justifyContent: 'space-between', gap: 10,
          padding: 14, borderRadius: 14, minHeight: 118, width: '100%',
          background: '#15171d', border: '2px solid #2c313c',
          opacity: connected ? 1 : 0.45,
        }}>
          <ColorSwatch hex={hex} disabled={!connected} onChange={v => onCommand(component.cmd_suffix ?? 'cmd', v)} size={38} />
          <span style={{ fontSize: 15, fontWeight: 700, whiteSpace: 'nowrap', color: '#f4f1fd' }}>
            {component.label}
          </span>
        </div>
      );
    }

    if (component.component_type === 'gauge') {
      const { label, fraction, lo, hi } = resolveGauge(cfg, state);
      return (
        <SensorChart
          deviceId={deviceId}
          topic={component.topic_suffix}
          color={color}
          componentLabel={component.label}
          currentValueLabel={label}
          fraction={fraction}
          lo={lo}
          hi={hi}
          connected={connected}
          layout="narrow"
        />
      );
    }

    // Sensor (default narrow)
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

  if (component.component_type === 'dimmer') {
    const pct = resolveDimmerPct(state);
    return (
      <Box h="full" px={3} pt={2} pb={3} display="flex" flexDirection="column">
        <Text fontSize="xs" color="gray.400" fontWeight="medium" noOfLines={1} mb={1}>
          {component.label}
        </Text>
        <Box flex={1} display="flex" flexDirection="column" justifyContent="center" alignItems="center" gap={3}>
          <Text fontSize="sm" fontWeight="semibold" color={pct > 0 ? color : 'gray.500'}>{pct}%</Text>
          <BrightnessSlider
            pct={pct} color={color} disabled={!connected} label={component.label} width="90%"
            onChange={v => onCommand(component.cmd_suffix ?? 'cmd', String(v))}
          />
        </Box>
      </Box>
    );
  }

  if (component.component_type === 'rgb') {
    const hex = resolveRgbColor(state, color);
    return (
      <Box h="full" px={3} pt={2} pb={3} display="flex" flexDirection="column">
        <Text fontSize="xs" color="gray.400" fontWeight="medium" noOfLines={1} mb={1}>
          {component.label}
        </Text>
        <Box flex={1} display="flex" flexDirection="column" justifyContent="center" alignItems="center" gap={3}>
          <ColorSwatch hex={hex} disabled={!connected} onChange={v => onCommand(component.cmd_suffix ?? 'cmd', v)} />
        </Box>
      </Box>
    );
  }

  if (component.component_type === 'gauge') {
    const { label, fraction, lo, hi } = resolveGauge(cfg, state);
    return (
      <Box h="full" px={3} pt={2} pb={2} display="flex" flexDirection="column" justifyContent="space-between">
        <Text fontSize="xs" color="gray.400" fontWeight="medium" noOfLines={1}>{component.label}</Text>
        <Text fontSize="2xl" fontWeight="extrabold" color="white" textAlign="right" letterSpacing="-0.02em">{label}</Text>
        <Box>
          <Box w="100%" h="6px" bg="#2c313c" borderRadius="full" overflow="hidden" mb={1}>
            <Box h="100%" w={`${Math.min(100, Math.round(fraction * 100))}%`} bg={color} borderRadius="full" transition="width 0.3s ease" />
          </Box>
          <HStack justify="space-between">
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
    const [tlo, thi] = scale === 'F' ? [32, 212] : [0, 80];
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
