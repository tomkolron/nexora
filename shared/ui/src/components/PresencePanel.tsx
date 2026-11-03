'use client';
// People & presence: whose phones count, which Nexora device watches the
// Wi-Fi for them, and how long a phone may go quiet before it counts as gone.
//
// Adding a phone is one tap from the app on that phone: the app knows its own
// IP on the Wi-Fi, the watcher knows which address answered at that IP. Phones
// use a private MAC per network (and may rotate it), so the app also
// re-learns its address whenever it's opened at home (see AppPresenceSync).

import { useEffect, useRef, useState } from 'react';
import NextLink from 'next/link';
import { ManagedDevice, buildFirmware } from '@/lib/api';
import { localLanIp } from '@/lib/lanIp';
import {
  apiError, AutomationSettings, createPerson, deletePerson, getAutomationSettings, listNeighbors, locateIp,
  Neighbor, normalizeMac, Person, saveAutomationSettings, setThisPhonePerson, thisDeviceWord, thisPhonePerson, updatePerson,
  watcherState,
} from '../lib/automations';
import { Button, C, Choice, Label, Note, Sheet, TextInput } from './AutomationUI';
import { AddFab, Advanced, EditIcon, IconButton, TrashIcon } from './IconButton';
import type { HomeMember } from '../lib/people';
import { confirmAction } from './ConfirmDialog';

