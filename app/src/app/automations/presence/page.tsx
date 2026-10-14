'use client';
import { useCallback, useEffect, useMemo, useState } from 'react';
import NavBar from '@/components/NavBar';
import MobileTabBar from '@/components/MobileTabBar';
import { useIsWide } from '@/hooks/useIsWide';
import {
  DeviceDashboard, ManagedDevice, getDeviceDashboard, listDevices, listTemplates,
  sortRoomDevices, Template, useGetUser,
} from '@/lib/api';
import { buildCatalog, CatalogRoom, flattenCatalog } from '@/lib/commands';
import {
  AutomationInput, PresenceAutomation, PresenceSettings, PresenceSubject, SweepEntry,
  canEnable, formatLastSeen, getPresence, localIp, minutesFromSecs, pairPhone, pickPhone,
  refreshPairing, saveAutomation, secsFromMinutes, shortMac, sweepSubnet, unpairPhone,
} from '@/lib/presence';

// ── Tokens (match the rest of the app) ────────────────────────────────────────

const CARD: React.CSSProperties = {
  background: '#15171d', border: '2px solid #2c313c', borderRadius: 16, padding: 18,
};
const LABEL: React.CSSProperties = {
  fontSize: 11, fontWeight: 800, letterSpacing: '0.16em', color: '#7b8290',
};
const HINT: React.CSSProperties = { fontSize: 13, color: '#6f7787', margin: 0, lineHeight: 1.5 };
const ACCENT = '#a78bfa';

const DELAY_CHOICES = [5, 10, 15, 20, 30];

function Pill({ on, color = ACCENT, dimmed = false }: { on: boolean; color?: string; dimmed?: boolean }) {
  return (
    <span style={{
      width: 46, height: 26, borderRadius: 999, flexShrink: 0, display: 'block',
      background: on ? color : '#373d49', opacity: dimmed ? 0.4 : 1,
      position: 'relative', transition: 'background 0.18s ease',
    }}>
      <span style={{
        position: 'absolute', width: 20, height: 20, borderRadius: '50%', background: '#fff',
        top: 3, left: 3, transition: 'transform 0.18s ease',
        transform: on ? 'translateX(20px)' : 'translateX(0)',
      }} />
    </span>
  );
}

function button(variant: 'primary' | 'ghost' | 'danger'): React.CSSProperties {
  const base: React.CSSProperties = {
    padding: '12px 18px', borderRadius: 12, fontSize: 14, fontWeight: 800,
    cursor: 'pointer', fontFamily: 'inherit', border: '2px solid #2c313c',
  };
  if (variant === 'primary') return { ...base, background: ACCENT, borderColor: ACCENT, color: '#16181f' };
  if (variant === 'danger') return { ...base, background: '#1b1e26', color: '#ef7a6e' };
  return { ...base, background: '#1b1e26', color: '#c6cad4' };
}

function Notice({ tone, children }: { tone: 'error' | 'info'; children: React.ReactNode }) {
  const color = tone === 'error' ? '#ef7a6e' : '#6fb7f0';
  return (
    <div style={{
      border: `2px solid ${color}`, background: `${color}22`, borderRadius: 12,
      padding: '12px 14px', fontSize: 13, color: '#e6e8ee', lineHeight: 1.5,
    }}>{children}</div>
  );
}

// ── Device multi-select ───────────────────────────────────────────────────────

type PickerProps = {
  title: string;
  hint: string;
  catalog: CatalogRoom[];
  selected: string[];
  /** Configured ids that no longer resolve to a device. */
  unavailable: string[];
  onToggle: (componentId: string) => void;
};

