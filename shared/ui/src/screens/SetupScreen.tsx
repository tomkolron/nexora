'use client';
// Where a product's QR label lands (/setup?c=<code>), and "Add a Nexora
// product" in the app (/setup, scan or type the code). Says what the product
// is, gets you signed up or in, adds it to a room of your home, then finds
// that exact unit over Bluetooth and sends it your Wi-Fi. Public: the code on
// the label is what lets you in.

import { useCallback, useEffect, useRef, useState } from 'react';
import NextLink from 'next/link';
import { useRouter } from 'next/navigation';
import NexoraLogo from '@/components/NexoraLogo';
import { api, type User } from '@/lib/api';
import {
  bleConnect, bleUnavailableReason, easyConnectStatus, loadProvWifi, saveProvWifi,
  SSID_CHAR, PASS_CHAR, CMIT_CHAR, DID_CHAR, MUSR_CHAR, MPAS_CHAR, BRKR_CHAR, MPRT_CHAR, LANK_CHAR,
} from '@/lib/ble';
import { setReturnPath } from '../lib/auth';
import { apiErrorMessage } from '../lib/apiError';
import { canManage } from '../lib/home';
import { getHealthOverview } from '../lib/health';
import { type HomeWifi, getHomeWifi, saveHomeWifi } from '../lib/homeWifi';
import {
  type ClaimedUnit, type UnitInfo, claimUnit, formatSetupCode, lookupUnit, parsePanelLink, parseSetupCode,
} from '../lib/units';
import { shareWifiWithEasyConnect } from '../lib/easyConnect';
import QrScanner, { qrScanSupported } from '../components/QrScanner';
import styles from '../components/LoginSignup.module.css';

/** How long to wait for the unit to come online after it gets Wi-Fi. */
const ONLINE_TIMEOUT_MS = 120_000;
const ONLINE_POLL_MS = 4_000;
const NEW_ROOM = '__new__';

type Room = { id: string; name: string };

type State =
  | { phase: 'enter'; error?: string }
  | { phase: 'loading' }
  | { phase: 'gone'; message: string }
  | { phase: 'found'; unit: UnitInfo; me: User | null; rooms: Room[] }
  | { phase: 'connect'; claimed: ClaimedUnit }
  /** `wifi`: typed-in details, saved only once the unit is online on them. */
  | { phase: 'waiting'; claimed: ClaimedUnit; ssid: string; wifi?: SentWifi }
  | { phase: 'online'; claimed: ClaimedUnit }
  /** Scanned again, and it's in this home already: online, or needing Wi-Fi. */
  | { phase: 'here'; claimed: ClaimedUnit; online: boolean }
  | { phase: 'offline'; claimed: ClaimedUnit; ssid: string };

type Session = Awaited<ReturnType<typeof bleConnect>>;

/** Wi-Fi details sent to a unit, and whether to save them for the home. */
type SentWifi = HomeWifi & { forHome: boolean };

/** The unit is online, so the details were right: keep them for next time. */
function rememberWifi(wifi: SentWifi | undefined) {
  if (!wifi) return;
  saveProvWifi(wifi.ssid, wifi.pass).catch(() => {});
  if (wifi.forHome) saveHomeWifi({ ssid: wifi.ssid, pass: wifi.pass }).catch(() => {});
}

/** Home, showing the unit's room. */
const homeFocused = (claimed: ClaimedUnit) =>
  claimed.room ? `/dashboard?room=${encodeURIComponent(claimed.room.id)}` : '/dashboard';

