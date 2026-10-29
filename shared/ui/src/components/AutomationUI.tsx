'use client';
// Small building blocks shared by the automation screens (builder, list,
// presence, device timer sheet). Same palette and shapes as CommandModal and
// the dashboard widgets so the new screens read as part of the app.

import { ReactNode, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { useSwipeToClose } from '../lib/swipeToClose';
import { FONT, SHADOW, T } from '../tokens';

export const C = {
  bg: T.bg,
  card: T.surface,
  raised: T.surface2,
  border: T.border,
  text: T.text,
  body: T.text2,
  muted: T.muted,
  faint: T.faint,
  accent: T.accent,
  on: T.online,
  off: T.danger,
  warn: T.warn,
};

/** Tracks the viewport so a sheet can be a centred dialog or a bottom sheet. */
export function useWide(min = 640): boolean {
  const [wide, setWide] = useState(true);
  useEffect(() => {
    const q = window.matchMedia(`(min-width: ${min}px)`);
    const update = () => setWide(q.matches);
    update();
    q.addEventListener('change', update);
    return () => q.removeEventListener('change', update);
  }, [min]);
  return wide;
}

/** Centred dialog on wide screens, bottom sheet on phones. */
export function Sheet({ open, onClose, title, subtitle, children, footer, maxWidth = 480 }: {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  children: ReactNode;
  footer?: ReactNode;
  maxWidth?: number;
}) {
  const wide = useWide();
  const swipeRef = useSwipeToClose<HTMLDivElement>(onClose, !wide);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);
  if (!open || typeof document === 'undefined') return null;
  const shape: React.CSSProperties = wide
    ? {
        top: '50%', left: '50%', transform: 'translate(-50%, -50%)', width: 'calc(100% - 48px)', maxWidth,
        borderRadius: 20, maxHeight: '90dvh', boxShadow: SHADOW.modal, animation: 'nxModalIn 0.2s ease',
      }
    : {
        bottom: 0, left: 0, right: 0, borderRadius: '20px 20px 0 0', maxHeight: '94dvh', borderBottom: 'none',
        animation: 'nxSheetIn 0.28s cubic-bezier(.22,1,.36,1)',
      };
  // Portalled: a tile inside a drag-reorderable list may sit under a CSS
  // transform, which would turn `position: fixed` into "fixed to the tile".
  return createPortal(
    <>
      <div onClick={onClose} style={{ position: 'fixed', inset: 0, zIndex: 60, background: 'rgba(12,11,15,.6)' }} />
      <div
        ref={swipeRef}
        role="dialog"
        aria-label={title}
        onClick={e => e.stopPropagation()}
        style={{
          position: 'fixed', ...shape, zIndex: 61, background: C.card, border: `1px solid ${C.border}`,
          display: 'flex', flexDirection: 'column', overflow: 'hidden',
        }}
      >
        <div style={{ padding: wide ? '24px 24px 16px' : '8px 16px 14px', flexShrink: 0 }}>
          {!wide && <div style={{ width: 36, height: 4, borderRadius: 999, background: T.borderStrong, margin: '4px auto 14px' }} />}
          <div style={{ display: 'flex', alignItems: 'flex-start', gap: 12 }}>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontFamily: FONT.display, fontSize: 20, fontWeight: 600, letterSpacing: '-0.02em', color: C.text }}>{title}</div>
              {subtitle && <div style={{ fontSize: 14, color: C.muted, marginTop: 4, lineHeight: 1.45 }}>{subtitle}</div>}
            </div>
            <button onClick={onClose} aria-label="Close" style={{
              width: 32, height: 32, borderRadius: 9, border: 'none', background: C.raised, padding: 0,
              color: C.muted, cursor: 'pointer', flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'center',
            }}><X size={16} strokeWidth={1.75} aria-hidden /></button>
          </div>
        </div>
        <div style={{ padding: wide ? '0 24px 20px' : '0 16px 16px', overflowY: 'auto', flex: 1 }}>{children}</div>
        {footer && (
          <div style={{
            padding: wide ? '14px 24px 24px' : '12px 16px calc(16px + env(safe-area-inset-bottom, 0px))',
            borderTop: `1px solid ${T.hairline}`, flexShrink: 0,
          }}>{footer}</div>
        )}
      </div>
    </>,
    document.body,
  );
}

