'use client';
// Room management on the home page, which replaced the separate Rooms page:
// the round "+" for a new room, the new-room and delete-room sheets, and the
// "Show hidden rooms" switch at the bottom.

import { useEffect, useState } from 'react';
import { Plus } from 'lucide-react';
import { Template, createTemplate, deleteTemplate } from '@/lib/api';
import { apiErrorMessage } from '../lib/apiError';
import { Button, C, Note, Sheet, TextInput } from './AutomationUI';
import { TileSkeletons } from './DraggableRoom';

/** Round "+" in the bottom-right corner, above the phone tab bar. */
export function AddRoomButton({ onClick, wide }: { onClick: () => void; wide: boolean }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label="Add a room"
      title="Add a room"
      style={{
        position: 'fixed', zIndex: 30, right: wide ? 28 : 18,
        bottom: wide ? 28 : 'calc(84px + env(safe-area-inset-bottom, 0px))',
        width: 56, height: 56, borderRadius: '50%', border: 'none', cursor: 'pointer',
        background: C.accent, color: '#16181f', display: 'flex', alignItems: 'center', justifyContent: 'center',
        boxShadow: '0 10px 28px rgba(0,0,0,0.45)',
      }}
    >
      <Plus size={26} strokeWidth={2.6} aria-hidden />
    </button>
  );
}

export function NewRoomSheet({ open, onClose, onCreated }: {
  open: boolean;
  onClose: () => void;
  onCreated: (room: Template) => void;
}) {
  const [name, setName] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => { if (open) { setName(''); setSaving(false); setError(''); } }, [open]);

  const create = async () => {
    if (!name.trim() || saving) return;
    setSaving(true); setError('');
    try {
      onCreated(await createTemplate(name.trim()));
    } catch (e) {
      setError(apiErrorMessage(e, 'Could not create the room'));
      setSaving(false);
    }
  };

  return (
    <Sheet
      open={open}
      onClose={onClose}
      title="New room"
      subtitle="Then add its lights, sensors and other controls."
      maxWidth={420}
      footer={
        <div style={{ display: 'flex', gap: 9 }}>
          <Button onClick={onClose}>Cancel</Button>
          <div style={{ flex: 1 }}>
            <Button kind="primary" full onClick={create} disabled={saving || !name.trim()}>{saving ? 'Creating…' : 'Create room'}</Button>
          </div>
        </div>
      }
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        <TextInput
          value={name}
          maxLength={60}
          placeholder="e.g. Living room"
          autoFocus
          onChange={e => setName(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter') create(); }}
        />
        {error && <Note tone="error">{error}</Note>}
      </div>
    </Sheet>
  );
}

export function DeleteRoomSheet({ room, onClose, onDeleted }: {
  room: Template | null;
  onClose: () => void;
  onDeleted: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => { if (room) { setBusy(false); setError(''); } }, [room]);

  const remove = async () => {
    if (!room) return;
    setBusy(true); setError('');
    try {
      await deleteTemplate(room.id);
      onDeleted();
    } catch (e) {
      setError(apiErrorMessage(e, 'Could not delete the room'));
      setBusy(false);
    }
  };

  return (
    <Sheet
      open={Boolean(room)}
      onClose={() => !busy && onClose()}
      title="Delete room?"
      maxWidth={400}
      footer={
        <div style={{ display: 'flex', gap: 9, justifyContent: 'flex-end' }}>
          <Button onClick={onClose} disabled={busy}>Cancel</Button>
          <Button kind="danger" onClick={remove} disabled={busy}>{busy ? 'Deleting…' : 'Delete'}</Button>
        </div>
      }
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10, fontSize: 13.5, color: C.body, lineHeight: 1.55 }}>
        <div>
          <strong style={{ color: C.text }}>{room?.name}</strong> and its controls will be removed. Its devices stay,
          unassigned. To keep it but not see it for now, hide it instead.
        </div>
        {error && <Note tone="error">{error}</Note>}
      </div>
    </Sheet>
  );
}

/** At the bottom of the home page, when any room is hidden. */
export function HiddenRoomsToggle({ count, showing, onToggle }: { count: number; showing: boolean; onToggle: () => void }) {
  if (count === 0) return null;
  return (
    <div style={{ display: 'flex', justifyContent: 'center', margin: '6px 0 90px' }}>
      <button
        type="button"
        onClick={onToggle}
        style={{
          background: 'transparent', border: `2px dashed ${C.border}`, borderRadius: 12, padding: '10px 16px',
          color: C.muted, fontSize: 13, fontWeight: 800, cursor: 'pointer', fontFamily: 'inherit',
        }}
      >
        {showing ? 'Hide hidden rooms' : `Show hidden rooms (${count})`}
      </button>
    </div>
  );
}

/** The home page's shape while it loads: a couple of rooms of placeholder tiles. */
export function HomeSkeleton({ wide }: { wide: boolean }) {
  const bar = (w: number, h: number) => (
    <div style={{ width: w, height: h, borderRadius: 6, background: '#1b1e26' }} />
  );
  return (
    <div className="nx-pulse" aria-busy aria-label="Loading your home">
      {[4, 2].map((tiles, room) => (
        <div key={room} style={{ marginBottom: wide ? 22 : 18 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 9, marginBottom: wide ? 12 : 10 }}>
            {bar(wide ? 120 : 96, 16)}
          </div>
          <div style={{
            display: 'grid', gap: wide ? 12 : 10,
            gridTemplateColumns: wide ? 'repeat(auto-fit, minmax(320px, 1fr))' : 'repeat(2, minmax(0, 1fr))',
          }}>
            <TileSkeletons count={wide ? Math.min(tiles, 2) : tiles} wide={wide} />
          </div>
        </div>
      ))}
    </div>
  );
}