export default function SetupScreen() {
  const router = useRouter();
  const [code, setCode] = useState('');
  const [state, setState] = useState<State>({ phase: 'loading' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const open = useCallback(async (raw: string) => {
    // A wall panel's QR: it's set up from Devices (Add device, then Bluetooth).
    const panel = parsePanelLink(raw);
    if (panel) {
      router.push(`/devices/?add=${encodeURIComponent(panel)}`);
      return;
    }
    const c = parseSetupCode(raw);
    if (!c) {
      setState({ phase: 'enter', error: 'That doesn’t look like a setup code. It’s the 12 characters under the QR code.' });
      return;
    }
    setCode(c);
    setError(null);
    setState({ phase: 'loading' });
    // Keep the code in the address so signing in comes back here.
    window.history.replaceState(null, '', `/setup?c=${c}`);
    try {
      const [unit, me] = await Promise.all([
        lookupUnit(c),
        // Not useGetUser: signed out is a normal state here.
        api.get<User>('/users/me').then(r => r.data).catch(() => null),
      ]);
      // Already in this home: say whether it's online. Only an offline one
      // needs its Wi-Fi again (a connected unit doesn't offer Bluetooth).
      if (unit.claimed && unit.in_your_home && me && canManage(me)) {
        const claimed = await claimUnit(c, {}, '');
        const health = await getHealthOverview().catch(() => null);
        const online = Boolean(health?.devices.some(d => d.id === claimed.device.id && d.status === 'online'));
        setState({ phase: 'here', claimed, online });
        return;
      }
      const rooms = me && canManage(me)
        ? await api.get<Room[]>('/templates').then(r => r.data).catch(() => [])
        : [];
      setState({ phase: 'found', unit, me, rooms });
    } catch (e) {
      setState({ phase: 'gone', message: apiErrorMessage(e, 'This code couldn’t be checked. Try again.') });
    }
  }, []);

  useEffect(() => {
    const c = new URLSearchParams(window.location.search).get('c');
    if (c) open(c);
    else setState({ phase: 'enter' });
  }, [open]);

  const card = (children: React.ReactNode) => (
    <div className={styles.root}>
      <div className={styles.card}>
        <div className={styles.logo}><NexoraLogo size="lg" /></div>
        {children}
      </div>
    </div>
  );
  const heading = (title: string, description?: React.ReactNode) => (
    <div className={styles.heading}>
      <h1 className={styles.title}>{title}</h1>
      {description && <p className={styles.description}>{description}</p>}
    </div>
  );
  const errorLine = error && <p className={styles.error} role="alert">{error}</p>;

  switch (state.phase) {
    case 'loading':
      return card(<p className={styles.description}>Checking your code…</p>);

    case 'enter':
      return card(<EnterCode initialError={state.error} onCode={open} />);

    case 'gone':
      return card(
        <>
          {heading('This code can’t be used', state.message)}
          <button type="button" className={styles.primary} onClick={() => setState({ phase: 'enter' })}>
            Enter the code again
          </button>
        </>,
      );

    case 'found':
      return card(
        <Found
          unit={state.unit}
          me={state.me}
          rooms={state.rooms}
          code={code}
          busy={busy}
          error={errorLine}
          heading={heading}
          onAuth={path => {
            setReturnPath(`/setup?c=${code}`);
            router.push(path);
          }}
          onAdd={async (room, name) => {
            setBusy(true);
            setError(null);
            try {
              const claimed = await claimUnit(code, room, name);
              setState({ phase: 'connect', claimed });
            } catch (e) {
              setError(apiErrorMessage(e, 'Couldn’t add it. Try again.'));
            } finally {
              setBusy(false);
            }
          }}
        />,
      );

    case 'connect':
      return card(
        <Provision
          key={state.claimed.device.id}
          claimed={state.claimed}
          heading={heading}
          onSent={(ssid, wifi) => setState({ phase: 'waiting', claimed: state.claimed, ssid, wifi })}
        />,
      );

    case 'waiting':
      return card(
        <WaitOnline
          claimed={state.claimed}
          heading={heading}
          onOnline={() => { rememberWifi(state.wifi); setState({ phase: 'online', claimed: state.claimed }); }}
          onTimeout={() => setState({ phase: 'offline', claimed: state.claimed, ssid: state.ssid })}
        />,
      );

    case 'offline':
      return card(
        <>
          {heading(`${state.claimed.device.name} isn’t online yet`, `It got the details for ${state.ssid} but hasn’t connected.`)}
          <ul className={styles.hint} style={{ textAlign: 'left', paddingLeft: 18, margin: 0, lineHeight: 1.7 }}>
            <li>Check the Wi-Fi password. If it was wrong, the light stays on again after about a minute, ready for another try.</li>
            <li>Use a 2.4 GHz network; it can’t join 5 GHz-only networks.</li>
            <li>Keep it within reach of your router.</li>
          </ul>
          <button type="button" className={styles.primary} onClick={() => setState({ phase: 'connect', claimed: state.claimed })}>
            Try again
          </button>
          <p className={styles.switch}>
            <NextLink href="/dashboard">It’s in your home already; finish later</NextLink>
          </p>
        </>,
      );

    case 'here': {
      const { claimed, online } = state;
      const name = claimed.device.name;
      return card(
        online ? (
          <>
            {heading(`${name} is connected`, claimed.room ? `It’s in ${claimed.room.name} and online. Nothing to set up.` : 'It’s in your home and online. Nothing to set up.')}
            <button type="button" className={styles.primary} onClick={() => router.push(homeFocused(claimed))}>
              {claimed.room ? `Open ${claimed.room.name}` : 'Open your home'}
            </button>
          </>
        ) : (
          <>
            {heading(`${name} is offline`, 'It’s in your home but not connected. Set up its Wi-Fi again, for example after changing your network.')}
            <button type="button" className={styles.primary} onClick={() => setState({ phase: 'connect', claimed })}>
              Set up Wi-Fi again
            </button>
            <p className={styles.switch}><NextLink href={homeFocused(claimed)}>Not now</NextLink></p>
          </>
        ),
      );
    }

    case 'online': {
      const { claimed } = state;
      return card(
        <>
          {heading(`${claimed.device.name} is ready`, claimed.room ? `It’s in ${claimed.room.name}. Tap its tile to switch it.` : 'Tap its tile to switch it.')}
          <button
            type="button"
            className={styles.primary}
            onClick={() => router.push(homeFocused(claimed))}
          >
            {claimed.room ? `Open ${claimed.room.name}` : 'Open your home'}
          </button>
          <p className={styles.switch}>
            <button type="button" className={styles.linkButton} onClick={() => setState({ phase: 'enter' })}>
              Set up another
            </button>
          </p>
        </>,
      );
    }
  }
}

function EnterCode({ initialError, onCode }: { initialError?: string; onCode: (code: string) => void }) {
  const [value, setValue] = useState('');
  const [scanning, setScanning] = useState(false);
  const [canScan, setCanScan] = useState(false);
  useEffect(() => { qrScanSupported().then(setCanScan); }, []);

  return (
    <>
      <div className={styles.heading}>
        <h1 className={styles.title}>Add a Nexora product</h1>
        <p className={styles.description}>
          Scan the QR code on the product or its box, or type the setup code printed under it.
        </p>
      </div>
      {scanning && <QrScanner onResult={text => { setScanning(false); onCode(text); }} onClose={() => setScanning(false)} />}
      {canScan && !scanning && (
        <button type="button" className={styles.primary} onClick={() => setScanning(true)}>Scan QR code</button>
      )}
      <form className={styles.form} onSubmit={e => { e.preventDefault(); onCode(value); }}>
        <div className={styles.field}>
          <label className={styles.label} htmlFor="setup-code">Setup code</label>
          <input
            id="setup-code" className={styles.input} placeholder="ABCD-EFGH-JKMN"
            autoCapitalize="characters" autoComplete="off" spellCheck={false}
            value={value} onChange={e => setValue(e.target.value)}
            aria-invalid={initialError ? true : undefined}
            style={{ fontFamily: 'ui-monospace, Menlo, monospace', letterSpacing: '0.08em' }}
          />
        </div>
        {initialError && <p className={styles.error} role="alert">{initialError}</p>}
        <button type="submit" className={canScan ? styles.button : styles.primary} disabled={!value.trim()}>
          Continue
        </button>
      </form>
    </>
  );
}

function Found({
  unit, me, rooms, code, busy, error, heading, onAuth, onAdd,
}: {
  unit: UnitInfo;
  me: User | null;
  rooms: Room[];
  code: string;
  busy: boolean;
  error: React.ReactNode;
  heading: (title: string, description?: React.ReactNode) => React.ReactNode;
  onAuth: (path: '/signup' | '/login') => void;
  onAdd: (room: { room_id: string } | { room_name: string } | Record<string, never>, name: string) => void;
}) {
  const [roomId, setRoomId] = useState(rooms[0]?.id ?? NEW_ROOM);
  // Suggested, so a first unit is two taps: "Smart Socket" in "Living room".
  const [roomName, setRoomName] = useState(rooms.length === 0 ? 'Living room' : '');
  const [name, setName] = useState(unit.name);
  const article = /^[aeiou]/i.test(unit.name) ? 'an' : 'a';

  if (!me) {
    return (
      <>
        {heading(`Set up your ${unit.name}`, 'Create a free Nexora account, or sign in, and we’ll add it to your home.')}
        <button type="button" className={styles.primary} onClick={() => onAuth('/signup')}>Create an account</button>
        <p className={styles.switch}>
          Already have one?{' '}
          <button type="button" className={styles.linkButton} onClick={() => onAuth('/login')}>Sign in</button>
        </p>
        <p className={styles.hint}>Setup code {formatSetupCode(code)}</p>
      </>
    );
  }

  if (!canManage(me)) {
    return (
      <>
        {heading(`This is ${article} ${unit.name}`, 'Only the home’s owner or an admin can add devices. Ask them to scan this code.')}
        <p className={styles.switch}><NextLink href="/dashboard">Back to your home</NextLink></p>
      </>
    );
  }

  if (unit.claimed && !unit.in_your_home) {
    return (
      <>
        {heading(
          `This ${unit.name} is in another home`,
          'Someone has already set it up. If it was given to you, ask them to decommission it in Nexora (Devices → Decommission); then scan the code again.',
        )}
        <p className={styles.switch}><NextLink href="/dashboard">Back to your home</NextLink></p>
      </>
    );
  }

  // In this home already: reconnect it (new Wi-Fi, a reset).
  if (unit.claimed) {
    return (
      <>
        {heading(`Reconnect your ${unit.name}`, 'It’s already in your home. We’ll connect it again, for example to a new Wi-Fi network.')}
        {error}
        <button type="button" className={styles.primary} disabled={busy} aria-busy={busy} onClick={() => onAdd({}, '')}>
          {busy ? 'Checking…' : 'Continue'}
        </button>
      </>
    );
  }

  const newRoom = roomId === NEW_ROOM;
  const ready = !newRoom || roomName.trim().length > 0;
  return (
    <>
      {heading(`Add your ${unit.name}`, 'Choose where it goes. You can rename or move it later.')}
      <form
        className={styles.form}
        onSubmit={e => {
          e.preventDefault();
          if (ready) onAdd(newRoom ? { room_name: roomName.trim() } : { room_id: roomId }, name);
        }}
      >
        <div className={styles.field}>
          <label className={styles.label} htmlFor="setup-room">Room</label>
          <select id="setup-room" className={styles.input} value={roomId} onChange={e => setRoomId(e.target.value)} disabled={busy}>
            {rooms.map(r => <option key={r.id} value={r.id}>{r.name}</option>)}
            <option value={NEW_ROOM}>New room…</option>
          </select>
        </div>
        {newRoom && (
          <div className={styles.field}>
            <label className={styles.label} htmlFor="setup-room-name">Room name</label>
            <input
              id="setup-room-name" className={styles.input} placeholder="Living room" maxLength={60}
              value={roomName} onChange={e => setRoomName(e.target.value)} disabled={busy} autoFocus
            />
          </div>
        )}
        <div className={styles.field}>
          <label className={styles.label} htmlFor="setup-name">
            Name <span className={styles.optional}>(optional)</span>
          </label>
          <input
            id="setup-name" className={styles.input} placeholder={`e.g. Floor lamp (default: ${unit.name})`} maxLength={60}
            value={name} onChange={e => setName(e.target.value)} disabled={busy}
          />
        </div>
        {error}
        <button type="submit" className={styles.primary} disabled={busy || !ready} aria-busy={busy}>
          {busy ? 'Adding…' : 'Add to my home'}
        </button>
      </form>
    </>
  );
}

function Provision({
  claimed, heading, onSent,
}: {
  claimed: ClaimedUnit;
  heading: (title: string, description?: React.ReactNode) => React.ReactNode;
  onSent: (ssid: string, wifi?: SentWifi) => void;
}) {
  const [session, setSession] = useState<Session | null>(null);
  const [ssid, setSsid] = useState('');
  const [pass, setPass] = useState('');
  /** The network saved for the home, offered as a one-tap choice. */
  const [saved, setSaved] = useState<HomeWifi | null>(null);
  /** This phone can hand over its Wi-Fi with Easy Connect (Android app). */
  const [easy, setEasy] = useState(false);
  /** Why this phone can't use Easy Connect (Android only; null elsewhere). */
  const [easyReason, setEasyReason] = useState<string | null>(null);
  /** Easy Connect didn't work this time (the unit can't, or the share
   *  failed): only then are the saved network and typed details offered. */
  const [easyFailed, setEasyFailed] = useState(false);
  /** The choice shown: Easy Connect, the saved network, or typing it in. */
  const [view, setView] = useState<'auto' | 'form'>('auto');
  const [canSave, setCanSave] = useState(false);
  const [remember, setRemember] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const unavailable = bleUnavailableReason();
  const name = claimed.device.name;

  useEffect(() => {
    let live = true;
    (async () => {
      const { supported, reason } = await easyConnectStatus();
      if (!live) return;
      setEasy(supported);
      setEasyReason(supported ? null : reason);
      // No device picker in the Android app: connect right away.
      if (supported) connect();
      const home = await getHomeWifi();
      if (!live) return;
      setCanSave(home.canSave);
      if (home.wifi) {
        setSaved(home.wifi);
        setSsid(home.wifi.ssid);
        setPass(home.wifi.pass);
        return;
      }
      // Nothing saved for the home: what this browser or app used last.
      const w = await loadProvWifi().catch(() => ({ ssid: '', pass: '' }));
      if (live) { setSsid(s => s || w.ssid); setPass(p => p || w.pass); }
    })();
    return () => { live = false; };
  }, []);
  // Leaving the page mid-setup: let go of the connection.
  const sessionRef = useRef<Session | null>(null);
  sessionRef.current = session;
  useEffect(() => () => { sessionRef.current?.disconnect().catch(() => {}); }, []);

  const connect = async () => {
    setBusy(true);
    setError(null);
    try {
      setSession(await bleConnect(claimed.ble_name));
    } catch (e) {
      const msg = (e as Error).message ?? String(e);
      // Closing the browser's picker isn't an error.
      if (!/cancel/i.test(msg)) {
        setError(`${msg.replace(/\.$/, '')}. Make sure it’s plugged in and its light is on steadily, then try again.`);
      }
    } finally {
      setBusy(false);
    }
  };

  /** The unit's identity: its own login (it reaches only its own topics,
   *  from adding it) and where to connect. */
  const writeIdentity = async (session: Session) => {
    const me = (await api.get<User>('/users/me')).data;
    const login = claimed.device_login;
    const broker = process.env.NEXT_PUBLIC_DEVICE_MQTT_BROKER || me.mqtt_broker;
    const port = process.env.NEXT_PUBLIC_DEVICE_MQTT_PORT || String(me.mqtt_port);
    await session.write(DID_CHAR, claimed.device.id, true);
    await session.write(MUSR_CHAR, login.user, true);
    await session.write(MPAS_CHAR, login.secret, true);
    await session.write(LANK_CHAR, login.lan_key, true);
    if (broker) await session.write(BRKR_CHAR, broker, true);
    if (port) await session.write(MPRT_CHAR, port, true);
  };

  /** Wi-Fi Easy Connect: the unit makes a DPP code, and Android's own "Share
   *  Wi-Fi" sheet hands it the phone's network. Nothing typed. */
  const shareWifi = async () => {
    if (!session) return;
    setBusy(true);
    setError(null);
    const result = await shareWifiWithEasyConnect(session, writeIdentity);
    if (result.ok) {
      setSession(null);
      onSent('your Wi-Fi');
    } else if (result.deviceUnsupported) {
      setEasyFailed(true);
      setError(`${name} can’t take Wi-Fi this way yet. ${saved ? 'Send it your home’s saved Wi-Fi instead.' : 'Type your Wi-Fi details instead.'}`);
    } else {
      // Bluetooth was let go: connecting again starts over, now offering
      // the saved network or typed details.
      setSession(null);
      setEasyFailed(true);
      if (result.error) setError(result.error);
    }
    setBusy(false);
  };

  const send = async (ssid: string, pass: string) => {
    if (!session) return;
    setBusy(true);
    setError(null);
    try {
      await session.write(SSID_CHAR, ssid, true);
      await session.write(PASS_CHAR, pass);
      await writeIdentity(session);
      await session.write(CMIT_CHAR, '1', true);
      // It restarts onto Wi-Fi; the connection drops on its own.
      await session.disconnect().catch(() => {});
      setSession(null);
      // Saved (for this phone, and for the home if "remember" is ticked) only
      // once the unit comes online on them: a typo must not stick.
      const forHome = canSave && remember && (saved?.ssid !== ssid || saved?.pass !== pass);
      onSent(ssid, { ssid, pass, forHome });
    } catch (e) {
      setError(`Couldn’t send the details (${(e as Error).message ?? e}). Try connecting again.`);
      await session.disconnect().catch(() => {});
      setSession(null);
    } finally {
      setBusy(false);
    }
  };

  if (!session) {
    return (
      <>
        {heading(
          claimed.created ? `${name} is in your home` : `Reconnect ${name}`,
          'Now let’s get it online. Plug it in; when its light stays on, it’s ready.',
        )}
        {unavailable ? (
          <p className={styles.error} role="alert" style={{ textAlign: 'left' }}>{unavailable}</p>
        ) : (
          <>
            {error && <p className={styles.error} role="alert">{error}</p>}
            <button type="button" className={styles.primary} onClick={connect} disabled={busy} aria-busy={busy}>
              {busy ? 'Looking for it…' : `Connect to ${name}`}
            </button>
            <p className={styles.hint}>
              Keep your {/(phone|android|iphone)/i.test(navigator.userAgent) ? 'phone' : 'computer'} close to it.
              {!easy && <> If your browser asks, choose <strong>{claimed.ble_name}</strong>.</>}
            </p>
          </>
        )}
        <p className={styles.switch}><NextLink href="/dashboard">Finish later</NextLink></p>
      </>
    );
  }

  // Easy Connect first whenever the phone can: nothing to type or show.
  const shown = view === 'form' ? 'form' : easy && !easyFailed ? 'easy' : saved ? 'saved' : 'form';
  const retryEasy = easy && easyFailed && (
    <p className={styles.switch}>
      <button type="button" className={styles.linkButton} onClick={() => { setError(null); setEasyFailed(false); setView('auto'); }} disabled={busy}>
        Share Wi-Fi from this phone instead
      </button>
    </p>
  );

  if (shown === 'easy') {
    return (
      <>
        {heading('Share your Wi-Fi with it', `Your phone hands ${name} its Wi-Fi. No password to type. It needs a 2.4 GHz network.`)}
        {error && <p className={styles.error} role="alert">{error}</p>}
        <button type="button" className={styles.primary} onClick={shareWifi} disabled={busy} aria-busy={busy}>
          {busy ? 'Getting it ready…' : 'Share Wi-Fi'}
        </button>
      </>
    );
  }

  if (shown === 'saved' && saved) {
    return (
      <>
        {heading(`Join ${saved.ssid}?`, `${name} joins your home’s saved Wi-Fi.`)}
        {error && <p className={styles.error} role="alert">{error}</p>}
        <button type="button" className={styles.primary} onClick={() => send(saved.ssid, saved.pass)} disabled={busy} aria-busy={busy}>
          {busy ? 'Sending…' : `Connect to ${saved.ssid}`}
        </button>
        <p className={styles.switch}>
          <button type="button" className={styles.linkButton} onClick={() => setView('form')} disabled={busy}>
            Use another network
          </button>
        </p>
        {retryEasy}
      </>
    );
  }

  return (
    <>
      {heading('Connect it to your Wi-Fi', `${name} joins this network. It needs a 2.4 GHz network.`)}
      <form className={styles.form} onSubmit={e => { e.preventDefault(); if (ssid.trim()) send(ssid, pass); }}>
        <div className={styles.field}>
          <label className={styles.label} htmlFor="setup-ssid">Network name</label>
          <input
            id="setup-ssid" className={styles.input} autoComplete="off" autoCapitalize="none" spellCheck={false}
            value={ssid} onChange={e => setSsid(e.target.value)} disabled={busy} autoFocus={!ssid}
          />
        </div>
        <div className={styles.field}>
          <label className={styles.label} htmlFor="setup-pass">Password</label>
          <input
            id="setup-pass" className={styles.input} type="password" autoComplete="off"
            value={pass} onChange={e => setPass(e.target.value)} disabled={busy} autoFocus={!!ssid}
          />
        </div>
        {easyReason && (
          <p className={styles.hint} style={{ textAlign: 'left' }}>
            Your phone can’t share its Wi-Fi automatically: {easyReason}.
          </p>
        )}
        {canSave && (
          <label className={styles.hint} style={{ display: 'flex', gap: 8, alignItems: 'center', textAlign: 'left' }}>
            <input type="checkbox" checked={remember} onChange={e => setRemember(e.target.checked)} disabled={busy} />
            {saved ? 'Save it as your home’s Wi-Fi' : 'Remember this network for your home’s next devices'}
          </label>
        )}
        {error && <p className={styles.error} role="alert">{error}</p>}
        <button type="submit" className={styles.primary} disabled={busy || !ssid.trim()} aria-busy={busy}>
          {busy ? 'Sending…' : 'Connect'}
        </button>
      </form>
      {retryEasy}
    </>
  );
}

function WaitOnline({
  claimed, heading, onOnline, onTimeout,
}: {
  claimed: ClaimedUnit;
  heading: (title: string, description?: React.ReactNode) => React.ReactNode;
  onOnline: () => void;
  onTimeout: () => void;
}) {
  // Latest callbacks, so a re-render doesn't restart the wait.
  const done = useRef({ onOnline, onTimeout });
  done.current = { onOnline, onTimeout };

  useEffect(() => {
    let live = true;
    const started = Date.now();
    const tick = async () => {
      if (!live) return;
      const health = await getHealthOverview().catch(() => null);
      if (!live) return;
      if (health?.devices.some(d => d.id === claimed.device.id && d.status === 'online')) {
        done.current.onOnline();
        return;
      }
      if (Date.now() - started > ONLINE_TIMEOUT_MS) {
        done.current.onTimeout();
        return;
      }
      timer = window.setTimeout(tick, ONLINE_POLL_MS);
    };
    let timer = window.setTimeout(tick, ONLINE_POLL_MS);
    return () => { live = false; window.clearTimeout(timer); };
  }, [claimed.device.id]);

  return (
    <>
      {heading(`Connecting ${claimed.device.name}…`, 'It’s restarting and joining your Wi-Fi. This takes up to a minute.')}
      <div aria-hidden style={{ alignSelf: 'center', width: 28, height: 28, borderRadius: '50%', border: '3px solid #2a2733', borderTopColor: '#b197fc', animation: 'nx-spin 0.9s linear infinite' }} />
      <style>{'@keyframes nx-spin { to { transform: rotate(360deg); } }'}</style>
    </>
  );
}
