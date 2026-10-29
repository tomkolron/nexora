'use client';
import { useState } from 'react';
import { IntegrationDevice } from '@/lib/api';
import Slider from './Slider';

// ── State parsers ─────────────────────────────────────────────────────────────

export type LightState = { on: boolean; bri: number; hue?: number; sat?: number };

export function parseLightState(raw: string | null | undefined): LightState | null {
  if (!raw) return null;
  try {
    const obj = JSON.parse(raw);
    if (typeof obj === 'object' && obj !== null && 'on' in obj) {
      return {
        on: Boolean(obj.on),
        bri: Number(obj.bri ?? 80),
        hue: obj.hue != null ? Number(obj.hue) : undefined,
        sat: obj.sat != null ? Number(obj.sat) : undefined,
      };
    }
  } catch {}
  return null;
}

function parseSensorState(raw: string | null | undefined): Record<string, unknown> | null {
  if (!raw) return null;
  try {
    const obj = JSON.parse(raw);
    if (typeof obj === 'object' && obj !== null && !Array.isArray(obj)) return obj;
  } catch {}
  return null;
}

// ── Device-type accent colours ────────────────────────────────────────────────

const TYPE_COLOR: Record<string, string> = {
  light:  '#e3b341',
  switch: '#b197fc',
  sensor: '#5ed0c5',
  cover:  '#7aa2f7',
};

function accentFor(type: string) {
  return TYPE_COLOR[type] ?? '#b197fc';
}

// ── Shared atoms ──────────────────────────────────────────────────────────────

function TogglePill({ on, color, onClick }: { on: boolean; color: string; onClick: () => void }) {
  return (
    <button
      onClick={onClick}
      style={{
        width: 44, height: 24, borderRadius: 999, flexShrink: 0, border: 'none',
        cursor: 'pointer', background: on ? color : '#34333b',
        position: 'relative', transition: 'background 0.18s',
      }}
    >
      <span style={{
        position: 'absolute', width: 18, height: 18, borderRadius: '50%',
        background: '#fff', top: 3, left: 3,
        transition: 'transform 0.18s',
        transform: on ? 'translateX(20px)' : 'none',
      }} />
    </button>
  );
}

// ── Light controls ────────────────────────────────────────────────────────────

function RangeSlider({
  value, min, max, gradient, label,
  onDraft, onCommit,
}: {
  value: number; min: number; max: number; gradient: string; label: string;
  onDraft: (v: number) => void; onCommit: (v: number) => void;
}) {
  return (
    <div>
      <div style={{ fontSize: 10, fontWeight: 600, letterSpacing: '0.08em', color: '#6a6775', marginBottom: 4 }}>
        {label}
      </div>
      <Slider
        value={value} min={min} max={max} trackBackground={gradient} ariaLabel={label}
        onDraft={onDraft} onCommit={onCommit}
      />
    </div>
  );
}

