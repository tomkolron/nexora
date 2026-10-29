'use client';
// Icon-only actions (edit, delete, Wi-Fi setup, …) with a tooltip naming
// them, and the collapsible "Advanced" section long forms tuck rarely used
// settings into. The label doubles as the accessible name.

import { ReactNode, useState, type CSSProperties } from 'react';
import NextLink from 'next/link';
import { Tooltip } from '@chakra-ui/react';
import { ChevronDown, Plus, type LucideIcon } from 'lucide-react';
import { FONT, SHADOW, T } from '../tokens';

export {
  Pencil as EditIcon, Trash2 as TrashIcon, Wifi as WifiIcon, Unplug as UnplugIcon,
  Code2 as CodeIcon, RotateCcw as RestartIcon, ArrowUpRight as GoIcon,
  MoreHorizontal as MoreIcon, RefreshCw as UpdateIcon,
} from 'lucide-react';

type Tone = 'neutral' | 'danger' | 'warn' | 'accent';

const TONE: Record<Tone, { color: string; hover: string }> = {
  neutral: { color: T.muted, hover: T.text },
  danger: { color: T.muted, hover: T.danger },
  warn: { color: T.warn, hover: T.warn },
  accent: { color: T.accent, hover: T.accent },
};

export function IconButton({
  label, icon: Icon, onClick, href, tone = 'neutral', size = 34, disabled, stopPropagation, pressed,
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
  /** Its menu is open: keep it filled. */
  pressed?: boolean;
}) {
  const [hover, setHover] = useState(false);
  const t = TONE[tone];
  const style: CSSProperties = {
    width: size, height: size, flexShrink: 0, borderRadius: 9, padding: 0,
    display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
    background: pressed ? T.border : hover && !disabled ? T.surface2 : 'transparent',
    border: 'none', color: (hover || pressed) && !disabled ? t.hover : t.color,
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
  const glyph = <Icon size={Math.min(18, Math.round(size * 0.5))} strokeWidth={1.75} aria-hidden />;
  return (
    <Tooltip label={label} openDelay={350} hasArrow bg={T.surface2} color={T.text} fontSize="xs" fontWeight="medium" borderRadius="md">
      {href && !disabled ? (
        <NextLink href={href} aria-label={label} style={style} {...handlers}
          onClick={stopPropagation ? e => e.stopPropagation() : undefined}>
          {glyph}
        </NextLink>
      ) : (
        <button type="button" aria-label={label} aria-expanded={pressed} disabled={disabled} style={style} {...handlers}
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
    <div style={{ border: `1px solid ${T.border}`, borderRadius: 12, background: T.bg }}>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(o => !o)}
        style={{
          width: '100%', display: 'flex', alignItems: 'center', gap: 10, padding: '11px 14px',
          background: 'transparent', border: 'none', cursor: 'pointer', fontFamily: 'inherit', textAlign: 'left',
        }}
      >
        <span style={{ fontSize: 14, fontWeight: 600, color: T.text }}>{title}</span>
        {!open && summary && (
          <span style={{ flex: 1, minWidth: 0, fontSize: 11.5, color: T.faint, fontFamily: FONT.mono, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {summary}
          </span>
        )}
        <ChevronDown size={16} aria-hidden style={{
          marginLeft: 'auto', color: '#85818e', flexShrink: 0,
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
  const size = wide ? 56 : 52;
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      title={label}
      style={{
        position: 'fixed', zIndex: 30, right: wide ? 32 : 16,
        bottom: wide ? 32 : 'calc(84px + env(safe-area-inset-bottom, 0px))',
        width: size, height: size, borderRadius: '50%', border: 'none', cursor: 'pointer',
        background: T.accent, color: T.inkOnAccent, display: 'flex', alignItems: 'center', justifyContent: 'center',
        boxShadow: SHADOW.fab, transition: 'transform 0.15s ease',
      }}
    >
      <Plus size={24} strokeWidth={2.2} aria-hidden />
    </button>
  );
}

/** Space at the end of a list so the "+" never covers its last row. */
export function FabSpacer() {
  return <div aria-hidden style={{ height: 76, flexShrink: 0 }} />;
}
