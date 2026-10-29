'use client';
// The small menus on Home (a room's ⋯ menu, a tile's timer menu): a popover
// anchored to its button on wide screens, a bottom sheet on phones. The parent
// of a popover must be `position: relative`.

import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import type { LucideIcon } from 'lucide-react';
import { useSwipeToClose } from '../lib/swipeToClose';
import { FONT, SHADOW, T } from '../tokens';

export type MenuItem = {
  key: string;
  label: string;
  icon?: LucideIcon;
  /** Shown on the right in mono, e.g. the time a timer would fire. */
  hint?: string;
  danger?: boolean;
  /** Starts a new group with a divider above it. */
  divider?: boolean;
  disabled?: boolean;
  onSelect: () => void;
};

export function HomeMenu({ open, onClose, items, title, wide, align = 'right', width = 208 }: {
  open: boolean;
  onClose: () => void;
  items: MenuItem[];
  title?: string;
  wide: boolean;
  align?: 'left' | 'right';
  width?: number;
}) {
  const swipeRef = useSwipeToClose<HTMLDivElement>(onClose, open && !wide);
  // The sheet is portalled, which needs the document.
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);
  if (!open) return null;

  const pick = (it: MenuItem) => () => { if (it.disabled) return; onClose(); it.onSelect(); };
  // Clicks inside never reach the tile underneath.
  const stop = (e: React.SyntheticEvent) => e.stopPropagation();

  if (wide) {
    return (
      <>
        <div onClick={e => { stop(e); onClose(); }} onPointerDown={stop} style={{ position: 'fixed', inset: 0, zIndex: 40 }} />
        <div
          role="menu"
          onClick={stop}
          onPointerDown={stop}
          style={{
            position: 'absolute', top: 'calc(100% + 6px)', [align]: 0, zIndex: 41, width,
            padding: 6, borderRadius: 14, background: T.surface2, border: `1px solid ${T.borderStrong}`,
            boxShadow: SHADOW.popover, animation: 'nxPopIn 0.12s ease', textAlign: 'left', cursor: 'default',
          }}
        >
          {title && <div style={{ fontSize: 12.5, fontWeight: 500, color: T.muted, padding: '6px 10px 4px' }}>{title}</div>}
          {items.map(it => {
            const Icon = it.icon;
            return (
              <div key={it.key}>
                {it.divider && <div style={{ height: 1, background: T.borderStrong, margin: '5px 4px' }} />}
                <button
                  type="button"
                  role="menuitem"
                  disabled={it.disabled}
                  onClick={pick(it)}
                  className="nx-menu-item"
                  style={{
                    display: 'flex', alignItems: 'center', gap: 10, width: '100%', padding: '9px 10px', borderRadius: 8,
                    border: 'none', background: 'transparent', fontFamily: 'inherit', fontSize: 14, textAlign: 'left',
                    color: it.danger ? T.danger : T.text, cursor: it.disabled ? 'default' : 'pointer', opacity: it.disabled ? 0.45 : 1,
                  }}
                >
                  {Icon && <Icon size={16} strokeWidth={1.75} aria-hidden color={it.danger ? T.danger : T.muted} />}
                  <span style={{ flex: 1 }}>{it.label}</span>
                  {it.hint && <span style={{ fontFamily: FONT.mono, fontSize: 11.5, color: T.faint }}>{it.hint}</span>}
                </button>
              </div>
            );
          })}
        </div>
      </>
    );
  }

  if (!mounted) return null;
  return createPortal(
    <>
      <div onClick={onClose} style={{ position: 'fixed', inset: 0, zIndex: 60, background: 'rgba(12,11,15,.6)' }} />
      <div
        ref={swipeRef}
        role="menu"
        onClick={stop}
        style={{
          position: 'fixed', left: 0, right: 0, bottom: 0, zIndex: 61, background: T.surface,
          borderRadius: '20px 20px 0 0', border: `1px solid ${T.border}`, borderBottom: 'none',
          padding: '8px 16px calc(12px + env(safe-area-inset-bottom, 0px))',
          animation: 'nxSheetIn 0.28s cubic-bezier(.22,1,.36,1)',
        }}
      >
        <div style={{ width: 36, height: 4, borderRadius: 999, background: T.borderStrong, margin: '4px auto 12px' }} />
        {title && <div style={{ fontSize: 13, fontWeight: 500, color: T.muted, padding: '0 4px 4px' }}>{title}</div>}
        {items.map(it => {
          const Icon = it.icon;
          return (
            <button
              key={it.key}
              type="button"
              role="menuitem"
              disabled={it.disabled}
              onClick={pick(it)}
              style={{
                display: 'flex', alignItems: 'center', gap: 14, width: '100%', minHeight: 50, padding: '0 4px',
                border: 'none', borderTop: it.divider ? `1px solid ${T.hairline}` : 'none', background: 'transparent',
                fontFamily: 'inherit', fontSize: 15, textAlign: 'left', color: it.danger ? T.danger : T.text,
                cursor: it.disabled ? 'default' : 'pointer', opacity: it.disabled ? 0.45 : 1,
              }}
            >
              {Icon && <Icon size={18} strokeWidth={1.75} aria-hidden color={it.danger ? T.danger : T.muted} />}
              <span style={{ flex: 1 }}>{it.label}</span>
              {it.hint && <span style={{ fontFamily: FONT.mono, fontSize: 12, color: T.faint }}>{it.hint}</span>}
            </button>
          );
        })}
      </div>
    </>,
    document.body,
  );
}
