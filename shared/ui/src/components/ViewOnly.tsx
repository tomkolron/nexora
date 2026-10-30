'use client';
// Marks what a member of a shared home can see but not operate (lib/home):
// a pill on a view-only room's header, and a small eye on a view-only tile.
// Both explain themselves on hover, focus or tap. The tile itself is inert,
// so the badge sits outside it.

import { useState } from 'react';
import { Eye } from 'lucide-react';
import { T } from '../tokens';

const ROOM_HINT = 'View only: you can see this room, but not control it. Ask the owner or an admin for access.';
const DEVICE_HINT = 'View only: you can see this, but not control it.';

function Hint({ text, align }: { text: string; align: 'left' | 'right' }) {
  return (
    <span
      role="tooltip"
      style={{
        position: 'absolute', top: 'calc(100% + 6px)', [align]: 0, zIndex: 30, width: 220,
        padding: '8px 10px', borderRadius: 8, background: T.surface2, border: `1px solid ${T.border}`,
        color: T.text2, fontSize: 12, fontWeight: 500, lineHeight: 1.4, textAlign: 'left', whiteSpace: 'normal',
        boxShadow: '0 8px 24px rgba(0,0,0,0.35)', pointerEvents: 'none',
      }}
    >
      {text}
    </span>
  );
}

function useHint() {
  const [open, setOpen] = useState(false);
  return {
    open,
    handlers: {
      onMouseEnter: () => setOpen(true),
      onMouseLeave: () => setOpen(false),
      onFocus: () => setOpen(true),
      onBlur: () => setOpen(false),
      onClick: (e: React.MouseEvent) => { e.stopPropagation(); setOpen(o => !o); },
    },
  };
}

/** Next to a room's name when the whole room is view-only. */
export function ViewOnlyPill() {
  const { open, handlers } = useHint();
  return (
    <span style={{ position: 'relative', display: 'inline-flex', flexShrink: 0 }}>
      <button
        type="button" aria-label={ROOM_HINT} {...handlers}
        style={{
          display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 12, fontWeight: 500, color: T.muted,
          background: T.surface2, border: 'none', borderRadius: 6, padding: '2px 8px', cursor: 'help', fontFamily: 'inherit',
        }}
      >
        <Eye size={13} strokeWidth={2} aria-hidden /> View only
      </button>
      {open && <Hint text={ROOM_HINT} align="left" />}
    </span>
  );
}

/** Wraps a view-only tile: the tile stays inert, the eye in its corner explains why. */
export function ViewOnlyTile({ children, badge = true }: { children: React.ReactNode; badge?: boolean }) {
  const { open, handlers } = useHint();
  return (
    <div style={{ position: 'relative', display: 'flex', flexDirection: 'column', minWidth: 0 }}>
      {children}
      {badge && (
        <span style={{ position: 'absolute', top: 8, right: 8, zIndex: 2 }}>
          <button
            type="button" aria-label={DEVICE_HINT} {...handlers}
            style={{
              width: 24, height: 24, display: 'grid', placeItems: 'center', borderRadius: 999, border: `1px solid ${T.border}`,
              background: T.surface2, color: T.muted, cursor: 'help', padding: 0,
            }}
          >
            <Eye size={13} strokeWidth={2} aria-hidden />
          </button>
          {open && <Hint text={DEVICE_HINT} align="right" />}
        </span>
      )}
    </div>
  );
}