/** On/off switch. A real button, so it works from the keyboard. */
export function Switch({ on, onChange, label, disabled }: {
  on: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      disabled={disabled}
      onClick={e => { e.stopPropagation(); onChange(!on); }}
      style={{
        width: 40, height: 24, borderRadius: 999, flexShrink: 0, border: 'none', padding: 0,
        background: on ? C.accent : T.trackOff, position: 'relative', cursor: disabled ? 'default' : 'pointer',
        transition: 'background 0.2s ease', opacity: disabled ? 0.5 : 1,
      }}
    >
      <span style={{
        position: 'absolute', width: 18, height: 18, borderRadius: '50%', background: on ? T.inkOnAccent : T.muted2,
        top: 3, left: 3, transition: 'transform 0.2s ease, background 0.2s ease', transform: on ? 'translateX(16px)' : 'none',
      }} />
    </button>
  );
}

/** A row of mutually exclusive choices. */
export function Choice<T extends string>({ value, options, onChange, size = 'md' }: {
  value: T;
  options: { value: T; label: string; hint?: string }[];
  onChange: (v: T) => void;
  size?: 'md' | 'sm';
}) {
  return (
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
      {options.map(o => {
        const sel = o.value === value;
        return (
          <button
            key={o.value}
            type="button"
            aria-pressed={sel}
            onClick={() => onChange(o.value)}
            style={{
              flex: size === 'md' ? '1 1 120px' : '0 0 auto', textAlign: 'left',
              padding: size === 'md' ? '10px 12px' : '7px 12px', borderRadius: 10,
              border: `1px solid ${sel ? C.accent : C.border}`,
              background: sel ? 'rgba(177,151,252,0.12)' : C.raised,
              color: sel ? C.text : C.body, cursor: 'pointer', fontFamily: 'inherit',
              fontSize: size === 'md' ? 14 : 13, fontWeight: 600,
            }}
          >
            {o.label}
            {o.hint && <div style={{ fontSize: 12, fontWeight: 600, color: C.muted, marginTop: 3 }}>{o.hint}</div>}
          </button>
        );
      })}
    </div>
  );
}

const DAY_LETTER = ['M', 'T', 'W', 'T', 'F', 'S', 'S'];
const DAY_NAME = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

/** Seven day toggles (Monday first). */
export function DayPicker({ days, onChange }: { days: number[]; onChange: (d: number[]) => void }) {
  return (
    <div style={{ display: 'flex', gap: 6 }}>
      {DAY_LETTER.map((l, i) => {
        const sel = days.includes(i);
        return (
          <button
            key={i}
            type="button"
            aria-pressed={sel}
            aria-label={DAY_NAME[i]}
            onClick={() => onChange(sel ? days.filter(d => d !== i) : [...days, i].sort())}
            style={{
              width: 38, height: 38, borderRadius: 999, flexShrink: 0,
              border: `1px solid ${sel ? C.accent : C.border}`,
              background: sel ? C.accent : C.raised, color: sel ? '#16141c' : C.body,
              fontSize: 13, fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit',
            }}
          >{l}</button>
        );
      })}
    </div>
  );
}

export function TimeInput({ value, onChange, label }: { value: string; onChange: (v: string) => void; label: string }) {
  return (
    <input
      type="time"
      aria-label={label}
      value={value}
      onChange={e => e.target.value && onChange(e.target.value)}
      style={{
        padding: '9px 12px', borderRadius: 10, border: `1px solid ${C.border}`, background: C.bg,
        color: C.text, fontSize: 15, fontWeight: 600, fontFamily: 'inherit', colorScheme: 'dark',
      }}
    />
  );
}