function LightControls({
  ls, color,
  onToggle, onBrightness, onColor,
}: {
  ls: LightState; color: string;
  onToggle: () => void;
  onBrightness: (v: number) => void;
  onColor: (hue: number, sat: number) => void;
}) {
  const [draftBri, setDraftBri] = useState<number | null>(null);
  const [draftHue, setDraftHue] = useState<number | null>(null);
  const [draftSat, setDraftSat] = useState<number | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);

  const bri = draftBri ?? ls.bri;
  const hue = draftHue ?? ls.hue ?? 0;
  const sat = draftSat ?? ls.sat ?? 100;
  const hasColor = ls.hue !== undefined;
  const swatchColor = hasColor ? `hsl(${hue}, ${sat}%, 50%)` : color;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      {/* Toggle + color swatch + brightness label */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <TogglePill on={ls.on} color={color} onClick={onToggle} />
        {hasColor && ls.on && (
          <button
            onClick={() => setPickerOpen(p => !p)}
            title="Pick color"
            style={{
              width: 26, height: 26, borderRadius: '50%', flexShrink: 0, cursor: 'pointer',
              background: swatchColor,
              border: `1px solid ${pickerOpen ? '#fff' : '#3b3a43'}`,
            }}
          />
        )}
        {ls.on && (
          <span style={{ fontSize: 11, color: '#85818e', marginLeft: 2 }}>{bri}%</span>
        )}
      </div>

      {/* Brightness slider */}
      {ls.on && (
        <RangeSlider
          value={bri} min={1} max={100}
          gradient={`linear-gradient(to right, ${color} ${bri}%, #2d2c33 ${bri}%)`}
          label="BRIGHTNESS"
          onDraft={setDraftBri}
          onCommit={v => { setDraftBri(null); onBrightness(v); }}
        />
      )}

      {/* Color picker */}
      {pickerOpen && ls.on && hasColor && (
        <div style={{
          padding: '10px 12px', background: '#25242b', borderRadius: 10,
          border: '1px solid #2d2c33', display: 'flex', flexDirection: 'column', gap: 10,
        }}>
          <RangeSlider
            value={hue} min={0} max={360}
            gradient="linear-gradient(to right,#ff0000,#ffff00,#00ff00,#00ffff,#0000ff,#ff00ff,#ff0000)"
            label="HUE"
            onDraft={setDraftHue}
            onCommit={v => { setDraftHue(null); onColor(v, draftSat ?? sat); }}
          />
          <RangeSlider
            value={sat} min={0} max={100}
            gradient={`linear-gradient(to right, hsl(${hue},0%,50%), hsl(${hue},100%,50%))`}
            label="SATURATION"
            onDraft={setDraftSat}
            onCommit={v => { setDraftSat(null); onColor(draftHue ?? hue, v); }}
          />
          {/* Preview swatch */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <div style={{ width: 32, height: 32, borderRadius: 8, background: swatchColor, flexShrink: 0 }} />
            <span style={{ fontSize: 11, color: '#85818e' }}>
              H {hue}° · S {sat}%
            </span>
          </div>
        </div>
      )}
    </div>
  );
}

// ── Cover controls ────────────────────────────────────────────────────────────

function CoverControls({ state, onCommand }: { state: string | null; onCommand: (cmd: string) => void }) {
  const s = (state ?? '').toLowerCase();
  const isOpen = s === 'open';
  const isClosed = s === 'closed';
  const coverBtn = (label: string, cmd: string, active: boolean, activeColor: string) => (
    <button
      key={cmd}
      onClick={() => onCommand(cmd)}
      style={{
        flex: 1, padding: '5px 0', fontSize: 12, fontWeight: 600, fontFamily: 'inherit', cursor: 'pointer',
        background: active ? `${activeColor}22` : '#25242b',
        border: `1px solid ${active ? activeColor : '#2d2c33'}`,
        borderRadius: 8,
        color: active ? activeColor : '#938f9e',
      }}
    >{label}</button>
  );
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 4 }}>
      <div style={{ fontSize: 11, color: '#85818e' }}>
        Status: <span style={{ color: isOpen ? '#7ccf9a' : isClosed ? '#f08a7a' : '#e3b341', fontWeight: 600 }}>
          {s || '—'}
        </span>
      </div>
      <div style={{ display: 'flex', gap: 5 }}>
        {coverBtn('Open', 'open', isOpen, '#7ccf9a')}
        {coverBtn('Stop', 'stop', s === 'partial', '#e3b341')}
        {coverBtn('Close', 'close', isClosed, '#f08a7a')}
      </div>
    </div>
  );
}

// ── Sensor display ────────────────────────────────────────────────────────────

