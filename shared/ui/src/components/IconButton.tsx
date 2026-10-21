'use client';
// Icon-only actions (edit, delete, Wi-Fi setup, …) with a tooltip naming
// them, and the collapsible "Advanced" section long forms tuck rarely used
// settings into. The label doubles as the accessible name.

import { ReactNode, useState, type CSSProperties } from 'react';
import NextLink from 'next/link';
import { Tooltip } from '@chakra-ui/react';
import { ChevronDown, Plus, type LucideIcon } from 'lucide-react';

export {
  Pencil as EditIcon, Trash2 as TrashIcon, Wifi as WifiIcon, Unplug as UnplugIcon,
  Code2 as CodeIcon, RotateCcw as RestartIcon, ArrowUpRight as GoIcon,
} from 'lucide-react';

type Tone = 'neutral' | 'danger' | 'warn' | 'accent';

const TONE: Record<Tone, { color: string; hover: string }> = {
  neutral: { color: '#9aa1ad', hover: '#f4f5f8' },
  danger: { color: '#8a919d', hover: '#ef7a6e' },
  warn: { color: '#e3b341', hover: '#f5c144' },
  accent: { color: '#c4b5fd', hover: '#a78bfa' },
};

export function IconButton({
  label, icon: Icon, onClick, href, tone = 'neutral', size = 34, disabled, stopPropagation,
}: {
  label: string;
  icon: LucideIcon;
  onClick?: () => void;
  /** Renders a link instead of a button. */
  href?: string;
  tone?: Tone;
  size?: number;
  disabled?: boolean;
  /** For buttons inside a clickable card or a drag handle. */
  stopPropagation?: boolean;
}) {
  const [hover, setHover] = useState(false);
  const t = TONE[tone];
  const style: CSSProperties = {
    width: size, height: size, flexShrink: 0, borderRadius: 10, padding: 0,
    display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
    background: hover && !disabled ? '#21242c' : 'transparent',
    border: '2px solid #2c313c', color: hover && !disabled ? t.hover : t.color,
    cursor: disabled ? 'default' : 'pointer', opacity: disabled ? 0.45 : 1,
    transition: 'color 0.12s ease, background 0.12s ease', textDecoration: 'none',
  };
  const handlers = {
    // Mouse only: on touch screens a tap would leave the highlight stuck on.
    onPointerEnter: (e: React.PointerEvent) => { if (e.pointerType === 'mouse') setHover(true); },
    onPointerLeave: () => setHover(false),
    // Drag-to-reorder layouts listen for pointer or mouse down.
    onPointerDown: stopPropagation ? (e: React.PointerEvent) => e.stopPropagation() : undefined,
    onMouseDown: stopPropagation ? (e: React.MouseEvent) => e.stopPropagation() : undefined,
  };
  const glyph = <Icon size={Math.round(size * 0.47)} strokeWidth={2.2} aria-hidden />;
  return (
    <Tooltip label={label} openDelay={350} hasArrow bg="#272b35" color="#f4f5f8" fontSize="xs" fontWeight="bold" borderRadius="md">
      {href && !disabled ? (
        <NextLink href={href} aria-label={label} style={style} {...handlers}
          onClick={stopPropagation ? e => e.stopPropagation() : undefined}>
          {glyph}
        </NextLink>
      ) : (
        <button type="button" aria-label={label} disabled={disabled} style={style} {...handlers}
          onClick={e => { if (stopPropagation) e.stopPropagation(); onClick?.(); }}>
          {glyph}
        </button>
      )}
    </Tooltip>
  );
}

/** A closed-by-default section for settings most people leave alone. */
export function Advanced({ title = 'Advanced', summary, defaultOpen = false, children }: {
  title?: string;
  /** Shown next to the title while closed, e.g. what's currently set. */
  summary?: string;
  defaultOpen?: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div style={{ border: '2px solid #2c313c', borderRadius: 12, background: '#171920' }}>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(o => !o)}
        style={{
          width: '100%', display: 'flex', alignItems: 'center', gap: 10, padding: '11px 14px',
          background: 'transparent', border: 'none', cursor: 'pointer', fontFamily: 'inherit', textAlign: 'left',
        }}
      >
        <span style={{ fontSize: 13, fontWeight: 800, color: '#c6cad4' }}>{title}</span>
        {!open && summary && (
          <span style={{ flex: 1, minWidth: 0, fontSize: 12.5, color: '#7b8290', fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {summary}
          </span>
        )}
        <ChevronDown size={16} aria-hidden style={{
          marginLeft: 'auto', color: '#7b8290', flexShrink: 0,
          transform: open ? 'rotate(180deg)' : 'none', transition: 'transform 0.15s ease',
        }} />
      </button>
      {open && (
        <div style={{ padding: '2px 14px 14px', display: 'flex', flexDirection: 'column', gap: 12 }}>{children}</div>
      )}
    </div>
  );
}

/**
 * The one "add" button: a round "+" in the bottom-right corner (above the
 * phone tab bar). Every page adds things with this, never a header button.
 */
export function AddFab({ label, onClick, wide }: { label: string; onClick: () => void; wide: boolean }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      title={label}
      style={{
        position: 'fixed', zIndex: 30, right: wide ? 28 : 18,
        bottom: wide ? 28 : 'calc(84px + env(safe-area-inset-bottom, 0px))',
        width: 56, height: 56, borderRadius: '50%', border: 'none', cursor: 'pointer',
        background: '#a78bfa', color: '#16181f', display: 'flex', alignItems: 'center', justifyContent: 'center',
        boxShadow: '0 10px 28px rgba(0,0,0,0.45)',
      }}
    >
      <Plus size={26} strokeWidth={2.6} aria-hidden />
    </button>
  );
}

/** Space at the end of a list so the "+" never covers its last row. */
export function FabSpacer() {
  return <div aria-hidden style={{ height: 76, flexShrink: 0 }} />;
}
