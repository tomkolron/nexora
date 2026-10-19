'use client';
// People & presence: whose phones count, which Nexora device watches the
// Wi-Fi for them, and how long a phone may go quiet before it counts as gone.

import { useEffect, useState } from 'react';
import { ManagedDevice } from '@/lib/api';
import {
  apiError, AutomationSettings, createPerson, deletePerson, listNeighbors, Neighbor,
  normalizeMac, Person, saveAutomationSettings, updatePerson,
} from '../lib/automations';
import { Button, C, Choice, Label, Note, Sheet, TextInput } from './AutomationUI';

function ago(at: string | null, now = new Date()): string {
  if (!at) return 'never';
  const mins = Math.round((now.getTime() - new Date(at).getTime()) / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins} min ago`;
  const h = Math.round(mins / 60);
  if (h < 48) return `${h} h ago`;
  return `${Math.round(h / 24)} days ago`;
}

function PersonSheet({ open, editing, people, onClose, onSaved }: {
  open: boolean;
  editing: Person | null;
  people: Person[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const [name, setName] = useState('');
  const [mac, setMac] = useState('');
  const [neighbors, setNeighbors] = useState<Neighbor[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setName(editing?.name ?? '');
    setMac(editing?.mac ?? '');
    setError(null);
    setSaving(false);
    setNeighbors(null);
    listNeighbors().then(setNeighbors).catch(() => setNeighbors([]));
  }, [open, editing]);

  const normalized = normalizeMac(mac);
  const taken = new Set(people.filter(p => p.id !== editing?.id).map(p => p.mac));
  const candidates = (neighbors ?? []).filter(n => !taken.has(n.mac));

  const save = async () => {
    if (!name.trim()) { setError('Give this phone a name, like "Tom".'); return; }
    if (!normalized) { setError('That doesn’t look like a MAC address — it should look like aa:bb:cc:dd:ee:ff.'); return; }
    setSaving(true);
    try {
      if (editing) await updatePerson(editing.id, name.trim(), normalized);
      else await createPerson(name.trim(), normalized);
      onSaved();
    } catch (e) {
      setError(apiError(e));
      setSaving(false);
    }
  };

  return (
    <Sheet
      open={open}
      onClose={onClose}
      title={editing ? `Edit ${editing.name}` : 'Add a phone'}
      subtitle="When this phone joins your home Wi-Fi, Nexora counts its owner as home."
      footer={
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {error && <Note tone="error">{error}</Note>}
          <div style={{ display: 'flex', gap: 9 }}>
            <Button onClick={onClose}>Cancel</Button>
            <div style={{ flex: 1 }}>
              <Button kind="primary" full onClick={save} disabled={saving}>{saving ? 'Saving…' : 'Save'}</Button>
            </div>
          </div>
        </div>
      }
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <Label>WHOSE PHONE</Label>
          <TextInput value={name} maxLength={40} placeholder="Tom" onChange={e => setName(e.target.value)} />
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <Label>PICK IT FROM DEVICES ON YOUR WI-FI</Label>
          {neighbors === null ? (
            <div style={{ fontSize: 13, color: C.faint }}>Looking…</div>
          ) : candidates.length === 0 ? (
            <Note>Nothing seen in the last 30 minutes. Check that a Wi-Fi watcher is picked (People tab) and online, or type the address.</Note>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6, maxHeight: 220, overflowY: 'auto' }}>
              {candidates.map(n => {
                const sel = normalized === n.mac;
                return (
                  <button key={n.mac} type="button" onClick={() => setMac(n.mac)} style={{
                    display: 'flex', alignItems: 'center', gap: 10, textAlign: 'left', padding: '9px 12px',
                    borderRadius: 11, border: `2px solid ${sel ? C.accent : C.border}`,
                    background: sel ? 'rgba(167,139,250,0.12)' : C.raised, cursor: 'pointer', fontFamily: 'inherit',
                  }}>
                    <span style={{ flex: 1, minWidth: 0 }}>
                      <span style={{ display: 'block', fontSize: 14, fontWeight: 700, color: C.text, fontFamily: 'ui-monospace, monospace' }}>{n.mac}</span>
                      <span style={{ display: 'block', fontSize: 12, color: C.muted, marginTop: 2 }}>
                        {n.ip || 'no IP'} · seen {ago(n.last_seen_at)}
                      </span>
                    </span>
                    {n.private && (
                      <span style={{ fontSize: 11, fontWeight: 800, color: C.accent, background: 'rgba(167,139,250,0.12)', borderRadius: 999, padding: '3px 8px', flexShrink: 0 }}>
                        likely a phone
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          )}
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <Label>…OR TYPE THE WI-FI ADDRESS</Label>
          <TextInput
            value={mac}
            placeholder="aa:bb:cc:dd:ee:ff"
            onChange={e => setMac(e.target.value)}
            style={{ fontFamily: 'ui-monospace, monospace', borderColor: mac && !normalized ? C.off : undefined }}
          />
        </div>
        <Note>
          <strong style={{ color: C.body }}>Which address?</strong> Phones use a different “private” address on each
          Wi-Fi network. Use the one shown for <em>your home network</em>: on iPhone, Settings → Wi-Fi → ⓘ next to
          your network → Wi-Fi Address; on Android, Settings → Wi-Fi → your network → Advanced / Device MAC. Keep
          “private address” on — it stays the same for this network — but if you choose “rotating” or reset network
          settings, register the phone again.
        </Note>
      </div>
    </Sheet>
  );
}

export default function PresencePanel({ people, settings, devices, onChanged }: {
  people: Person[];
  settings: AutomationSettings | null;
  /** ESP32 devices that can act as the LAN scanner. */
  devices: ManagedDevice[];
  onChanged: () => void;
}) {
  const [sheet, setSheet] = useState<{ open: boolean; editing: Person | null }>({ open: false, editing: null });
  const [error, setError] = useState<string | null>(null);
  const now = new Date();

  const scanners = settings?.scanner_device_ids ?? [];
  const lastScan = settings?.last_scan_at ?? null;
  const scanning = lastScan !== null && now.getTime() - new Date(lastScan).getTime() < 5 * 60000;

  const saveSettings = async (patch: Partial<AutomationSettings>) => {
    setError(null);
    try {
      await saveAutomationSettings(patch);
      onChanged();
    } catch (e) {
      setError(apiError(e));
    }
  };

  const toggleScanner = (id: string) =>
    saveSettings({ scanner_device_ids: scanners.includes(id) ? scanners.filter(s => s !== id) : [...scanners, id] });

  const remove = async (p: Person) => {
    if (!window.confirm(`Remove ${p.name}'s phone? Rules for ${p.name} will stop running.`)) return;
    try {
      await deletePerson(p.id);
      onChanged();
    } catch (e) {
      setError(apiError(e));
    }
  };

  const card: React.CSSProperties = { background: C.card, border: `2px solid ${C.border}`, borderRadius: 16, padding: 16 };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      {error && <Note tone="error">{error}</Note>}

      <div style={card}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 12 }}>
          <div style={{ flex: 1 }}>
            <div style={{ fontSize: 16, fontWeight: 800, color: C.text }}>People</div>
            <div style={{ fontSize: 13, color: C.muted, marginTop: 3 }}>Phones whose arrival and departure can trigger automations.</div>
          </div>
          <Button kind="primary" small onClick={() => setSheet({ open: true, editing: null })}>+ Add phone</Button>
        </div>
        {people.length === 0 ? (
          <Note>No phones yet. Add one to use “When someone arrives / leaves” rules.</Note>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {people.map(p => (
              <div key={p.id} style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '10px 12px', borderRadius: 12, background: C.raised, border: `2px solid ${C.border}` }}>
                <span style={{ width: 10, height: 10, borderRadius: 999, flexShrink: 0, background: p.is_home ? C.on : '#4a505c' }} />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: 14, fontWeight: 800, color: C.text }}>
                    {p.name} <span style={{ fontSize: 12, fontWeight: 700, color: p.is_home ? C.on : C.faint }}>{p.is_home ? 'Home' : 'Away'}</span>
                  </div>
                  <div style={{ fontSize: 12, color: C.muted, marginTop: 2, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    <span style={{ fontFamily: 'ui-monospace, monospace' }}>{p.mac}</span> · last seen {ago(p.last_seen_at, now)}
                  </div>
                </div>
                <Button small onClick={() => setSheet({ open: true, editing: p })}>Edit</Button>
                <Button small kind="danger" onClick={() => remove(p)}>Remove</Button>
              </div>
            ))}
          </div>
        )}
      </div>

      <div style={card}>
        <div style={{ fontSize: 16, fontWeight: 800, color: C.text }}>Wi-Fi watcher</div>
        <div style={{ fontSize: 13, color: C.muted, margin: '3px 0 12px', lineHeight: 1.5 }}>
          Nexora runs in the cloud and can’t see your home network, so one of your Nexora devices checks which
          phones are on the Wi-Fi about once a minute. Pick one that stays powered on (needs current firmware).
        </div>
        {devices.length === 0 ? (
          <Note>Add a Nexora device first — it does the checking.</Note>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {devices.map(d => {
              const sel = scanners.includes(d.id);
              return (
                <label key={d.id} style={{
                  display: 'flex', alignItems: 'center', gap: 10, padding: '9px 12px', borderRadius: 11, cursor: 'pointer',
                  border: `2px solid ${sel ? C.accent : C.border}`, background: sel ? 'rgba(167,139,250,0.10)' : C.raised,
                }}>
                  <input type="checkbox" checked={sel} onChange={() => toggleScanner(d.id)} style={{ accentColor: C.accent, width: 16, height: 16 }} />
                  <span style={{ fontSize: 14, fontWeight: 700, color: C.text }}>{d.name}</span>
                </label>
              );
            })}
          </div>
        )}
        <div style={{ marginTop: 10, fontSize: 13, fontWeight: 700, color: scanning ? C.on : scanners.length ? C.warn : C.faint }}>
          {scanning
            ? `Watching — last check ${ago(lastScan, now)}`
            : scanners.length
              ? `Waiting for the first check${lastScan ? ` (last one ${ago(lastScan, now)})` : ''}. Is the device online and updated?`
              : 'No device is watching yet.'}
        </div>
      </div>

      <div style={card}>
        <div style={{ fontSize: 16, fontWeight: 800, color: C.text }}>Leaving delay</div>
        <div style={{ fontSize: 13, color: C.muted, margin: '3px 0 12px', lineHeight: 1.5 }}>
          Phones switch Wi-Fi off for a while to save battery. Someone only counts as gone after their phone has
          been missing this long — longer means fewer false “left” events, but slower leave rules.
        </div>
        <Choice<string>
          size="sm"
          value={String(settings?.away_after_minutes ?? 10)}
          onChange={v => saveSettings({ away_after_minutes: Number(v) })}
          options={['5', '10', '15', '30'].map(m => ({ value: m, label: `${m} min` }))}
        />
      </div>

      <PersonSheet
        open={sheet.open}
        editing={sheet.editing}
        people={people}
        onClose={() => setSheet({ open: false, editing: null })}
        onSaved={() => { setSheet({ open: false, editing: null }); onChanged(); }}
      />
    </div>
  );
}
