'use client';
// Room management on the home page, which replaced the separate Rooms page:
// the round "+" for a new room, the new-room and delete-room sheets, and the
// "Show hidden rooms" switch at the bottom.

import { useEffect, useState } from 'react';
import { Template, createTemplate, deleteTemplate } from '@/lib/api';
import { apiErrorMessage } from '../lib/apiError';
import { Button, C, Note, Sheet, TextInput } from './AutomationUI';
import { TileSkeletons, tileGrid } from './DraggableRoom';
import { FONT, T } from '../tokens';
import { AddFab } from './IconButton';

/** The round "+" in the bottom-right corner, above the phone tab bar. */
export function AddRoomButton({ onClick, wide }: { onClick: () => void; wide: boolean }) {
  return <AddFab label="Add a room" onClick={onClick} wide={wide} />;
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
export function HiddenRoomsToggle({ names, showing, onToggle }: { names: string[]; showing: boolean; onToggle: () => void }) {
  if (names.length === 0) return null;
  return (
    <button
      type="button"
      onClick={onToggle}
      style={{
        alignSelf: 'flex-start', display: 'flex', alignItems: 'center', gap: 10, padding: '12px 16px', borderRadius: 12,
        border: `1px solid ${T.border}`, background: 'transparent', color: T.text2, fontSize: 14, fontWeight: 500,
        cursor: 'pointer', fontFamily: 'inherit', textAlign: 'left',
      }}
    >
      <span style={{ fontFamily: FONT.mono, fontSize: 12, color: T.muted }}>{names.length}</span>
      <span>{showing ? 'Collapse hidden rooms' : `Show hidden · ${names.join(', ')}`}</span>
    </button>
  );
}

/** The home page's shape while it loads: a couple of rooms of placeholder tiles. */
export function HomeSkeleton({ wide }: { wide: boolean }) {
  const bar = (w: number, h: number) => (
    <div style={{ width: w, height: h, borderRadius: 6, background: T.surface }} />
  );
  return (
    <div className="nx-pulse" aria-busy aria-label="Loading your home" style={{ display: 'flex', flexDirection: 'column', gap: wide ? 36 : 28 }}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        {bar(wide ? 340 : 240, wide ? 40 : 30)}
        {bar(wide ? 300 : 220, 14)}
      </div>
      {[4, 2].map((tiles, room) => (
        <div key={room} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          {bar(wide ? 140 : 110, 22)}
          <div style={tileGrid(wide)}>
            <TileSkeletons count={tiles} />
          </div>
        </div>
      ))}
    </div>
  );
}
