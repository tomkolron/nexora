'use client';

// "Wall panel" on the device page: turns a CrowPanel running the panel image
// into the home's wall panel, and picks the (up to 8) rooms it shows, in order.
// Hidden for people who can't manage the home (the API refuses them).

import { useEffect, useState, type CSSProperties } from 'react';
import { Template, getPanel, removePanel, setPanel } from '@/lib/api';
import { apiErrorMessage } from '../lib/apiError';
import { posixTimezone } from '../lib/startup';

const MAX_ROOMS = 8;

const card: CSSProperties = {
  background: '#1c1b21', border: '1px solid #2d2c33', borderRadius: 14, padding: '16px 18px',
};
const sectionLabel: CSSProperties = {
  fontSize: 11, fontWeight: 600, letterSpacing: '0.06em', color: '#6a6775', margin: 0,
};

export default function WallPanelCard({ deviceId, rooms }: { deviceId: string; rooms: Template[] }) {
  const [state, setState] = useState<{ panel: boolean; rooms: string[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let live = true;
    getPanel(deviceId).then(s => { if (live) setState(s); }).catch(() => { if (live) setState(null); });
    return () => { live = false; };
  }, [deviceId]);

  if (!state) return null;

  const save = async (panel: boolean, chosen: string[]) => {
    setBusy(true); setError('');
    try {
      if (panel) setState(await setPanel(deviceId, chosen, posixTimezone()));
      else { await removePanel(deviceId); setState({ panel: false, rooms: [] }); }
    } catch (e) {
      setError(apiErrorMessage(e, 'Could not save'));
    } finally {
      setBusy(false);
    }
  };

  const toggleRoom = (id: string) => {
    const has = state.rooms.includes(id);
    if (!has && state.rooms.length >= MAX_ROOMS) return;
    save(true, has ? state.rooms.filter(r => r !== id) : [...state.rooms, id]);
  };

  return (
    <div style={card}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
        <p style={sectionLabel}>WALL PANEL</p>
        <button
          role="switch" aria-checked={state.panel} disabled={busy}
          onClick={() => save(!state.panel, state.rooms)}
          style={{
            width: 44, height: 26, borderRadius: 999, border: 'none', cursor: 'pointer', padding: 3,
            background: state.panel ? '#b197fc' : '#34333b', opacity: busy ? 0.6 : 1,
            display: 'flex', justifyContent: state.panel ? 'flex-end' : 'flex-start',
          }}
        >
          <span style={{ width: 20, height: 20, borderRadius: '50%', background: state.panel ? '#16141c' : '#938f9e' }} />
        </button>
      </div>
      <div style={{ color: '#938f9e', fontSize: 13, lineHeight: 1.5, marginTop: 8 }}>
        {state.panel
          ? 'This device shows your home-screen commands and the rooms below, in the order picked, and can switch their devices.'
          : `Turn on for a Nexora wall panel: it then shows your home-screen commands and up to ${MAX_ROOMS} rooms.`}
      </div>
      {state.panel && (
        <div style={{ marginTop: 12 }}>
          <div style={{ fontSize: 12, fontWeight: 600, color: '#938f9e', marginBottom: 8 }}>
            Rooms on the panel · {state.rooms.length ? `${state.rooms.length}/${MAX_ROOMS}` : `the first ${MAX_ROOMS}`}
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
            {rooms.map(r => {
              const idx = state.rooms.indexOf(r.id);
              const on = idx >= 0;
              const full = !on && state.rooms.length >= MAX_ROOMS;
              return (
                <button
                  key={r.id} onClick={() => toggleRoom(r.id)} disabled={busy || full}
                  style={{
                    padding: '8px 12px', borderRadius: 10, fontSize: 13, fontWeight: 600, fontFamily: 'inherit',
                    cursor: full ? 'default' : 'pointer', opacity: full ? 0.45 : 1,
                    background: on ? 'rgba(177,151,252,.13)' : '#25242b',
                    border: `1px solid ${on ? '#b197fc' : '#2d2c33'}`, color: on ? '#e6e4ec' : '#c4c1cc',
                  }}
                >
                  {on ? `${idx + 1}. ` : ''}{r.name}
                </button>
              );
            })}
          </div>
        </div>
      )}
      {error && <div style={{ color: '#f08a7a', fontSize: 13, marginTop: 10 }}>{error}</div>}
    </div>
  );
}
