'use client';

import { useEffect, useRef, useState } from 'react';

// Minimal slider matching the pill toggle: a thin rounded track, filled in the
// widget's colour, with a small white knob. Replaces the native range input,
// which rendered as the browser's default control.
//
// The knob follows the pointer locally while dragging instead of waiting for
// the device to echo each value back, and commands are throttled so a drag
// doesn't publish one MQTT message per percent.

const SEND_INTERVAL_MS = 120;
/** How long to show the user's value after release if the device hasn't confirmed it. */
const CONFIRM_TIMEOUT_MS = 1500;

export type SliderProps = {
  value: number;
  min?: number;
  max?: number;
  /** Fill colour (ignored when `trackBackground` is set). */
  color?: string;
  /** Paints the whole track instead (e.g. a colour-temperature gradient); no fill. */
  trackBackground?: string;
  disabled?: boolean;
  width?: number | string;
  ariaLabel: string;
  /** Every position change while dragging (local preview). */
  onDraft?: (v: number) => void;
  /** Throttled while dragging, plus the final value on release / key press. */
  onChange?: (v: number) => void;
  /** Final value only: on release or key press. */
  onCommit?: (v: number) => void;
};

export default function Slider({
  value, min = 0, max = 100, color = '#a78bfa', trackBackground, disabled = false,
  width = '100%', ariaLabel, onDraft, onChange, onCommit,
}: SliderProps) {
  const trackRef = useRef<HTMLDivElement>(null);
  const [draft, setDraft] = useState<number | null>(null);
  const [dragging, setDragging] = useState(false);
  const [focused, setFocused] = useState(false);
  const lastSent = useRef<{ v: number; at: number }>({ v: value, at: 0 });

  const shown = draft ?? value;
  const span = max - min || 1;
  const fraction = Math.min(1, Math.max(0, (shown - min) / span));

  // After release, keep the user's value until the device reports it (or give up).
  useEffect(() => {
    if (dragging || draft === null) return;
    if (value === draft) {
      setDraft(null);
      return;
    }
    const t = setTimeout(() => setDraft(null), CONFIRM_TIMEOUT_MS);
    return () => clearTimeout(t);
  }, [dragging, draft, value]);

  const clamp = (v: number) => Math.min(max, Math.max(min, Math.round(v)));

  const valueAt = (clientX: number) => {
    const rect = trackRef.current?.getBoundingClientRect();
    if (!rect || rect.width === 0) return shown;
    return clamp(min + ((clientX - rect.left) / rect.width) * span);
  };

  const send = (v: number, final: boolean) => {
    const now = Date.now();
    const due = final || now - lastSent.current.at >= SEND_INTERVAL_MS;
    if (due && v !== lastSent.current.v) {
      onChange?.(v);
      lastSent.current = { v, at: now };
    }
    if (final) onCommit?.(v);
  };

  const move = (v: number, final: boolean) => {
    setDraft(v);
    onDraft?.(v);
    send(v, final);
  };

  // The latest handlers for the window listeners below, so they always see
  // current props without re-subscribing mid-drag.
  const live = useRef({ move, valueAt, shown });
  live.current = { move, valueAt, shown };

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.stopPropagation();
    if (disabled || e.button !== 0) return;
    // Keep the engine from starting text selection or a native drag of an
    // ancestor (which cancels the pointer — WebKitGTK is strict about this).
    e.preventDefault();
    e.currentTarget.focus();
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      /* optional: the window listeners below carry the drag either way */
    }
    lastSent.current = { v: value, at: 0 };
    setDragging(true);
    move(valueAt(e.clientX), false);
  };

  // Track the drag on the window, not the 24 px track: moves keep arriving when
  // the pointer leaves the slider, and nothing depends on pointer capture
  // working in every webview.
  useEffect(() => {
    if (!dragging) return;
    const onMove = (e: PointerEvent) => live.current.move(live.current.valueAt(e.clientX), false);
    const onUp = (e: PointerEvent) => {
      setDragging(false);
      // A cancelled pointer (OS gesture, lost touch) has no meaningful position.
      const v = e.type === 'pointercancel' ? live.current.shown : live.current.valueAt(e.clientX);
      live.current.move(v, true);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
  }, [dragging]);

  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (disabled) return;
    const big = Math.max(1, Math.round(span / 10));
    const step = e.shiftKey ? big : 1;
    const next: Record<string, number> = {
      ArrowRight: shown + step, ArrowUp: shown + step,
      ArrowLeft: shown - step, ArrowDown: shown - step,
      PageUp: shown + big, PageDown: shown - big,
      Home: min, End: max,
    };
    if (!(e.key in next)) return;
    e.preventDefault();
    e.stopPropagation();
    lastSent.current = { v: value, at: 0 };
    move(clamp(next[e.key]), true);
  };

  const active = dragging || focused;
  const fill = disabled ? '#4b515e' : color;

  return (
    <div
      ref={trackRef}
      role="slider"
      aria-label={ariaLabel}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={shown}
      aria-disabled={disabled || undefined}
      tabIndex={disabled ? -1 : 0}
      onClick={e => e.stopPropagation()}
      onPointerDown={onPointerDown}
      onKeyDown={onKeyDown}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
      style={{
        position: 'relative', width, height: 24, flexShrink: 0,
        cursor: disabled ? 'default' : 'pointer', touchAction: 'none', outline: 'none',
        userSelect: 'none', WebkitUserSelect: 'none',
        display: 'flex', alignItems: 'center',
      }}
    >
      {/* Track */}
      <div style={{
        position: 'absolute', left: 0, right: 0, height: 6, borderRadius: 999,
        background: trackBackground ?? '#2c313c', overflow: 'hidden',
      }}>
        {!trackBackground && (
          <div style={{
            width: `${fraction * 100}%`, height: '100%', borderRadius: 999, background: fill,
            transition: dragging ? 'none' : 'width 0.15s ease, background 0.18s ease',
          }} />
        )}
      </div>
      {/* Knob */}
      <div style={{
        position: 'absolute', left: `${fraction * 100}%`, width: 16, height: 16, borderRadius: '50%',
        background: disabled ? '#8a919d' : '#ffffff',
        transform: `translateX(-50%) scale(${active ? 1.12 : 1})`,
        boxShadow: active && !disabled
          ? `0 0 0 5px ${withAlpha(trackBackground ? '#ffffff' : color, 0.22)}, 0 1px 3px rgba(0,0,0,0.4)`
          : '0 1px 3px rgba(0,0,0,0.4)',
        transition: dragging ? 'transform 0.12s ease, box-shadow 0.12s ease' : 'left 0.15s ease, transform 0.12s ease, box-shadow 0.12s ease',
        pointerEvents: 'none',
      }} />
    </div>
  );
}

function withAlpha(hex: string, alpha: number): string {
  const m = hex.match(/^#([0-9a-f]{6})$/i);
  if (!m) return `rgba(167,139,250,${alpha})`;
  const n = parseInt(m[1], 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${alpha})`;
}
