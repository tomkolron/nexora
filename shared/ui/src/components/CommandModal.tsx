'use client';
import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import {
  ActionState, CatalogRoom, Command, CommandIcon, COMMAND_ICONS,
  DEFAULT_COLOR, DEFAULT_ICON, isCommandValid,
} from '@/lib/commands';
import { CommandGlyph } from '@/components/CommandIcons';
import { useSwipeToClose } from '../lib/swipeToClose';
import { Advanced } from './IconButton';
import { Switch } from './AutomationUI';
import { FONT, SHADOW, T } from '../tokens';

type Props = {
  open: boolean;
  /** The command being edited, or null when creating a new one. */
  editing: Command | null;
  catalog: CatalogRoom[];
  layout: 'wide' | 'narrow';
  onSave: (data: Omit<Command, 'id'>) => void;
  onClose: () => void;
};

const TRI: { value: ActionState | 'ignore'; label: string }[] = [
  { value: 'on', label: 'On' },
  { value: 'off', label: 'Off' },
  { value: 'ignore', label: 'Skip' },
];

export default function CommandModal({ open, editing, catalog, layout, onSave, onClose }: Props) {
  const [name, setName] = useState('');
  const [icon, setIcon] = useState<CommandIcon>(DEFAULT_ICON);
  const [color, setColor] = useState(DEFAULT_COLOR);
  const [actions, setActions] = useState<Record<string, ActionState>>({});
  const [showOnHome, setShowOnHome] = useState(false);

  // Reset / prefill the draft each time the modal opens.
  useEffect(() => {
    if (!open) return;
    if (editing) {
      setName(editing.name);
      setIcon(editing.icon);
      setColor(editing.color);
      setActions({ ...editing.actions });
      setShowOnHome(editing.show_on_home);
    } else {
      setName('');
      setIcon(DEFAULT_ICON);
      setColor(DEFAULT_COLOR);
      setActions({});
      setShowOnHome(true);
    }
  }, [open, editing]);

  const swipeRef = useSwipeToClose<HTMLDivElement>(onClose, layout !== 'wide');
  if (!open || typeof document === 'undefined') return null;

  const setDevice = (key: string, next: ActionState | 'ignore') => {
    setActions(prev => {
      const copy = { ...prev };
      const current = copy[key];
      // Clicking the already-selected state, or "—", clears back to Ignore.
      if (next === 'ignore' || current === next) {
        delete copy[key];
      } else {
        copy[key] = next;
      }
      return copy;
    });
  };

  const setCount = Object.keys(actions).length;
  const valid = isCommandValid(name, actions);
  const isWide = layout === 'wide';

  const handleSave = () => {
    if (!valid) return;
    onSave({ name: name.trim(), icon, color, actions, show_on_home: showOnHome });
  };

  const labelStyle: React.CSSProperties = {
    fontSize: 13, fontWeight: 600, color: T.muted, marginBottom: 10, display: 'block',
  };

  const cardStyle: React.CSSProperties = isWide
    ? {
        position: 'fixed', top: '50%', left: '50%', transform: 'translate(-50%, -50%)',
        width: 'calc(100% - 48px)', maxWidth: 460, borderRadius: 20, boxShadow: SHADOW.modal,
        padding: 24, maxHeight: '90dvh', animation: 'nxModalIn 0.2s ease',
      }
    : {
        position: 'fixed', bottom: 0, left: 0, right: 0, borderBottom: 'none',
        borderRadius: '20px 20px 0 0', padding: '8px 16px calc(20px + env(safe-area-inset-bottom, 0px))', maxHeight: '94dvh',
        animation: 'nxSheetIn 0.28s cubic-bezier(.22,1,.36,1)',
      };

  const seg = (dev: string, current: ActionState | undefined) => (
    <div role="radiogroup" style={{ display: 'flex', padding: 3, borderRadius: 9, background: T.bg, border: `1px solid ${T.border}`, flexShrink: 0 }}>
      {TRI.map(t => {
        const sel = t.value === 'ignore' ? !current : current === t.value;
        const on = sel && t.value === 'on';
        const off = sel && t.value === 'off';
        return (
          <button
            key={t.value}
            type="button"
            role="radio"
            aria-checked={sel}
            onClick={() => setDevice(dev, t.value)}
            style={{
              padding: '5px 10px', minWidth: 44, borderRadius: 6, border: 'none', cursor: 'pointer', fontFamily: 'inherit',
              fontSize: 12.5, fontWeight: sel ? 600 : 500,
              background: on ? T.accent : off ? T.text : sel ? T.border : 'transparent',
              color: on || off ? T.inkOnAccent : sel ? T.text : T.muted,
            }}
          >{t.label}</button>
        );
      })}
    </div>
  );

  return createPortal(
    <>
      <div
        onClick={onClose}
        style={{ position: 'fixed', inset: 0, zIndex: 60, background: 'rgba(12,11,15,.6)' }}
      />
      <div
        ref={swipeRef}
        role="dialog"
        aria-label={editing ? 'Edit command' : 'New command'}
        onClick={e => e.stopPropagation()}
        style={{
          ...cardStyle, zIndex: 61, background: T.surface, border: `1px solid ${T.border}`,
          overflowY: 'auto', display: 'flex', flexDirection: 'column', boxSizing: 'border-box',
        }}
      >
        {!isWide && (
          <div style={{ width: 36, height: 4, borderRadius: 999, background: T.borderStrong, margin: '4px auto 14px', flexShrink: 0 }} />
        )}

        <div style={{ display: 'flex', alignItems: 'flex-start', gap: 12, marginBottom: 22 }}>
          <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0 }}>
            <span style={{ fontFamily: FONT.display, fontSize: 22, fontWeight: 600, letterSpacing: '-0.02em', color: T.text }}>
              {editing ? 'Edit command' : 'New command'}
            </span>
            <span style={{ fontSize: 14, color: T.muted }}>Runs across every room at once</span>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" style={{
            width: 32, height: 32, borderRadius: 9, border: 'none', background: T.surface2, color: T.text2, padding: 0,
            cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0,
          }}><X size={16} strokeWidth={1.75} aria-hidden /></button>
        </div>

        <div style={{ marginBottom: 20 }}>
          <span style={labelStyle}>Name</span>
          <input
            value={name}
            onChange={e => setName(e.target.value)}
            placeholder="e.g. Good night, Movie time"
            spellCheck={false}
            onKeyDown={e => { if (e.key === 'Enter' && valid) handleSave(); }}
            style={{
              width: '100%', boxSizing: 'border-box', background: T.bg,
              border: `1px solid ${T.border}`, borderRadius: 10, padding: '12px 14px',
              fontSize: 15, fontWeight: 500, color: T.text, fontFamily: 'inherit', outline: 'none',
            }}
          />
        </div>

        <div style={{ marginBottom: 20 }}>
          <span style={labelStyle}>Icon</span>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
            {COMMAND_ICONS.map(ic => {
              const sel = ic === icon;
              return (
                <button key={ic} type="button" aria-pressed={sel} aria-label={ic} onClick={() => setIcon(ic)} style={{
                  width: 44, height: 44, borderRadius: 12, cursor: 'pointer', padding: 0,
                  display: 'flex', alignItems: 'center', justifyContent: 'center',
                  border: `1px solid ${sel ? T.accent : T.border}`, background: sel ? T.accent : T.bg,
                  transition: 'background 0.15s ease, border-color 0.15s ease',
                }}>
                  <CommandGlyph icon={ic} size={20} color={sel ? T.inkOnAccent : T.text2} />
                </button>
              );
            })}
          </div>
        </div>

        <div style={{
          display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12,
          padding: '12px 14px', borderRadius: 12, background: T.bg, border: `1px solid ${T.border}`, marginBottom: 20,
        }}>
          <span style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
            <span style={{ fontSize: 14, fontWeight: 600, color: T.text }}>Show on Home</span>
            <span style={{ fontSize: 12.5, color: T.muted }}>In the Commands row above your rooms</span>
          </span>
          <Switch on={showOnHome} onChange={setShowOnHome} label="Show on Home" />
        </div>

        <div style={{ borderTop: `1px solid ${T.hairline}`, paddingTop: 18 }}>
          <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', marginBottom: 12 }}>
            <span style={{ ...labelStyle, marginBottom: 0 }}>Devices</span>
            <span style={{ fontFamily: FONT.mono, fontSize: 11.5, color: T.faint }}>
              {setCount === 0 ? 'none set' : `${setCount} set`}
            </span>
          </div>

          {catalog.length === 0 ? (
            <p style={{ fontSize: 14, color: T.muted, margin: 0 }}>
              No controllable devices yet. Add lights, ACs or TVs to your rooms first.
            </p>
          ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {catalog.map(room => {
            // One collapsible per room, closed unless it already has devices set.
            const roomSet = room.devices.filter(d => actions[d.key]).length;
            return (
            <Advanced
              // Opened from the command being edited (props, not the draft,
              // which is only filled in after this first render).
              key={`${room.roomId}:${editing?.id ?? 'new'}`}
              title={room.roomName}
              summary={roomSet ? `${roomSet} of ${room.devices.length} set` : `${room.devices.length} device${room.devices.length === 1 ? '' : 's'}`}
              defaultOpen={catalog.length === 1 || room.devices.some(d => editing?.actions[d.key])}
            >
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {room.devices.map(dev => (
                  <div key={dev.key} style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                    <span style={{
                      flex: 1, fontSize: 14, fontWeight: 500, color: T.text, minWidth: 0,
                      whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
                    }}>{dev.name}</span>
                    {seg(dev.key, actions[dev.key])}
                  </div>
                ))}
              </div>
            </Advanced>
            );
          })}
          </div>
          )}
        </div>

        <div style={{ display: 'flex', gap: 10, marginTop: 24 }}>
          <button type="button" onClick={onClose} style={{
            padding: '12px 18px', borderRadius: 10, border: `1px solid ${T.border}`,
            background: T.surface2, color: T.text, fontSize: 14, fontWeight: 600,
            cursor: 'pointer', fontFamily: 'inherit',
          }}>Cancel</button>
          <button
            type="button"
            onClick={handleSave}
            disabled={!valid}
            style={{
              flex: 1, padding: '12px 0', borderRadius: 10, border: 'none',
              fontSize: 14, fontWeight: 600, fontFamily: 'inherit',
              background: valid ? T.accent : T.border, color: valid ? T.inkOnAccent : T.faint,
              cursor: valid ? 'pointer' : 'not-allowed', transition: 'background 0.15s ease, color 0.15s ease',
            }}
          >Save</button>
        </div>
      </div>
    </>,
    document.body,
  );
}