export function TextInput(props: React.InputHTMLAttributes<HTMLInputElement>) {
  return (
    <input
      {...props}
      style={{
        width: '100%', padding: '12px 14px', borderRadius: 10, border: `1px solid ${C.border}`,
        background: C.bg, color: C.text, fontSize: 15, fontWeight: 500, fontFamily: 'inherit',
        outline: 'none', boxSizing: 'border-box', ...props.style,
      }}
    />
  );
}

export function Button({ children, onClick, kind = 'secondary', disabled, full, small, type = 'button' }: {
  children: ReactNode;
  onClick?: () => void;
  kind?: 'primary' | 'secondary' | 'danger' | 'ghost';
  disabled?: boolean;
  full?: boolean;
  small?: boolean;
  type?: 'button' | 'submit';
}) {
  const styles: Record<string, React.CSSProperties> = {
    primary: { background: C.accent, color: T.inkOnAccent, border: `1px solid ${C.accent}` },
    secondary: { background: C.raised, color: C.text, border: `1px solid ${C.border}` },
    danger: { background: C.raised, color: C.off, border: `1px solid ${C.border}` },
    ghost: { background: 'transparent', color: C.muted, border: `1px dashed ${T.borderStrong}` },
  };
  return (
    <button
      type={type}
      onClick={onClick}
      disabled={disabled}
      style={{
        ...styles[kind], borderRadius: small ? 8 : 10, padding: small ? '7px 12px' : '11px 16px',
        fontSize: small ? 13 : 14, fontWeight: 600, cursor: disabled ? 'default' : 'pointer',
        fontFamily: 'inherit', opacity: disabled ? 0.5 : 1, width: full ? '100%' : undefined,
        whiteSpace: 'nowrap',
      }}
    >{children}</button>
  );
}

/** Numbered builder step: "1 When", "2 Only if", "3 Then". */
export function Step({ n, title, hint, children }: { n: number; title: string; hint?: string; children: ReactNode }) {
  return (
    <section style={{ marginBottom: 22 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 10 }}>
        <span style={{
          width: 24, height: 24, borderRadius: 999, background: C.accent, color: '#16141c',
          fontSize: 13, fontWeight: 600, display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0,
        }}>{n}</span>
        <span style={{ fontSize: 15, fontWeight: 600, color: C.text }}>{title}</span>
        {hint && <span style={{ fontSize: 12, fontWeight: 600, color: C.faint }}>{hint}</span>}
      </div>
      <div style={{ paddingLeft: 34, display: 'flex', flexDirection: 'column', gap: 12 }}>{children}</div>
    </section>
  );
}

export function Label({ children }: { children: ReactNode }) {
  return <div style={{ fontSize: 13, fontWeight: 600, color: T.muted }}>{children}</div>;
}

export function Note({ children, tone = 'info' }: { children: ReactNode; tone?: 'info' | 'warn' | 'error' }) {
  const color = tone === 'error' ? C.off : tone === 'warn' ? C.warn : C.muted;
  return (
    <div style={{
      fontSize: 13, lineHeight: 1.5, color, padding: '10px 12px', borderRadius: 10,
      background: tone === 'info' ? C.raised : `${color}14`, border: `1px solid ${tone === 'info' ? C.border : `${color}55`}`,
    }}>{children}</div>
  );
}

export function ClockIcon({ size = 14, color = 'currentColor' }: { size?: number; color?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden style={{ display: 'block', flexShrink: 0 }}>
      <circle cx="8" cy="8" r="6.2" fill="none" stroke={color} strokeWidth="1.8" />
      <path d="M8 4.6V8l2.4 1.6" fill="none" stroke={color} strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  );
}