function SensorDisplay({ state }: { state: string | null }) {
  const parsed = parseSensorState(state);
  if (parsed) {
    return (
      <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', marginTop: 2 }}>
        {Object.entries(parsed).map(([key, val]) => {
          const num = typeof val === 'number' ? val : parseFloat(String(val));
          const unit = !isNaN(num)
            ? key.toLowerCase().includes('temp') ? '°C'
            : key.toLowerCase().includes('humid') ? '%'
            : key.toLowerCase().includes('pressure') ? ' hPa'
            : key.toLowerCase().includes('ppm') ? ' ppm'
            : ''
            : '';
          return (
            <div key={key} style={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
              <span style={{ fontSize: 10, fontWeight: 600, letterSpacing: '0.08em', color: '#6a6775', textTransform: 'uppercase' }}>
                {key.replace(/_/g, ' ')}
              </span>
              <span style={{ fontSize: 15, fontWeight: 600, color: '#c4c1cc' }}>
                {!isNaN(num) ? `${num}${unit}` : String(val)}
              </span>
            </div>
          );
        })}
      </div>
    );
  }
  return (
    <span style={{ fontSize: 13, fontWeight: 600, color: '#938f9e' }}>{state ?? '—'}</span>
  );
}

// ── Optimistic state helper ───────────────────────────────────────────────────

/** Compute the optimistic next state string given a command + params. */
export function applyIntegrationCommand(
  currentState: string | null,
  command: string,
  params?: Record<string, unknown>,
): string | null {
  const ls = parseLightState(currentState);
  const cmd = command.toUpperCase();
  if (ls) {
    if (cmd === 'ON') return JSON.stringify({ ...ls, on: true });
    if (cmd === 'OFF') return JSON.stringify({ ...ls, on: false });
    if (cmd === 'BRIGHTNESS') return JSON.stringify({ ...ls, bri: params?.value as number, on: true });
    if (cmd === 'COLOR') return JSON.stringify({ ...ls, hue: params?.hue as number, sat: params?.sat as number });
  } else {
    if (cmd === 'ON' || cmd === 'OFF') return cmd;
    if (cmd === 'OPEN') return 'open';
    if (cmd === 'CLOSE') return 'closed';
    if (cmd === 'STOP') return 'partial';
  }
  return currentState;
}

// ── Main tile ─────────────────────────────────────────────────────────────────

/**
 * Renders a single integration device tile with appropriate controls.
 *
 * @param effectiveState  The state to display (parent manages optimistic updates).
 * @param onCommand       Called when the user interacts; parent updates optimistic state before/after.
 * @param footer          Optional extra content below the controls (e.g., room selector).
 */
export function IntegrationDeviceTile({
  dev,
  effectiveState,
  onCommand,
  footer,
  corner,
}: {
  dev: IntegrationDevice;
  effectiveState: string | null;
  onCommand: (command: string, params?: Record<string, unknown>) => void;
  footer?: React.ReactNode;
  /** In place of the type badge, e.g. the timer clock. */
  corner?: React.ReactNode;
}) {
  const color = accentFor(dev.device_type);
  const ls = dev.device_type === 'light' ? parseLightState(effectiveState) : null;
  const isOn = ls ? ls.on : effectiveState === 'ON';
  const isSimpleToggle = !ls && (effectiveState === 'ON' || effectiveState === 'OFF');

  return (
    <div style={{
      background: '#1c1b21',
      border: `1px solid ${isOn && dev.device_type !== 'sensor' ? '#2e2a4a' : '#2d2c33'}`,
      borderRadius: 16, padding: '14px 14px 16px 16px', transition: 'border-color 0.25s', position: 'relative', minWidth: 0,
    }}>
      {/* Header */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
        <span style={{
          width: 7, height: 7, borderRadius: '50%', flexShrink: 0,
          background: isOn && dev.device_type !== 'sensor' ? color : '#3b3a43',
          transition: 'background 0.18s',
        }} />
        <span style={{
          fontSize: 15, fontWeight: 600, color: '#e6e4ec',
          flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
        }}>{dev.name}</span>
        {corner ?? (
          <span style={{
            fontSize: 10, fontWeight: 600, letterSpacing: '0.06em', padding: '2px 7px', borderRadius: 5,
            background: `${color}22`, color,
          }}>{dev.device_type.toUpperCase()}</span>
        )}
      </div>

      {/* Controls */}
      {ls ? (
        <LightControls
          ls={ls}
          color={color}
          onToggle={() => onCommand(ls.on ? 'OFF' : 'ON')}
          onBrightness={v => onCommand('BRIGHTNESS', { value: v })}
          onColor={(h, s) => onCommand('COLOR', { hue: h, sat: s })}
        />
      ) : isSimpleToggle ? (
        <TogglePill
          on={effectiveState === 'ON'}
          color={color}
          onClick={() => onCommand(effectiveState === 'ON' ? 'OFF' : 'ON')}
        />
      ) : dev.device_type === 'cover' ? (
        <CoverControls state={effectiveState} onCommand={cmd => onCommand(cmd)} />
      ) : dev.device_type === 'sensor' ? (
        <SensorDisplay state={effectiveState} />
      ) : (
        <span style={{ fontSize: 12, color: '#85818e' }}>{effectiveState ?? '—'}</span>
      )}

      {footer && <div style={{ marginTop: 10 }}>{footer}</div>}
    </div>
  );
}
