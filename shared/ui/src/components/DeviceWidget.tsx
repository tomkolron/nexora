'use client';
import { useState, useRef, useEffect, type ReactNode } from 'react';
import { Activity, AirVent, Fan, Flame, Lightbulb, Plug, Tv, type LucideIcon } from 'lucide-react';
import { Box, HStack, Text } from '@chakra-ui/react';
import { TemplateComponent } from '@/lib/api';
import SensorChart from '@/components/SensorChart';
import Slider from './Slider';
import { useSwipeToClose } from '../lib/swipeToClose';
import type { Target } from '../lib/automations';
import { TimerButton, timerNote, useTileTimer } from './DeviceTimers';
import { FONT, LIT_BG, LIT_BORDER, T } from '../tokens';
import {
  AC_FANS, AC_MODES, AC_SWINGS, AC_TEMP_MAX, AC_TEMP_MIN, AcState,
  acCommandPayload, readAcState, acCloudIssue,
} from '@/lib/ac';

export function parseComponentColor(config: string): string {
  try { return JSON.parse(config)?.color || '#b197fc'; } catch { return '#b197fc'; }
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
  /** What the server can switch on a timer; gives the tile its clock button. */
  timerTarget?: Target;
};


// ─── Pill toggle ──────────────────────────────────────────────────────────────
function PillToggle({ isOn, color }: { isOn: boolean; color: string }) {
  return (
    <div style={{
      width: 52, height: 28, borderRadius: 999, flexShrink: 0,
      background: isOn ? color : '#34333b',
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
function ColorSwatch({ hex, disabled, onChange, size = 40, round = false }: {
  hex: string; disabled: boolean; onChange: (v: string) => void; size?: number; round?: boolean;
}) {
  return (
    <label
      onClick={e => e.stopPropagation()}
      style={{
        position: 'relative', width: size, height: size, borderRadius: round || size < 36 ? 999 : 10,
        background: hex, border: '1px solid #2d2c33', flexShrink: 0,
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
    <g stroke="#16141c" strokeWidth="1.8" strokeLinecap="round">
      <line x1="8" y1="2" x2="8" y2="14" />
      <line x1="2.8" y1="5" x2="13.2" y2="11" />
      <line x1="2.8" y1="11" x2="13.2" y2="5" />
    </g>
  </svg>
);

const TvIcon = ({ size = 20 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 16 16">
    <rect x="2" y="3" width="12" height="8" rx="1.5" fill="none" stroke="#16141c" strokeWidth="1.8" />
    <line x1="6" y1="13.5" x2="10" y2="13.5" stroke="#16141c" strokeWidth="1.8" strokeLinecap="round" />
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
            padding: '9px 15px', borderRadius: 10, fontSize: 13, fontWeight: 600,
            cursor: 'pointer', fontFamily: 'inherit',
            border: active ? '1px solid #b197fc' : '1px solid #2d2c33',
            background: active ? 'rgba(177,151,252,0.13)' : '#25242b',
            color: active ? '#f4f2f8' : '#c4c1cc',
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
      border: '1px solid #2d2c33', background: '#25242b',
      color: '#e6e4ec', fontSize: small ? 21 : 24, fontWeight: 600,
      cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center',
      flexShrink: 0, fontFamily: 'inherit',
    }}>{label}</button>
  );
}

// ─── Section label ────────────────────────────────────────────────────────────
function SLabel({ text, right }: { text: string; right?: React.ReactNode }) {
  return (
    <div style={{
      fontSize: 12, fontWeight: 600, letterSpacing: '0.04em', color: '#938f9e',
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
      background: '#b197fc', display: 'flex', alignItems: 'center',
      justifyContent: 'center', flexShrink: 0,
    }}>{icon}</span>
  );
}

// ─── Home tile ───────────────────────────────────────────────────────────────
function toggleIcon(label: string): LucideIcon {
  if (/fan/i.test(label)) return Fan;
  if (/plug|socket|outlet/i.test(label)) return Plug;
  if (/heat|boiler/i.test(label)) return Flame;
  return Lightbulb;
}

/** The round icon chip in a tile's top-left: accent when lit. */
export function TileIcon({ icon: Icon, lit, size = 40 }: { icon: LucideIcon; lit: boolean; size?: number }) {
  return (
    <span style={{
      width: size, height: size, borderRadius: '50%', flexShrink: 0,
      display: 'flex', alignItems: 'center', justifyContent: 'center',
      background: lit ? T.accent : T.chip, color: lit ? T.inkOnAccent : T.muted,
      transition: 'background 0.2s ease, color 0.2s ease',
    }}>
      <Icon size={Math.round(size / 2)} strokeWidth={1.9} aria-hidden />
    </span>
  );
}

/**
 * A home tile: icon chip and an optional corner control on top, the name and a
 * mono status line at the bottom. With `onClick` the whole tile is the button.
 */
export function Tile({ lit, disabled, label, icon, top, status, statusTone, value, extra, onClick, actionLabel, pressed }: {
  lit: boolean;
  disabled?: boolean;
  label: string;
  icon: ReactNode;
  top?: ReactNode;
  status: string;
  statusTone?: 'warn';
  /** A reading shown at the name's right. */
  value?: string;
  /** Below the status (a dimmer's slider). */
  extra?: ReactNode;
  onClick?: () => void;
  actionLabel?: string;
  pressed?: boolean;
}) {
  const clickable = Boolean(onClick) && !disabled;
  return (
    <div
      role={onClick ? 'button' : undefined}
      tabIndex={onClick ? (disabled ? -1 : 0) : undefined}
      aria-label={actionLabel}
      aria-pressed={pressed}
      aria-disabled={onClick && disabled ? true : undefined}
      onClick={clickable ? onClick : undefined}
      onKeyDown={clickable ? e => {
        if (e.target !== e.currentTarget) return;
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onClick!(); }
      } : undefined}
      style={{
        position: 'relative', flex: 1, minHeight: 148, minWidth: 0, boxSizing: 'border-box',
        padding: '14px 14px 16px 16px', borderRadius: 16,
        display: 'flex', flexDirection: 'column', justifyContent: 'space-between', gap: 16,
        background: lit ? LIT_BG : T.surface, border: `1px solid ${lit ? LIT_BORDER : T.border}`,
        transition: 'background 0.25s ease, border-color 0.25s ease, opacity 0.18s ease',
        cursor: clickable ? 'pointer' : 'default', opacity: disabled ? 0.55 : 1, textAlign: 'left',
        userSelect: 'none', WebkitTapHighlightColor: 'transparent',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 8 }}>
        {icon}
        {top}
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 3, minWidth: 0 }}>
        <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, minWidth: 0 }}>
          <span style={{
            flex: 1, minWidth: 0, fontSize: 15, fontWeight: 600, color: lit ? T.textOnTint : T.text2,
            whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', transition: 'color 0.2s ease',
          }}>{label}</span>
          {value !== undefined && (
            <span style={{ fontFamily: FONT.display, fontSize: 22, fontWeight: 500, letterSpacing: '-0.02em', color: T.text, fontVariantNumeric: 'tabular-nums' }}>{value}</span>
          )}
        </div>
        <span style={{
          fontFamily: FONT.mono, fontSize: 11.5, lineHeight: 1.45,
          color: statusTone === 'warn' ? T.warn : status === 'Offline' ? T.reconnecting : lit ? 'rgba(236,233,242,.72)' : T.muted2,
        }}>{status}</span>
        {extra}
      </div>
    </div>
  );
}