function DevicePicker({ title, hint, catalog, selected, unavailable, onToggle }: PickerProps) {
  const has = (id: string) => selected.includes(id);

  return (
    <div style={CARD}>
      <div style={LABEL}>{title.toUpperCase()}</div>
      <p style={{ ...HINT, margin: '6px 0 14px' }}>{hint}</p>

      {catalog.length === 0 && (
        <p style={HINT}>No controllable devices yet. Add a room with a light or switch first.</p>
      )}

      {catalog.map(room => (
        <div key={room.roomId} style={{ marginBottom: 14 }}>
          <div style={{ fontSize: 12, fontWeight: 800, color: '#8a919d', marginBottom: 8 }}>
            {room.roomName}
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {room.devices.map(dev => (
              <button
                key={dev.key}
                onClick={() => onToggle(dev.key)}
                style={{
                  display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                  gap: 12, padding: '11px 13px', borderRadius: 11, cursor: 'pointer',
                  fontFamily: 'inherit', textAlign: 'left', width: '100%',
                  border: `2px solid ${has(dev.key) ? ACCENT : '#2c313c'}`,
                  background: has(dev.key) ? 'rgba(167,139,250,0.14)' : '#1b1e26',
                  color: has(dev.key) ? '#fff' : '#c6cad4',
                  fontSize: 14, fontWeight: 700,
                }}
              >
                <span>{dev.name}</span>
                <Pill on={has(dev.key)} />
              </button>
            ))}
          </div>
        </div>
      ))}

      {/* Surfaced rather than silently dropped: a light that stops turning off
          with no explanation is worse than an entry the user can see and remove. */}
      {unavailable.length > 0 && (
        <div style={{ marginTop: 6 }}>
          <div style={{ fontSize: 12, fontWeight: 800, color: '#ef7a6e', marginBottom: 8 }}>
            Unavailable
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {unavailable.map(id => (
              <div key={id} style={{
                display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                gap: 12, padding: '11px 13px', borderRadius: 11,
                border: '2px dashed #4a3a3a', background: '#1b1e26',
              }}>
                <span style={{ fontSize: 13, color: '#8a919d' }}>
                  Device removed from your setup
                </span>
                <button onClick={() => onToggle(id)} style={{
                  ...button('danger'), padding: '7px 12px', fontSize: 13,
                }}>Remove</button>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

// ── Page ──────────────────────────────────────────────────────────────────────

type Phase = 'loading' | 'unpaired' | 'confirm' | 'pairing' | 'ready';

export default function PresenceAutomationPage() {
  const { user } = useGetUser();
  const isWide = useIsWide(560);

  const [phase, setPhase] = useState<Phase>('loading');
  const [subject, setSubject] = useState<PresenceSubject | null>(null);
  const [draft, setDraft] = useState<PresenceAutomation | null>(null);
  const [saved, setSaved] = useState<PresenceAutomation | null>(null);
  const [location, setLocation] = useState<{ latitude: number; longitude: number } | null>(null);
  const [error, setError] = useState('');
  const [info, setInfo] = useState('');
  const [saving, setSaving] = useState(false);

  // Fallback picker.
  const [sweeping, setSweeping] = useState(false);
  const [sweepResults, setSweepResults] = useState<SweepEntry[] | null>(null);

  // Catalog.
  const [rooms, setRooms] = useState<Template[]>([]);
  const [dashboards, setDashboards] = useState<Record<string, DeviceDashboard>>({});
  const [managedDevices, setManagedDevices] = useState<ManagedDevice[]>([]);

  const applySettings = useCallback((s: PresenceSettings) => {
    setSubject(s.subject);
    setDraft(s.automation);
    setSaved(s.automation);
    setLocation(s.location);
    setPhase(s.subject ? 'ready' : 'unpaired');
  }, []);

  useEffect(() => {
    if (!user) return;
    // Silent re-resolve on open — covers MAC rotation and a replaced phone
    // without the user ever seeing a broken feature. Never blocks the load.
    refreshPairing().finally(() => {
      getPresence()
        .then(applySettings)
        .catch(() => { setError('Could not load presence settings.'); setPhase('unpaired'); });
    });
  }, [user, applySettings]);

  useEffect(() => {
    if (!user) return;
    Promise.all([listTemplates(), listDevices()])
      .then(async ([tmpls, devices]) => {
        setRooms(tmpls);
        const sorted = sortRoomDevices(devices);
        setManagedDevices(sorted);
        const results = await Promise.allSettled(sorted.map(d => getDeviceDashboard(d.id)));
        const boards: Record<string, DeviceDashboard> = {};
        results.forEach(r => {
          if (r.status === 'fulfilled' && r.value.device.template_id) {
            boards[r.value.device.template_id] = r.value;
          }
        });
        setDashboards(boards);
      })
      .catch(() => { /* the pickers simply show nothing */ });
  }, [user]);

  const roomDevicesByTemplate = useMemo(() => {
    const map: Record<string, ManagedDevice[]> = {};
    for (const d of managedDevices) {
      if (!d.template_id) continue;
      (map[d.template_id] ??= []).push(d);
    }
    return map;
  }, [managedDevices]);

  const catalog = useMemo(
    () => buildCatalog(rooms, dashboards, roomDevicesByTemplate),
    [rooms, dashboards, roomDevicesByTemplate],
  );
  const flat = useMemo(() => flattenCatalog(catalog), [catalog]);

  const unavailableIn = useCallback(
    (ids: string[]) => ids.filter(id => !flat[id]),
    [flat],
  );

  const dirty = useMemo(
    () => JSON.stringify(draft) !== JSON.stringify(saved),
    [draft, saved],
  );

  // ── Pairing ─────────────────────────────────────────────────────────────────

  async function doPair() {
    setError('');
    setPhase('pairing');

    const ip = await localIp();
    if (!ip) {
      setPhase('confirm');
      setError(
        'This build can\'t read your network address. Use "Pick from network" below instead.',
      );
      return;
    }
    try {
      const paired = await pairPhone(ip);
      setSubject(paired);
      setPhase('ready');
      setInfo('Phone paired. Now choose which devices this should control.');
      const s = await getPresence();
      applySettings(s);
    } catch (e) {
      // Nothing was stored, so the screen stays open for a straight retry.
      setError(e instanceof Error ? e.message : 'Pairing failed.');
      setPhase('confirm');
    }
  }

  async function doSweep() {
    setError('');
    setSweeping(true);
    try {
      setSweepResults(await sweepSubnet());
    } catch {
      setError('Could not scan the network. Make sure a Nexora device is online.');
    } finally {
      setSweeping(false);
    }
  }

  async function doPick(entry: SweepEntry) {
    setError('');
    try {
      setSubject(await pickPhone(entry.mac, entry.ip));
      setSweepResults(null);
      setPhase('ready');
      applySettings(await getPresence());
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Pairing failed.');
    }
  }

  async function doUnpair() {
    await unpairPhone().catch(() => { /* reload below reflects the truth */ });
    setSubject(null);
    setSweepResults(null);
    setPhase('unpaired');
  }

  // ── Editing ─────────────────────────────────────────────────────────────────

  const edit = (patch: Partial<PresenceAutomation>) =>
    setDraft(d => (d ? { ...d, ...patch } : d));

  const toggleIn = (list: 'turn_off_on_away' | 'turn_on_on_home', id: string) =>
    setDraft(d => {
      if (!d) return d;
      const next = d[list].includes(id) ? d[list].filter(x => x !== id) : [...d[list], id];
      // Dropping the last device also drops the master toggle, so the saved
      // state can never be "enabled but controlling nothing".
      const stillControls = list === 'turn_off_on_away'
        ? next.length > 0 || d.turn_on_on_home.length > 0
        : next.length > 0 || d.turn_off_on_away.length > 0;
      return { ...d, [list]: next, enabled: d.enabled && stillControls };
    });

  async function useMyLocation() {
    setError('');
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      setError('Location is not available on this device — enter coordinates manually.');
      return;
    }
    navigator.geolocation.getCurrentPosition(
      pos => setLocation({ latitude: pos.coords.latitude, longitude: pos.coords.longitude }),
      () => setError('Could not read your location. Enter coordinates manually.'),
      { timeout: 10000 },
    );
  }

  async function doSave() {
    if (!draft) return;
    setError('');
    setInfo('');
    setSaving(true);
    const input: AutomationInput = {
      enabled: draft.enabled,
      turn_off_on_away: draft.turn_off_on_away,
      turn_on_on_home: draft.turn_on_on_home,
      away_delay_secs: draft.away_delay_secs,
      require_dark: draft.require_dark,
      require_room_empty: draft.require_room_empty,
      latitude: location?.latitude ?? null,
      longitude: location?.longitude ?? null,
    };
    try {
      const next = await saveAutomation(input);
      setDraft(next);
      setSaved(next);
      setInfo('Saved.');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save.');
    } finally {
      setSaving(false);
    }
  }

  // ── Render ──────────────────────────────────────────────────────────────────

  const enableLocked = !!draft && !canEnable(draft);

  const body = (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14, maxWidth: 720, margin: '0 auto' }}>
      <div>
        <div style={{ ...LABEL, marginBottom: 5 }}>AUTOMATION</div>
        <h2 style={{ fontSize: 21, fontWeight: 800, color: '#fff', margin: '0 0 6px' }}>
          Presence detection
        </h2>
        <p style={HINT}>
          Turns lights off when you leave and back on when you return, based on your phone
          being on the home WiFi.
        </p>
      </div>

      {error && <Notice tone="error">{error}</Notice>}
      {info && !error && <Notice tone="info">{info}</Notice>}

      {phase === 'loading' && <p style={HINT}>Loading…</p>}

      {/* ── Setup ─────────────────────────────────────────────────────────── */}
      {(phase === 'unpaired' || phase === 'confirm' || phase === 'pairing') && (
        <div style={CARD}>
          <div style={LABEL}>SET UP</div>
          {phase === 'unpaired' && (
            <>
              <p style={{ ...HINT, margin: '8px 0 14px' }}>
                Pair your phone so the system can tell when you&apos;re home.
              </p>
              <button style={button('primary')} onClick={() => { setError(''); setPhase('confirm'); }}>
                Set up
              </button>
            </>
          )}

          {/* The app cannot reliably read the SSID: that needs location
              permission from Android 8.1, and location services switched on from
              Android 10, which is a bad trade for a light automation. So we ask,
              and let the network topology validate the answer. */}
          {phase === 'confirm' && (
            <>
              <p style={{ fontSize: 15, fontWeight: 700, color: '#fff', margin: '10px 0 6px' }}>
                Are you connected to your home WiFi right now?
              </p>
              {/* Pairing resolves whichever device is running the app, so doing
                  it on a laptop silently pairs the laptop. The address is all
                  the backend gets — it has no way to tell what answered. */}
              <p style={{ ...HINT, marginBottom: 14 }}>
                Pairing only works while your phone is on the same network as your Nexora devices,
                and it has to be done on the phone itself — whatever you tap this on is what gets
                tracked.
              </p>
              <div style={{ display: 'flex', gap: 9, flexWrap: 'wrap' }}>
                <button style={button('primary')} onClick={doPair}>Yes, pair my phone</button>
                <button style={button('ghost')} onClick={() => setPhase('unpaired')}>Not right now</button>
              </div>
              <div style={{ marginTop: 16, borderTop: '2px solid #2c313c', paddingTop: 14 }}>
                <p style={{ ...HINT, marginBottom: 10 }}>
                  Can&apos;t pair automatically? Scan the network and pick your phone from the list.
                </p>
                <button style={button('ghost')} onClick={doSweep} disabled={sweeping}>
                  {sweeping ? 'Scanning… (this takes ~30s)' : 'Pick from network'}
                </button>
              </div>
            </>
          )}

          {phase === 'pairing' && <p style={{ ...HINT, marginTop: 10 }}>Looking for your phone…</p>}

          {sweepResults && (
            <div style={{ marginTop: 16, display: 'flex', flexDirection: 'column', gap: 8 }}>
              {sweepResults.length === 0 && <p style={HINT}>Nothing answered on the network.</p>}
              {sweepResults.map(entry => (
                <button key={entry.mac} onClick={() => doPick(entry)} style={{
                  display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12,
                  padding: '11px 13px', borderRadius: 11, cursor: 'pointer', fontFamily: 'inherit',
                  border: '2px solid #2c313c', background: '#1b1e26', textAlign: 'left', width: '100%',
                }}>
                  <span style={{ display: 'flex', flexDirection: 'column', gap: 3, minWidth: 0 }}>
                    <span style={{ fontSize: 14, fontWeight: 700, color: '#fff' }}>{entry.mac}</span>
                    <span style={{ fontSize: 12, color: '#8a919d' }}>
                      {entry.ip}
                      {entry.vendor ? ` · ${entry.vendor}` : ''}
                      {/* Randomized addresses have no vendor — that absence is
                          the signal that this is a phone, not a shortcoming. */}
                      {entry.randomized ? ' · likely a phone' : ''}
                    </span>
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {/* ── Configured ────────────────────────────────────────────────────── */}
      {phase === 'ready' && draft && (
        <>
          <div style={CARD}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
              <div style={{ minWidth: 0 }}>
                <div style={{ fontSize: 15, fontWeight: 800, color: '#fff' }}>Automation</div>
                <p style={{ ...HINT, marginTop: 4 }}>
                  {enableLocked
                    ? 'Choose at least one device below to turn this on.'
                    : draft.enabled ? 'Running.' : 'Off — nothing is being monitored.'}
                </p>
              </div>
              <button
                onClick={() => !enableLocked && edit({ enabled: !draft.enabled })}
                disabled={enableLocked}
                style={{
                  background: 'none', border: 'none', padding: 0,
                  cursor: enableLocked ? 'not-allowed' : 'pointer',
                }}
                aria-label="Enable presence detection"
              >
                <Pill on={draft.enabled} dimmed={enableLocked} />
              </button>
            </div>
          </div>

          {subject && (
            <div style={CARD}>
              <div style={LABEL}>PAIRED PHONE</div>
              <div style={{
                display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                gap: 12, marginTop: 10, flexWrap: 'wrap',
              }}>
                <div>
                  <div style={{ fontSize: 15, fontWeight: 800, color: '#fff' }}>
                    ···{shortMac(subject.mac)}
                  </div>
                  <p style={{ ...HINT, marginTop: 4 }}>
                    {subject.state === 'home' ? 'Home' : 'Away'} · {formatLastSeen(subject.last_seen)}
                  </p>
                </div>
                <div style={{ display: 'flex', gap: 9 }}>
                  <button style={button('ghost')} onClick={() => { setPhase('confirm'); setSweepResults(null); }}>
                    Re-pair
                  </button>
                  <button style={button('danger')} onClick={doUnpair}>Remove</button>
                </div>
              </div>
            </div>
          )}

          <DevicePicker
            title="Turn off when I leave"
            hint="Usually broad — every light in the house."
            catalog={catalog}
            selected={draft.turn_off_on_away}
            unavailable={unavailableIn(draft.turn_off_on_away)}
            onToggle={id => toggleIn('turn_off_on_away', id)}
          />

          <DevicePicker
            title="Turn on when I return"
            hint="Usually narrow — the entrance and hallway. Nobody wants the whole house lighting up. Once they're on they're yours: switching them off by hand always wins."
            catalog={catalog}
            selected={draft.turn_on_on_home}
            unavailable={unavailableIn(draft.turn_on_on_home)}
            onToggle={id => toggleIn('turn_on_on_home', id)}
          />

          <div style={CARD}>
            <div style={LABEL}>AWAY DELAY</div>
            <p style={{ ...HINT, margin: '6px 0 12px' }}>
              How long your phone must be gone before the house counts as empty. Shorter is
              faster but more likely to trigger while you&apos;re still home.
            </p>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              {DELAY_CHOICES.map(mins => {
                const on = minutesFromSecs(draft.away_delay_secs) === mins;
                return (
                  <button key={mins} onClick={() => edit({ away_delay_secs: secsFromMinutes(mins) })} style={{
                    padding: '10px 16px', borderRadius: 11, cursor: 'pointer', fontFamily: 'inherit',
                    fontSize: 14, fontWeight: 700,
                    border: `2px solid ${on ? ACCENT : '#2c313c'}`,
                    background: on ? 'rgba(167,139,250,0.14)' : '#1b1e26',
                    color: on ? '#fff' : '#c6cad4',
                  }}>{mins} min</button>
                );
              })}
            </div>
          </div>

          <div style={CARD}>
            <div style={LABEL}>RETURN CONDITIONS</div>
            <p style={{ ...HINT, margin: '6px 0 12px' }}>
              These only affect turning lights on when you get back. Leaving always turns things off.
            </p>

            <button
              onClick={() => edit({ require_dark: !draft.require_dark })}
              style={{
                display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12,
                width: '100%', padding: '11px 0', background: 'none', border: 'none',
                cursor: 'pointer', fontFamily: 'inherit', textAlign: 'left',
              }}
            >
              <span>
                <span style={{ display: 'block', fontSize: 14, fontWeight: 700, color: '#fff' }}>
                  Only after dark
                </span>
                <span style={{ ...HINT, display: 'block', marginTop: 3 }}>
                  Worked out from your location — no internet lookup.
                </span>
              </span>
              <Pill on={draft.require_dark} />
            </button>

            {draft.require_dark && (
              <div style={{ paddingLeft: 2, marginBottom: 8 }}>
                {location ? (
                  <p style={{ ...HINT, marginBottom: 8 }}>
                    Location set: {location.latitude.toFixed(3)}, {location.longitude.toFixed(3)}
                  </p>
                ) : (
                  <p style={{ ...HINT, color: '#ef7a6e', marginBottom: 8 }}>
                    Set your location to use this condition.
                  </p>
                )}
                <button style={{ ...button('ghost'), padding: '8px 13px', fontSize: 13 }} onClick={useMyLocation}>
                  {location ? 'Update location' : 'Use my location'}
                </button>
              </div>
            )}

            <button
              onClick={() => edit({ require_room_empty: !draft.require_room_empty })}
              style={{
                display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12,
                width: '100%', padding: '11px 0', background: 'none', border: 'none',
                cursor: 'pointer', fontFamily: 'inherit', textAlign: 'left',
                borderTop: '2px solid #2c313c',
              }}
            >
              <span>
                <span style={{ display: 'block', fontSize: 14, fontWeight: 700, color: '#fff' }}>
                  Only if the room is empty
                </span>
                <span style={{ ...HINT, display: 'block', marginTop: 3 }}>
                  Needs an occupancy sensor. Has no effect until one is set up.
                </span>
              </span>
              <Pill on={draft.require_room_empty} />
            </button>
          </div>

          <div style={{ display: 'flex', gap: 9, paddingBottom: 8 }}>
            <button style={{ ...button('primary'), opacity: dirty && !saving ? 1 : 0.5 }}
                    onClick={doSave} disabled={!dirty || saving}>
              {saving ? 'Saving…' : 'Save changes'}
            </button>
            {dirty && (
              <button style={button('ghost')} onClick={() => setDraft(saved)}>Discard</button>
            )}
          </div>
        </>
      )}
    </div>
  );

  return (
    <div style={{ background: '#0f1116', minHeight: '100dvh', color: '#e6e8ee' }}>
      {isWide ? (
        <>
          <NavBar />
          <div style={{ padding: '28px 24px 40px' }}>{body}</div>
        </>
      ) : (
        <div style={{ height: '100dvh', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
          <div style={{
            flex: 1, overflowY: 'auto',
            padding: 'calc(20px + env(safe-area-inset-top, 0px)) 14px calc(18px + env(safe-area-inset-bottom, 0px))',
          }}>{body}</div>
          <MobileTabBar />
        </div>
      )}
    </div>
  );
}
