'use client';
import { useEffect, useState } from 'react';
import {
  ActionState, CatalogRoom, Command, CommandIcon, COMMAND_COLORS, COMMAND_ICONS,
  DEFAULT_COLOR, DEFAULT_ICON, isCommandValid,
} from '@/lib/commands';
import { CommandGlyph } from '@/components/CommandIcons';
import { useSwipeToClose } from '../lib/swipeToClose';
import { Advanced } from './IconButton';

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
  { value: 'ignore', label: '—' },
];

function PillSwitch({ on, color }: { on: boolean; color: string }) {
  return (
    <span style={{
      width: 46, height: 26, borderRadius: 999, flexShrink: 0, display: 'block',
      background: on ? color : '#373d49', position: 'relative', transition: 'background 0.18s ease',
    }}>
      <span style={{
        position: 'absolute', width: 20, height: 20, borderRadius: '50%', background: '#fff',
        top: 3, left: 3, transition: 'transform 0.18s ease', transform: on ? 'translateX(20px)' : 'translateX(0)',
      }} />
    </span>
  );
}

function triStyle(state: ActionState | 'ignore', selected: boolean): React.CSSProperties {
  const base: React.CSSProperties = {
    flex: 1, padding: '8px 0', borderRadius: 9, fontSize: 12, fontWeight: 700,
    cursor: 'pointer', fontFamily: 'inherit',
    border: '2px solid #2c313c', background: '#1b1e26', color: '#7b8290',
    transition: 'background 0.15s ease, border-color 0.15s ease, color 0.15s ease',
  };
  if (!selected) return base;
  if (state === 'on') return { ...base, color: '#34d27b', borderColor: '#34d27b', background: 'rgba(52,210,123,0.14)' };
  if (state === 'off') return { ...base, color: '#ef7a6e', borderColor: '#ef7a6e', background: 'rgba(239,122,110,0.14)' };
  return { ...base, color: '#8a919d', borderColor: '#8a919d', background: 'rgba(138,145,157,0.14)' };
}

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
      setShowOnHome(false);
    }
  }, [open, editing]);

  const swipeRef = useSwipeToClose<HTMLDivElement>(onClose, layout !== 'wide');
  if (!open) return null;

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
    fontSize: 12, fontWeight: 700, letterSpacing: '0.04em', color: '#9aa1ad',
    marginBottom: 10, display: 'block',
  };

  const cardStyle: React.CSSProperties = isWide
    ? {
        position: 'fixed', top: '50%', left: '50%', transform: 'translate(-50%, -50%)',
        width: 'calc(100% - 48px)', maxWidth: 440, borderRadius: 18,
        padding: 20, maxHeight: '90dvh',
      }
    : {
        position: 'fixed', bottom: 0, left: 0, right: 0,
        borderRadius: '22px 22px 0 0', padding: '8px 16px calc(24px + env(safe-area-inset-bottom, 0px))', maxHeight: '94dvh',
      };

  return (
    <>
      <div
        onClick={onClose}
        style={{ position: 'fixed', inset: 0, zIndex: 60, background: 'rgba(8,9,12,0.66)' }}
      />
      <div
        ref={swipeRef}
        onClick={e => e.stopPropagation()}
        style={{
          ...cardStyle, zIndex: 61, background: '#15171d', border: '2px solid #2c313c',
          overflowY: 'auto', display: 'flex', flexDirection: 'column',
          animation: isWide ? 'cmdModalIn 0.2s ease' : 'cmdSheetIn 0.28s cubic-bezier(.22,1,.36,1)',
        }}
      >
        <style>{`
          @keyframes cmdSheetIn { from { transform: translateY(100%); } to { transform: translateY(0); } }
          @keyframes cmdModalIn { from { opacity: 0; transform: translate(-50%, -50%) scale(0.97); } to { opacity: 1; transform: translate(-50%, -50%) scale(1); } }
        `}</style>

        {/* Drag handle (mobile sheet only) */}
        {!isWide && (
          <div style={{ width: 40, height: 5, borderRadius: 999, background: '#373d49', margin: '6px auto 14px' }} />
        )}

        {/* Header */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 13, marginBottom: 18 }}>
          <span style={{
            width: 44, height: 44, borderRadius: 12, background: color,
            display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0,
          }}>
            <CommandGlyph icon={icon} size={22} color="#16181f" />
          </span>
          <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 3, minWidth: 0 }}>
            <span style={{ fontSize: 17, fontWeight: 800, color: '#fff' }}>
              {editing ? 'Edit command' : 'New command'}
            </span>
            <span style={{ fontSize: 12, fontWeight: 600, color: '#6f7787' }}>
              {editing ? 'Update what this command does' : 'Runs across every room at once'}
            </span>
          </div>
          <button onClick={onClose} style={{
            width: 38, height: 38, borderRadius: 11, border: '2px solid #2c313c',
            background: '#1b1e26', color: '#9aa1ad', fontSize: 15, cursor: 'pointer',
            display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0, fontFamily: 'inherit',
          }}>✕</button>
        </div>

        {/* NAME */}
        <div style={{ marginBottom: 18 }}>
          <span style={labelStyle}>NAME</span>
          <input
            value={name}
            onChange={e => setName(e.target.value)}
            placeholder="e.g. Good Night, Movie Time"
            spellCheck={false}
            onKeyDown={e => { if (e.key === 'Enter' && valid) handleSave(); }}
            style={{
              width: '100%', boxSizing: 'border-box', background: '#1b1e26',
              border: '2px solid #2c313c', borderRadius: 12, padding: '13px 15px',
              fontSize: 15, fontWeight: 600, color: '#fff', fontFamily: 'inherit', outline: 'none',
            }}
          />
        </div>

        {/* ICON */}
        <div style={{ marginBottom: 18 }}>
          <span style={labelStyle}>ICON</span>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10 }}>
            {COMMAND_ICONS.map(ic => {
              const sel = ic === icon;
              return (
                <button key={ic} onClick={() => setIcon(ic)} style={{
                  width: 46, height: 46, borderRadius: 12, cursor: 'pointer',
                  display: 'flex', alignItems: 'center', justifyContent: 'center', fontFamily: 'inherit',
                  border: `2px solid ${sel ? color : '#2c313c'}`,
                  background: sel ? color : '#1b1e26',
                  transition: 'background 0.15s ease, border-color 0.15s ease',
                }}>
                  <CommandGlyph icon={ic} size={22} color={sel ? '#16181f' : '#9aa1ad'} />
                </button>
              );
            })}
          </div>
        </div>

        {/* COLOR */}
        <div style={{ marginBottom: 18 }}>
          <span style={labelStyle}>COLOR</span>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 14 }}>
            {COMMAND_COLORS.map(c => {
              const sel = c === color;
              return (
                <button key={c} onClick={() => setColor(c)} style={{
                  width: 30, height: 30, borderRadius: '50%', background: c, cursor: 'pointer',
                  border: 'none', padding: 0, flexShrink: 0,
                  boxShadow: sel ? `0 0 0 2px #15171d, 0 0 0 4px ${c}` : 'none',
                  transition: 'box-shadow 0.15s ease',
                }} />
              );
            })}
          </div>
        </div>

        {/* SHOW ON HOME */}
        <button
          onClick={() => setShowOnHome(v => !v)}
          style={{
            width: '100%', display: 'flex', alignItems: 'center', justifyContent: 'space-between',
            gap: 12, textAlign: 'left', cursor: 'pointer', fontFamily: 'inherit',
            background: '#1b1e26', border: '2px solid #2c313c', borderRadius: 12,
            padding: '12px 14px', marginBottom: 18,
          }}
        >
          <span style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
            <span style={{ fontSize: 14, fontWeight: 700, color: '#e8eaf0' }}>Show on home screen</span>
            <span style={{ fontSize: 12, fontWeight: 600, color: '#6f7787' }}>Pin as a one-tap button on Home</span>
          </span>
          <PillSwitch on={showOnHome} color={color} />
        </button>

        {/* DEVICES */}
        <div style={{ borderTop: '1px solid #21242c', paddingTop: 16 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 14 }}>
            <span style={labelStyle}>DEVICES</span>
            <span style={{ fontSize: 12, fontWeight: 600, color: '#8a919d' }}>
              {setCount === 0 ? 'No devices selected' : `${setCount} device${setCount === 1 ? '' : 's'} set`}
            </span>
          </div>

          {catalog.length === 0 ? (
            <p style={{ fontSize: 13, color: '#6f7787', margin: 0 }}>
              No controllable devices found. Add toggles, ACs or TVs to your rooms first.
            </p>
          ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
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
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                {room.devices.map(dev => {
                  const current = actions[dev.key];
                  return (
                    <div key={dev.key} style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                      <span style={{
                        flex: 1, fontSize: 14, fontWeight: 700, color: '#e8eaf0', minWidth: 0,
                        whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
                      }}>{dev.name}</span>
                      <div style={{ display: 'flex', gap: 6, width: 168, flexShrink: 0 }}>
                        {TRI.map(t => {
                          const selected = t.value === 'ignore' ? !current : current === t.value;
                          return (
                            <button
                              key={t.value}
                              onClick={() => setDevice(dev.key, t.value)}
                              style={triStyle(t.value, selected)}
                            >{t.label}</button>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}
              </div>
            </Advanced>
            );
          })}
          </div>
          )}
        </div>

        {/* Footer */}
        <div style={{ display: 'flex', gap: 10, marginTop: 24 }}>
          <button onClick={onClose} style={{
            padding: '14px 22px', borderRadius: 13, border: '2px solid #2c313c',
            background: '#1b1e26', color: '#c6cad4', fontSize: 14, fontWeight: 700,
            cursor: 'pointer', fontFamily: 'inherit',
          }}>Cancel</button>
          <button
            onClick={handleSave}
            disabled={!valid}
            style={{
              flex: 1, padding: '14px 0', borderRadius: 13, border: 'none',
              fontSize: 15, fontWeight: 800, fontFamily: 'inherit',
              background: valid ? '#a78bfa' : '#2c313c',
              color: valid ? '#16181f' : '#6f7787',
              cursor: valid ? 'pointer' : 'not-allowed',
              transition: 'background 0.15s ease, color 0.15s ease',
            }}
          >{editing ? 'Save changes' : 'Save command'}</button>
        </div>
      </div>
    </>
  );
}