// ─── Main component ───────────────────────────────────────────────────────────
export default function DeviceWidget({ component, state, getState, connected, onCommand, layout, deviceId, timerTarget }: Props) {
  const cfg = parseConfig(component.config);
  const timer = useTileTimer(layout ? timerTarget : undefined);
  // "On · just now" for a minute after a tap on this tile.
  const [justNow, setJustNow] = useState(false);
  const justNowTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (justNowTimer.current) clearTimeout(justNowTimer.current); }, []);
  const markToggled = () => {
    setJustNow(true);
    if (justNowTimer.current) clearTimeout(justNowTimer.current);
    justNowTimer.current = setTimeout(() => setJustNow(false), 60_000);
  };
  const color = (cfg.color as string) || '#b197fc';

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
          background: 'rgba(251,191,36,0.10)', border: '1px solid rgba(251,191,36,0.45)',
          fontSize: 13, fontWeight: 600, color: '#fbbf24',
        }}>
          {acIssue}
        </div>
      )}
      {/* Power row */}
      <div style={{
        display: 'flex', alignItems: 'center', justifyContent: 'space-between',
        padding: '13px 16px', borderRadius: 12, background: '#25242b',
        border: '1px solid #2d2c33', marginBottom: 20,
      }}>
        <span style={{ fontSize: 15, fontWeight: 600, color: '#e6e4ec' }}>Power</span>
        <button onClick={toggleAcPower} style={{ border: 'none', background: 'none', padding: 0, cursor: 'pointer' }}>
          <PillToggle isOn={acOn} color="#b197fc" />
        </button>
      </div>
      {/* Controls (dim when off) */}
      <div style={{ opacity: acOn ? 1 : 0.38, pointerEvents: acOn ? 'auto' : 'none', transition: 'opacity 0.18s ease' }}>
        {/* Temperature */}
        <div>
          <SLabel text="TEMPERATURE" />
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 14 }}>
            <StepBtn label="−" onClick={() => acStep(-1)} />
            <span style={{ fontSize: 42, fontWeight: 600, color: '#fff', letterSpacing: '-0.02em', lineHeight: 1 }}>{acTemp}°C</span>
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
        <div style={{ marginTop: 22, paddingTop: 18, borderTop: '1px solid #27262d' }}>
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
        padding: '13px 16px', borderRadius: 12, background: '#25242b',
        border: '1px solid #2d2c33', marginBottom: 20,
      }}>
        <span style={{ fontSize: 15, fontWeight: 600, color: '#e6e4ec' }}>Power</span>
        <button onClick={toggleTvPower} style={{ border: 'none', background: 'none', padding: 0, cursor: 'pointer' }}>
          <PillToggle isOn={tvOn} color="#b197fc" />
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
                  border: isLaunching ? '1px solid #b197fc' : '1px solid #2d2c33',
                  background: isLaunching ? 'rgba(177,151,252,0.12)' : '#25242b',
                  transition: 'background 0.15s ease, border-color 0.15s ease',
                }}>
                  <span style={{ width: 34, height: 34, borderRadius: 10, background: a.color, display: 'block' }} />
                  <span style={{ fontSize: 13, fontWeight: 600, color: '#e6e4ec' }}>{a.name}</span>
                  <span style={{ fontSize: 11, fontWeight: 600, letterSpacing: '0.03em', color: isLaunching ? '#b197fc' : '#6a6775' }}>
                    {isLaunching ? 'Opening…' : 'Open'}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
        {/* Volume */}
        <div style={{ marginTop: 22, paddingTop: 18, borderTop: '1px solid #27262d' }}>
          <SLabel text="VOLUME" right={<span style={{ fontSize: 13, fontWeight: 600, color: '#e6e4ec' }}>{tvVol}</span>} />
          <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            <StepBtn label="−" onClick={() => tvStep(-2)} small />
            <span style={{ flex: 1, height: 8, borderRadius: 999, background: '#292830', display: 'block', overflow: 'hidden' }}>
              <span style={{ display: 'block', height: '100%', width: `${volPct}%`, background: '#b197fc', borderRadius: 999, transition: 'width 0.15s ease' }} />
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
        <span style={{ fontSize: 17, fontWeight: 600, color: '#fff' }}>{label}</span>
        <span style={{ fontSize: 12, fontWeight: 600, color: '#6a6775' }}>{subtitle}</span>
      </div>
      <button onClick={() => setExpanded(false)} style={{
        width: 38, height: 38, borderRadius: 11, border: '1px solid #2d2c33',
        background: '#25242b', color: '#938f9e', fontSize: 15, cursor: 'pointer',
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
          background: '#1c1b21', border: '1px solid #2d2c33', padding: 20,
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
          <div style={{ width: 40, height: 5, borderRadius: 999, background: '#34333b', margin: '6px auto 14px' }} />
        )}
        {header}
        {body}
      </div>
    </>
  );

  // ── Home tiles (wide and narrow share one tile; only the grid differs) ──────
  if (layout === 'wide' || layout === 'narrow') {
    const wide = layout === 'wide';
    const tileId = deviceId ? `${deviceId}:${component.id}` : component.id;
    const note = timerNote(timer);
    const status = (on: boolean, detail?: string, offWord = 'Off') => {
      if (!connected) return 'Offline';
      const head = on ? (detail ? `On · ${detail}` : 'On') : offWord;
      if (justNow) return `${on ? 'On' : offWord} · just now`;
      return note ? `${head} · ${note}` : head;
    };
    const timerSlot = (on: boolean, lit: boolean) => timerTarget && connected ? (
      <TimerButton id={tileId} target={timerTarget} name={component.label} isOn={on} lit={lit} wide={wide} timer={timer} />
    ) : null;
    const flip = (send: () => void) => () => {
      if (!connected) return;
      send();
      markToggled();
      // Tapping a tile takes over from its timer.
      if (timer.quick) timer.cancel();
    };

    if (component.component_type === 'ac') {
      return (
        <>
          <Tile
            lit={acOn} disabled={!connected} label={component.label}
            icon={<TileIcon icon={AirVent} lit={acOn} />}
            status={acIssue ?? status(acOn, `${acTemp}°C · ${acMode}`)} statusTone={acIssue ? 'warn' : undefined}
            onClick={() => connected && setExpanded(true)} actionLabel={`${component.label}: open controls`}
          />
          {expanded && overlay(panelHeader(<AcIcon size={22} />, component.label, 'Air conditioner'), acPanelContent)}
        </>
      );
    }

    if (component.component_type === 'tv') {
      return (
        <>
          <Tile
            lit={tvOn} disabled={!connected} label={component.label}
            icon={<TileIcon icon={Tv} lit={tvOn} />}
            top={timerSlot(tvOn, tvOn)}
            status={status(tvOn, tvApp || 'Home', 'Standby')}
            onClick={() => connected && setExpanded(true)} actionLabel={`${component.label}: open controls`}
          />
          {expanded && overlay(panelHeader(<TvIcon size={22} />, component.label, 'Television'), tvPanelContent)}
        </>
      );
    }

    if (component.component_type === 'toggle') {
      const isOn = state === 'ON';
      return (
        <Tile
          lit={isOn} disabled={!connected} label={component.label} pressed={isOn}
          icon={<TileIcon icon={toggleIcon(component.label)} lit={isOn} />}
          top={timerSlot(isOn, isOn)}
          status={status(isOn)}
          onClick={flip(() => onCommand(component.cmd_suffix ?? 'cmd', isOn ? 'OFF' : 'ON'))}
          actionLabel={`${component.label}: turn ${isOn ? 'off' : 'on'}`}
        />
      );
    }

    if (component.component_type === 'dimmer') {
      const pct = resolveDimmerPct(state);
      const lit = pct > 0;
      return (
        <Tile
          lit={lit} disabled={!connected} label={component.label} pressed={lit}
          icon={<TileIcon icon={Lightbulb} lit={lit} />}
          top={timerSlot(lit, lit)}
          status={status(lit, `${pct}%`)}
          onClick={flip(() => onCommand(component.cmd_suffix ?? 'cmd', lit ? '0' : '100'))}
          actionLabel={`${component.label}: turn ${lit ? 'off' : 'on'}`}
          extra={
            <div onClick={e => e.stopPropagation()} onPointerDown={e => e.stopPropagation()} onKeyDown={e => e.stopPropagation()} style={{ marginTop: 10 }}>
              <BrightnessSlider
                pct={pct} color={lit ? T.accent : T.range} disabled={!connected} label={component.label}
                onChange={v => onCommand(component.cmd_suffix ?? 'cmd', String(v))}
              />
            </div>
          }
        />
      );
    }

    if (component.component_type === 'rgb') {
      const hex = resolveRgbColor(state, color);
      return (
        <Tile
          lit={false} disabled={!connected} label={component.label}
          icon={<ColorSwatch hex={hex} disabled={!connected} onChange={v => onCommand(component.cmd_suffix ?? 'cmd', v)} size={40} round />}
          status={connected ? hex.toUpperCase() : 'Offline'}
        />
      );
    }

    if (component.component_type === 'gauge') {
      const g = resolveGauge(cfg, state);
      return (
        <SensorChart
          id={tileId}
          deviceId={deviceId}
          topic={component.topic_suffix}
          componentLabel={component.label}
          value={g.value}
          unit={g.unit}
          min={g.min}
          max={g.max}
          kind={g.kind}
          connected={connected}
          layout={layout}
        />
      );
    }

    // Any other sensor: its last reported value.
    return (
      <Tile
        lit={false} disabled={!connected} label={component.label}
        icon={<TileIcon icon={Activity} lit={false} />}
        status={connected ? 'Live' : 'Offline'}
        value={state ?? '—'}
      />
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
        <Text fontSize="2xl" fontWeight="semibold" color="white" textAlign="right" letterSpacing="-0.02em">{label}</Text>
        <Box>
          <Box w="100%" h="6px" bg="#2d2c33" borderRadius="full" overflow="hidden" mb={1}>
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
export type GaugeKind = 'temperature' | 'humidity' | 'range';

function resolveGauge(cfg: Record<string, unknown>, state: string | undefined) {
  const preset = (cfg.preset as string) ?? 'percentage';
  const num = state !== undefined ? parseFloat(state) : NaN;
  const value = Number.isFinite(num) ? num : null;
  let unit = '%', min = 0, max = 100;
  let kind: GaugeKind = 'humidity';
  if (preset === 'temperature') {
    const f = (cfg.scale as string) === 'F';
    unit = f ? '°F' : '°C';
    [min, max] = f ? [32, 113] : [0, 45];
    kind = 'temperature';
  } else if (preset === 'range') {
    min = (cfg.min as number) ?? 0;
    max = (cfg.max as number) ?? 100;
    unit = (cfg.unit as string) ?? '';
    kind = 'range';
  }
  const fraction = value === null || max <= min ? 0 : Math.min(1, Math.max(0, (value - min) / (max - min)));
  const label = value === null ? '—' : `${value.toFixed(1)}${unit && unit !== '%' && !unit.startsWith('°') ? ` ${unit}` : unit}`;
  return { label, fraction, lo: `${min}${unit.startsWith('°') ? unit : ''}`, hi: `${max}${unit.startsWith('°') ? unit : ''}`, value, unit, min, max, kind };
}