function ago(at: string | null, now = new Date()): string {
  if (!at) return 'never';
  const mins = Math.round((now.getTime() - new Date(at).getTime()) / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins} min ago`;
  const h = Math.round(mins / 60);
  if (h < 48) return `${h} h ago`;
  return `${Math.round(h / 24)} days ago`;
}

const LOCATE_EVERY_MS = 3000;
const LOCATE_FOR_MS = 30_000;

type Locate = { phase: 'idle' | 'looking' | 'found' | 'missing'; ip?: string };

function PersonSheet({ open, editing, people, members, onlyMine, onClose, onSaved }: {
  open: boolean;
  editing: Person | null;
  people: Person[];
  /** Everyone in a shared home, to say whose phone this is. Empty otherwise. */
  members: HomeMember[];
  /** A member (not the owner or an admin) only adds their own phone: always linked to them. */
  onlyMine?: string;
  onClose: () => void;
  onSaved: (p: { firstPerson: boolean }) => void;
}) {
  const [name, setName] = useState('');
  const [member, setMember] = useState('');
  const [mac, setMac] = useState('');
  const [neighbors, setNeighbors] = useState<Neighbor[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  // null: still checking; '' : not on a home Wi-Fi / not the app.
  const [ownIp, setOwnIp] = useState<string | null>(null);
  const [locate, setLocate] = useState<Locate>({ phase: 'idle' });
  const [remember, setRemember] = useState(true);
  const here = thisDeviceWord();
  // Each lookup's own token: a lookup left running from a sheet that was
  // closed (and maybe reopened for someone else) must not write into it.
  const run = useRef(0);

  useEffect(() => {
    if (!open) return;
    run.current++;
    setName(editing?.name ?? '');
    setMember(onlyMine ?? editing?.member_user_id ?? '');
    setMac(editing?.mac ?? '');
    setError(null);
    setSaving(false);
    setNeighbors(null);
    setLocate({ phase: 'idle' });
    setRemember(!editing || thisPhonePerson() === editing.id);
    setOwnIp(null);
    localLanIp().then(ip => setOwnIp(ip ?? ''));
    listNeighbors().then(setNeighbors).catch(() => setNeighbors([]));
    return () => { run.current++; };
  }, [open, editing]);

  const normalized = normalizeMac(mac);
  const taken = new Set(people.filter(p => p.id !== editing?.id).map(p => p.mac));
  const candidates = (neighbors ?? []).filter(n => !taken.has(n.mac));

  // Ask the watchers who is at our IP, every few seconds until they answer.
  const useThisPhone = async () => {
    const ip = ownIp || (await localLanIp());
    if (!ip) { setOwnIp(''); return; }
    const me = ++run.current;
    const live = () => run.current === me;
    setLocate({ phase: 'looking', ip });
    setError(null);
    const until = Date.now() + LOCATE_FOR_MS;
    while (live() && Date.now() < until) {
      try {
        const r = await locateIp(ip);
        if (!live()) return;
        if (r.mac) {
          if (taken.has(r.mac)) {
            setError(`This ${here} is already registered for someone else.`);
            setLocate({ phase: 'idle' });
            return;
          }
          setMac(r.mac);
          setLocate({ phase: 'found', ip });
          return;
        }
      } catch (e) {
        if (!live()) return;
        setError(apiError(e));
        setLocate({ phase: 'idle' });
        return;
      }
      await new Promise(res => setTimeout(res, LOCATE_EVERY_MS));
    }
    if (live()) setLocate({ phase: 'missing', ip });
  };

  const save = async () => {
    if (!name.trim()) { setError('Give it a name, like "Tom".'); return; }
    if (!normalized) { setError(`Find this ${here} first, or type its Wi-Fi address (aa:bb:cc:dd:ee:ff).`); return; }
    setSaving(true);
    try {
      let id = editing?.id;
      if (editing) await updatePerson(editing.id, name.trim(), normalized, member || null);
      else id = (await createPerson(name.trim(), normalized, member || null)).id;
      const fromHere = locate.phase === 'found';
      if (id && fromHere && remember) setThisPhonePerson(id);
      else if (id && !remember && thisPhonePerson() === id) setThisPhonePerson(null);
      onSaved({ firstPerson: !editing && people.length === 0 });
    } catch (e) {
      setError(apiError(e));
      setSaving(false);
    }
  };

  const inApp = ownIp !== null && ownIp !== '';
  const found = locate.phase === 'found';

  return (
    <Sheet
      open={open}
      onClose={onClose}
      title={editing ? `Edit ${editing.name}` : 'Add a phone'}
      subtitle="When their phone joins your home Wi-Fi, Nexora counts them as home."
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
          <Label>Whose phone</Label>
          <TextInput value={name} maxLength={40} placeholder="Tom" onChange={e => setName(e.target.value)} />
        </div>

        {members.length > 1 && !onlyMine && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <Label>Who is this in your home?</Label>
            <select
              value={member}
              onChange={e => {
                const id = e.target.value;
                setMember(id);
                const m = members.find(x => x.user_id === id);
                if (m && !name.trim()) setName(m.name.split(' ')[0] ?? m.name);
              }}
              style={{
                padding: '11px 12px', borderRadius: 12, border: `1px solid ${C.border}`, background: C.raised,
                color: C.text, fontSize: 14, fontFamily: 'inherit',
              }}
            >
              <option value="">Not linked to anyone</option>
              {members.map(m => <option key={m.user_id} value={m.user_id}>{m.name || m.email}</option>)}
            </select>
          </div>
        )}

        {ownIp === null ? null : inApp ? (
          <div style={{
            display: 'flex', flexDirection: 'column', gap: 10, padding: 14, borderRadius: 14,
            border: `1px solid ${found ? `${C.on}88` : C.border}`, background: found ? 'rgba(124,207,154,0.07)' : C.raised,
          }}>
            {found ? (
              <>
                <div style={{ fontSize: 14, fontWeight: 600, color: C.on }}>✓ Found this {here}</div>
                <div style={{ fontSize: 13, color: C.body }}>
                  Wi-Fi address <span style={{ fontFamily: 'ui-monospace, monospace', color: C.text }}>{mac}</span> at {locate.ip}.
                </div>
                <label style={{ display: 'flex', alignItems: 'flex-start', gap: 9, fontSize: 13, color: C.body, cursor: 'pointer', lineHeight: 1.45 }}>
                  <input type="checkbox" checked={remember} onChange={e => setRemember(e.target.checked)} style={{ accentColor: C.accent, width: 16, height: 16, marginTop: 2 }} />
                  <span>Keep it up to date from this {here}: if it switches to a new private address, the app notices the next time it&apos;s opened at home.</span>
                </label>
              </>
            ) : (
              <>
                <div style={{ fontSize: 14, fontWeight: 600, color: C.text }}>Is it this {here}?</div>
                <div style={{ fontSize: 13, color: C.muted, lineHeight: 1.45 }}>
                  Nexora asks your Wi-Fi watcher which address this {here} ({ownIp}) uses. Keep it on the home Wi-Fi.
                </div>
                <Button kind="primary" full onClick={useThisPhone} disabled={locate.phase === 'looking'}>
                  {locate.phase === 'looking' ? `Looking for this ${here}…` : `Use this ${here}`}
                </Button>
                {locate.phase === 'missing' && (
                  <Note tone="warn">
                    The watcher hasn&apos;t seen this {here} yet. Check that a watcher is picked below, online and up to date, then try again.
                  </Note>
                )}
              </>
            )}
          </div>
        ) : !editing && (
          <Note>
            Quickest: open the Nexora app on that phone while it&apos;s on your home Wi-Fi, and add it there with one tap.
          </Note>
        )}

        <Advanced
          title={inApp ? 'Another phone, or type the address' : 'Pick it or type the address'}
          summary={!found && normalized ? normalized : undefined}
          defaultOpen={!inApp && ownIp !== null}
        >
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <Label>Devices seen on your Wi-Fi</Label>
            {neighbors === null ? (
              <div style={{ fontSize: 13, color: C.faint }}>Looking…</div>
            ) : candidates.length === 0 ? (
              <Note>Nothing seen in the last 30 minutes. Check that a Wi-Fi watcher is picked and online, or type the address.</Note>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6, maxHeight: 220, overflowY: 'auto' }}>
                {candidates.map(n => {
                  const sel = normalized === n.mac;
                  return (
                    <button key={n.mac} type="button" onClick={() => { setMac(n.mac); setLocate({ phase: 'idle' }); }} style={{
                      display: 'flex', alignItems: 'center', gap: 10, textAlign: 'left', padding: '9px 12px',
                      borderRadius: 11, border: `1px solid ${sel ? C.accent : C.border}`,
                      background: sel ? 'rgba(177,151,252,0.12)' : C.raised, cursor: 'pointer', fontFamily: 'inherit',
                    }}>
                      <span style={{ flex: 1, minWidth: 0 }}>
                        <span style={{ display: 'block', fontSize: 14, fontWeight: 600, color: C.text, fontFamily: 'ui-monospace, monospace' }}>{n.mac}</span>
                        <span style={{ display: 'block', fontSize: 12, color: C.muted, marginTop: 2 }}>
                          {n.ip || 'no IP'} · seen {ago(n.last_seen_at)}
                        </span>
                      </span>
                      {n.private && (
                        <span style={{ fontSize: 11, fontWeight: 600, color: C.accent, background: 'rgba(177,151,252,0.12)', borderRadius: 999, padding: '3px 8px', flexShrink: 0 }}>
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
            <Label>Wi-Fi address</Label>
            <TextInput
              value={mac}
              placeholder="aa:bb:cc:dd:ee:ff"
              onChange={e => { setMac(e.target.value); setLocate({ phase: 'idle' }); }}
              style={{ fontFamily: 'ui-monospace, monospace', borderColor: mac && !normalized ? C.off : undefined }}
            />
          </div>
          <Note>
            <strong style={{ color: C.body }}>Which address?</strong> Phones use a different “private” address on each
            Wi-Fi network. Use the one shown for <em>your home network</em>: on iPhone, Settings → Wi-Fi → ⓘ next to
            your network → Wi-Fi Address; on Android, Settings → Wi-Fi → your network → Advanced / Device MAC.
          </Note>
        </Advanced>
      </div>
    </Sheet>
  );
}

/** Asks before building and installing firmware on watchers that can't watch yet. */
function UpdateWatchersSheet({ devices, onClose }: { devices: ManagedDevice[]; onClose: () => void }) {
  const [started, setStarted] = useState<Record<string, 'starting' | 'started' | string>>({});
  const open = devices.length > 0;
  useEffect(() => { if (open) setStarted({}); }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  const updateAll = async () => {
    for (const d of devices) {
      setStarted(s => ({ ...s, [d.id]: 'starting' }));
      try {
        await buildFirmware(d.id, { deploy: true });
        setStarted(s => ({ ...s, [d.id]: 'started' }));
      } catch (e) {
        setStarted(s => ({ ...s, [d.id]: apiError(e) }));
      }
    }
  };
  const anyStarted = Object.keys(started).length > 0;
  const names = devices.map(d => d.name).join(', ');

  return (
    <Sheet
      open={open}
      onClose={onClose}
      title="Update the Wi-Fi watcher?"
      subtitle={`${names} ${devices.length === 1 ? "isn't" : "aren't"} reporting yet. ${devices.length === 1 ? 'Its' : 'Their'} firmware probably predates Wi-Fi watching.`}
      maxWidth={460}
      footer={
        <div style={{ display: 'flex', gap: 9 }}>
          <Button onClick={onClose}>{anyStarted ? 'Close' : 'Not now'}</Button>
          {!anyStarted && (
            <div style={{ flex: 1 }}>
              <Button kind="primary" full onClick={updateAll}>Build &amp; update</Button>
            </div>
          )}
        </div>
      }
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10, fontSize: 13.5, color: C.body, lineHeight: 1.5 }}>
        {!anyStarted ? (
          <>
            <div>
              Nexora builds the current firmware for {devices.length === 1 ? 'it' : 'them'} and installs it over the
              air. That takes a few minutes and the device restarts once; its lights come back as they were.
            </div>
            <div style={{ color: C.muted }}>Nothing is installed until you approve it here.</div>
          </>
        ) : (
          <>
            {devices.map(d => {
              const st = started[d.id];
              return (
                <div key={d.id} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '9px 12px', borderRadius: 11, background: C.raised, border: `1px solid ${C.border}` }}>
                  <span style={{ flex: 1, minWidth: 0, fontWeight: 600, color: C.text }}>{d.name}</span>
                  {st === 'starting' ? <span style={{ color: C.muted }}>Starting…</span>
                    : st === 'started' ? (
                      <NextLink href={`/devices/view?id=${d.id}&tab=code`} style={{ color: C.accent, fontWeight: 600, textDecoration: 'none' }}>Follow progress →</NextLink>
                    ) : <span style={{ color: C.off }}>{st}</span>}
                </div>
              );
            })}
            <Note>You can leave this page: the build runs on the server and the device installs it on its own.</Note>
          </>
        )}
      </div>
    </Sheet>
  );
}

export default function PresencePanel({ people, settings, devices, onChanged, fabWide = false, canEdit = true, canConfigure = true, members = [], onlyMine }: {
  people: Person[];
  settings: AutomationSettings | null;
  /** ESP32 devices that can act as the LAN scanner. */
  devices: ManagedDevice[];
  onChanged: () => void;
  /** Where the page's "+" sits: above the phone tab bar unless wide. */
  fabWide?: boolean;
  /** Add, edit and remove phones (not guests of a shared home). */
  canEdit?: boolean;
  /** Watchers and the leaving delay (the home's owner and admins). */
  canConfigure?: boolean;
  /** Everyone in a shared home, to link phones to people. */
  members?: HomeMember[];
  /** Set to a member's user id: they add, change and remove only their own
   *  phone (others' phones drive the owner's arrival rules). */
  onlyMine?: string;
}) {
  const [sheet, setSheet] = useState<{ open: boolean; editing: Person | null }>({ open: false, editing: null });
  const [error, setError] = useState<string | null>(null);
  const [prompt, setPrompt] = useState<ManagedDevice[]>([]);
  const [, setTick] = useState(0);
  const checkTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const now = new Date();
  const mine = thisPhonePerson();
  const here = thisDeviceWord();

  useEffect(() => {
    const t = setInterval(() => setTick(n => n + 1), 30_000);
    return () => { clearInterval(t); if (checkTimer.current) clearTimeout(checkTimer.current); };
  }, []);

  const scanners = settings?.scanner_device_ids ?? [];
  const lastScan = settings?.last_scan_at ?? null;
  const scanning = lastScan !== null && now.getTime() - new Date(lastScan).getTime() < 5 * 60000;

  // Watchers that have never reported, as far as the server knows right now.
  const silentWatchers = async (): Promise<ManagedDevice[]> => {
    const fresh = await getAutomationSettings().catch(() => settings);
    return devices.filter(d => (fresh?.scanner_device_ids ?? []).includes(d.id) && watcherState(fresh, d.id).state === 'silent');
  };
  // A watcher with current firmware answers within seconds of being picked,
  // so wait a little before concluding it needs an update.
  const checkWatchersSoon = (delayMs: number) => {
    if (checkTimer.current) clearTimeout(checkTimer.current);
    checkTimer.current = setTimeout(async () => {
      const silent = await silentWatchers();
      onChanged();
      if (silent.length) setPrompt(silent);
    }, delayMs);
  };

  const saveSettings = async (patch: Partial<AutomationSettings>) => {
    setError(null);
    try {
      await saveAutomationSettings(patch);
      onChanged();
      return true;
    } catch (e) {
      setError(apiError(e));
      return false;
    }
  };

  const toggleScanner = async (id: string) => {
    const adding = !scanners.includes(id);
    const ok = await saveSettings({ scanner_device_ids: adding ? [...scanners, id] : scanners.filter(s => s !== id) });
    if (ok && adding && watcherState(settings, id).state === 'silent') checkWatchersSoon(15_000);
  };

  const remove = async (p: Person) => {
    if (!(await confirmAction({
      title: `Remove ${p.name}’s phone?`,
      message: `Rules for ${p.name} will stop running.`,
      confirmLabel: 'Remove',
    }))) return;
    try {
      await deletePerson(p.id);
      if (thisPhonePerson() === p.id) setThisPhonePerson(null);
      onChanged();
    } catch (e) {
      setError(apiError(e));
    }
  };

  const card: React.CSSProperties = { background: C.card, border: `1px solid ${C.border}`, borderRadius: 16, padding: 16 };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      {error && <Note tone="error">{error}</Note>}
      {canEdit && <AddFab label="Add phone" onClick={() => setSheet({ open: true, editing: null })} wide={fabWide} />}

      <div style={card}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 12 }}>
          <div style={{ flex: 1 }}>
            <div style={{ fontSize: 16, fontWeight: 600, color: C.text }}>People</div>
            <div style={{ fontSize: 13, color: C.muted, marginTop: 3 }}>Phones whose arrival and departure can trigger automations.</div>
          </div>
        </div>
        {people.length === 0 ? (
          <Note>No phones yet. Tap + to add one and use “When someone arrives / leaves” rules.</Note>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {people.map(p => (
              <div key={p.id} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '10px 12px', borderRadius: 12, background: C.raised, border: `1px solid ${C.border}` }}>
                <span style={{ width: 10, height: 10, borderRadius: 999, flexShrink: 0, background: p.is_home ? C.on : '#4a505c' }} />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: 14, fontWeight: 600, color: C.text }}>
                    {p.name} <span style={{ fontSize: 12, fontWeight: 600, color: p.is_home ? C.on : C.faint }}>{p.is_home ? 'Home' : 'Away'}</span>
                    {mine === p.id && <span style={{ fontSize: 11, fontWeight: 600, color: C.accent, marginLeft: 6 }}>this {here}</span>}
                    {p.member_user_id && members.some(m => m.user_id === p.member_user_id) && (
                      <span style={{ fontSize: 11, fontWeight: 600, color: C.muted, marginLeft: 6 }}>
                        · {members.find(m => m.user_id === p.member_user_id)!.name}
                      </span>
                    )}
                  </div>
                  <div style={{ fontSize: 12, color: C.muted, marginTop: 2, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    <span style={{ fontFamily: 'ui-monospace, monospace' }}>{p.mac}</span> · last seen {ago(p.last_seen_at, now)}
                  </div>
                </div>
                {canEdit && (!onlyMine || p.member_user_id === onlyMine) && (
                  <>
                    <IconButton icon={EditIcon} label={`Edit ${p.name}`} onClick={() => setSheet({ open: true, editing: p })} />
                    <IconButton icon={TrashIcon} label={`Remove ${p.name}'s phone`} tone="danger" onClick={() => remove(p)} />
                  </>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      {canConfigure && (<>
      <div style={card}>
        <div style={{ fontSize: 16, fontWeight: 600, color: C.text }}>Wi-Fi watcher</div>
        <div style={{ fontSize: 13, color: C.muted, margin: '3px 0 12px', lineHeight: 1.5 }}>
          Nexora runs in the cloud and can’t see your home network, so one of your Nexora devices watches which
          phones are on the Wi-Fi. Pick one that stays powered on.
        </div>
        {devices.length === 0 ? (
          <Note>Add a Nexora device first — it does the watching.</Note>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {devices.map(d => {
              const sel = scanners.includes(d.id);
              const w = watcherState(settings, d.id, now.getTime());
              return (
                <div key={d.id} style={{
                  display: 'flex', flexDirection: 'column', gap: 6, padding: '9px 12px', borderRadius: 11,
                  border: `1px solid ${sel ? C.accent : C.border}`, background: sel ? 'rgba(177,151,252,0.10)' : C.raised,
                }}>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 10, cursor: 'pointer' }}>
                    <input type="checkbox" checked={sel} onChange={() => toggleScanner(d.id)} style={{ accentColor: C.accent, width: 16, height: 16 }} />
                    <span style={{ flex: 1, minWidth: 0, fontSize: 14, fontWeight: 600, color: C.text }}>{d.name}</span>
                    {sel && (
                      <span style={{
                        fontSize: 11, fontWeight: 600, borderRadius: 999, padding: '3px 9px', flexShrink: 0,
                        color: w.state === 'working' ? C.on : C.warn,
                        background: w.state === 'working' ? 'rgba(124,207,154,0.12)' : 'rgba(245,193,68,0.12)',
                      }}>
                        {w.state === 'working' ? 'Watching' : w.state === 'stale' ? 'Quiet' : 'Pending'}
                      </span>
                    )}
                  </label>
                  {sel && w.state !== 'working' && (
                    <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', paddingLeft: 26 }}>
                      <span style={{ flex: 1, minWidth: 180, fontSize: 12.5, color: C.muted, lineHeight: 1.45 }}>
                        {w.state === 'stale'
                          ? `Last check ${ago(w.at, now)}. Is it powered on and online?`
                          : 'Not reporting yet. Its firmware probably needs an update to watch the Wi-Fi.'}
                      </span>
                      {w.state === 'silent' && <Button small onClick={() => setPrompt([d])}>Update firmware…</Button>}
                    </div>
                  )}
                  {sel && w.state === 'working' && (
                    <span style={{ fontSize: 12, color: C.muted, paddingLeft: 26 }}>Last check {ago(w.at, now)}</span>
                  )}
                </div>
              );
            })}
          </div>
        )}
        {scanners.length === 0 && devices.length > 0 && (
          <div style={{ marginTop: 10, fontSize: 13, fontWeight: 600, color: C.faint }}>No device is watching yet.</div>
        )}
        {scanners.length > 0 && !scanning && lastScan && (
          <div style={{ marginTop: 10, fontSize: 13, fontWeight: 600, color: C.warn }}>No watcher has checked since {ago(lastScan, now)}.</div>
        )}
      </div>

      <div style={card}>
        <div style={{ fontSize: 16, fontWeight: 600, color: C.text }}>Leaving delay</div>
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

      </>)}

      <PersonSheet
        open={sheet.open}
        editing={sheet.editing}
        people={people}
        members={members}
        onlyMine={onlyMine}
        onClose={() => setSheet({ open: false, editing: null })}
        onSaved={({ firstPerson }) => {
          setSheet({ open: false, editing: null });
          onChanged();
          // Rules can only work once a watcher reports: offer the update now.
          if (firstPerson) checkWatchersSoon(0);
        }}
      />
      <UpdateWatchersSheet devices={prompt} onClose={() => setPrompt([])} />
    </div>
  );
}
