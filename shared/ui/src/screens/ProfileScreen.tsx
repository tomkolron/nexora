'use client';

import { useEffect, useState, type CSSProperties, type FormEvent, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import NavBar from '@/components/NavBar';
import MobileTabBar from '@/components/MobileTabBar';
import PasswordPolicy from '@/components/PasswordPolicy';
import { useIsWide } from '@/hooks/useIsWide';
import { useGetUser, type User } from '@/lib/api';
import { googleAuthOpensBrowser, startGoogleAuth } from '@/lib/googleAuth';
import {
  OAUTH_ERROR_MESSAGES, authErrorCode, authErrorMessage, changePassword, createGoogleLink,
  GOOGLE_LINK_RESULT_EVENT, setReturnPath, signOut, signOutEverywhere, updateProfileName,
  deleteAccount, getDeletionPlan, type DeletionPlan, type GoogleLinkResult, type HomeChoice,
} from '../lib/auth';
import { mutate } from 'swr';
import { PASSWORD_MAX_LENGTH, passwordProblem } from '../lib/passwordPolicy';
import { confirmAction } from '../components/ConfirmDialog';
import { canManage } from '../lib/home';
import { type HomeWifi as SavedWifi, forgetHomeWifi, getHomeWifi, saveHomeWifi } from '../lib/homeWifi';

const font = 'var(--font-onest, system-ui, sans-serif)';

const card: CSSProperties = {
  border: '1px solid #27262d', borderRadius: 16, background: '#1c1b21',
  padding: 20, display: 'flex', flexDirection: 'column', gap: 14,
};
const sectionTitle: CSSProperties = {
  margin: 0, fontSize: 11, fontWeight: 600, letterSpacing: '0.12em',
  color: '#6a6775', textTransform: 'uppercase',
};
const label: CSSProperties = { fontSize: 13, fontWeight: 600, color: '#c4c1cc' };
const input: CSSProperties = {
  width: '100%', boxSizing: 'border-box', padding: '11px 13px', borderRadius: 12,
  border: '1px solid #2d2c33', background: '#151419', color: '#e6e4ec',
  fontSize: 15, fontFamily: font, outline: 'none',
};
const button = (variant: 'primary' | 'ghost' | 'danger' = 'ghost'): CSSProperties => ({
  padding: '10px 16px', borderRadius: 12, fontSize: 14, fontWeight: 600, fontFamily: font,
  cursor: 'pointer', whiteSpace: 'nowrap',
  ...(variant === 'primary'
    ? { border: '1px solid #b197fc', background: '#7c5cf0', color: '#fff' }
    : variant === 'danger'
      ? { border: '1px solid rgba(240,138,122,0.45)', background: '#1b1217', color: '#f08a7a' }
      : { border: '1px solid #2d2c33', background: '#1c1b21', color: '#e6e4ec' }),
});

function Notice({ kind, children }: { kind: 'error' | 'success' | 'info'; children: ReactNode }) {
  const color = kind === 'error' ? '#f87171' : kind === 'success' ? '#62d580' : '#938f9e';
  return (
    <p role={kind === 'error' ? 'alert' : 'status'} style={{ margin: 0, fontSize: 13, lineHeight: 1.45, color }}>
      {children}
    </p>
  );
}

function Avatar({ user, size = 64 }: { user: User; size?: number }) {
  const [broken, setBroken] = useState(false);
  const initial = (user.name || user.email).trim().charAt(0).toUpperCase() || '?';
  if (user.profile_picture && !broken) {
    return (
      // eslint-disable-next-line @next/next/no-img-element -- remote avatar; the app is a static export
      <img
        src={user.profile_picture} alt="" width={size} height={size}
        referrerPolicy="no-referrer" onError={() => setBroken(true)}
        style={{ width: size, height: size, borderRadius: '50%', objectFit: 'cover', flexShrink: 0 }}
      />
    );
  }
  return (
    <div aria-hidden style={{
      width: size, height: size, borderRadius: '50%', flexShrink: 0,
      background: 'rgba(177,151,252,0.16)', color: '#b197fc',
      display: 'flex', alignItems: 'center', justifyContent: 'center',
      fontSize: size * 0.42, fontWeight: 600,
    }}>
      {initial}
    </div>
  );
}

function memberSince(createdAt: string | undefined): string | null {
  if (!createdAt) return null;
  // The backend sends a naive UTC timestamp ("2026-06-08T12:00:00").
  const d = new Date(/[zZ]|[+-]\d\d:?\d\d$/.test(createdAt) ? createdAt : `${createdAt}Z`);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' });
}

function NameForm({ user }: { user: User }) {
  const [name, setName] = useState(user.name);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<{ kind: 'error' | 'success'; text: string } | null>(null);
  useEffect(() => setName(user.name), [user.name]);
  const dirty = name.trim() !== user.name;

  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (!dirty || saving) return;
    setSaving(true);
    setMsg(null);
    try {
      await updateProfileName(name);
      setMsg({ kind: 'success', text: 'Name saved.' });
    } catch (err) {
      setMsg({ kind: 'error', text: authErrorMessage(err) });
    } finally {
      setSaving(false);
    }
  };

  return (
    <form onSubmit={save} style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      <label style={label} htmlFor="profile-name">Name</label>
      <div style={{ display: 'flex', gap: 8 }}>
        <input
          id="profile-name" style={input} value={name} maxLength={80} autoComplete="name"
          onChange={e => { setName(e.target.value); setMsg(null); }}
        />
        <button type="submit" style={{ ...button('primary'), opacity: dirty && !saving ? 1 : 0.5 }} disabled={!dirty || saving}>
          {saving ? 'Saving…' : 'Save'}
        </button>
      </div>
      {msg && <Notice kind={msg.kind}>{msg.text}</Notice>}
    </form>
  );
}

function PasswordForm({ user }: { user: User }) {
  const router = useRouter();
  const hasPassword = user.auth_methods?.password ?? false;
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [show, setShow] = useState(false);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<{ kind: 'error' | 'success'; text: string } | null>(null);
  const [needsReauth, setNeedsReauth] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (saving) return;
    setMsg(null);
    if (hasPassword && !current) return setMsg({ kind: 'error', text: 'Enter your current password.' });
    const problem = passwordProblem(next, user.email);
    if (problem) return setMsg({ kind: 'error', text: problem });
    setSaving(true);
    try {
      await changePassword(next, hasPassword ? current : undefined);
      setCurrent('');
      setNext('');
      setMsg({
        kind: 'success',
        text: hasPassword
          ? 'Password changed. Your other devices were signed out.'
          : 'Password added. You can now sign in with your email and password.',
      });
    } catch (err) {
      if (authErrorCode(err) === 'reauth_required') setNeedsReauth(true);
      setMsg({ kind: 'error', text: authErrorMessage(err) });
    } finally {
      setSaving(false);
    }
  };

  return (
    <form onSubmit={submit} style={{ display: 'flex', flexDirection: 'column', gap: 10 }} noValidate>
      {/* Lets password managers attach the new password to the right account. */}
      <input type="email" autoComplete="username" value={user.email} readOnly hidden />
      {hasPassword && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <label style={label} htmlFor="profile-current-password">Current password</label>
          <input
            id="profile-current-password" style={input} type={show ? 'text' : 'password'}
            autoComplete="current-password" maxLength={PASSWORD_MAX_LENGTH}
            value={current} onChange={e => setCurrent(e.target.value)}
          />
        </div>
      )}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        <label style={label} htmlFor="profile-new-password">{hasPassword ? 'New password' : 'Password'}</label>
        <input
          id="profile-new-password" style={input} type={show ? 'text' : 'password'}
          autoComplete="new-password" maxLength={PASSWORD_MAX_LENGTH}
          value={next} onChange={e => setNext(e.target.value)}
        />
        <PasswordPolicy password={next} email={user.email} />
      </div>
      <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, color: '#938f9e', cursor: 'pointer' }}>
        <input type="checkbox" checked={show} onChange={e => setShow(e.target.checked)} />
        Show passwords
      </label>
      {msg && <Notice kind={msg.kind}>{msg.text}</Notice>}
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <button type="submit" style={{ ...button('primary'), opacity: saving ? 0.6 : 1 }} disabled={saving}>
          {saving ? 'Saving…' : hasPassword ? 'Change password' : 'Add password'}
        </button>
        {needsReauth && (
          <button type="button" style={button()} onClick={() => signOut(router, { returnTo: '/profile' })}>
            Sign in again
          </button>
        )}
      </div>
      {hasPassword && <Notice kind="info">Changing your password signs out your other devices.</Notice>}
    </form>
  );
}

function MethodRow({ title, detail, action }: { title: string; detail: string; action?: ReactNode }) {
  return (
    <div style={{
      display: 'flex', alignItems: 'center', gap: 12, justifyContent: 'space-between',
      padding: '12px 14px', border: '1px solid #27262d', borderRadius: 12, background: '#12141a',
    }}>
      <div style={{ minWidth: 0 }}>
        <div style={{ fontSize: 14, fontWeight: 600, color: '#e6e4ec' }}>{title}</div>
        <div style={{ fontSize: 13, color: '#938f9e' }}>{detail}</div>
      </div>
      {action}
    </div>
  );
}

function SignInMethods({ user }: { user: User }) {
  const google = user.auth_methods?.google ?? false;
  const password = user.auth_methods?.password ?? false;
  const [linking, setLinking] = useState(false);
  const [msg, setMsg] = useState<{ kind: 'error' | 'success' | 'info'; text: string } | null>(null);

  useEffect(() => {
    // Set by the web Google callback after a link attempt.
    const params = new URLSearchParams(window.location.search);
    const code = params.get('auth_error');
    if (code) setMsg({ kind: 'error', text: OAUTH_ERROR_MESSAGES[code] ?? "Connecting Google didn't finish. Try again." });
    else if (params.get('linked') === 'google') setMsg({ kind: 'success', text: 'Google connected.' });
  }, []);

  // Native apps finish linking in the system browser; the result comes back
  // through TauriInit (new session, then back here). Watch for it.
  const [awaitingBrowser, setAwaitingBrowser] = useState(false);
  useEffect(() => {
    if (!awaitingBrowser) return;
    if (google) {
      setAwaitingBrowser(false);
      setMsg({ kind: 'success', text: 'Google connected.' });
      return;
    }
    // Coming back from the browser: re-check, and if nothing changed, say so.
    const onReturn = () => {
      if (document.visibilityState !== 'visible') return;
      mutate('/users/me');
      setMsg({
        kind: 'info',
        text: `Waiting for Google… If your browser said sign-in didn't finish, check that you chose the Google account for ${user.email}, then press Connect again.`,
      });
    };
    window.addEventListener('focus', onReturn);
    document.addEventListener('visibilitychange', onReturn);
    return () => {
      window.removeEventListener('focus', onReturn);
      document.removeEventListener('visibilitychange', onReturn);
    };
  }, [awaitingBrowser, google, user.email]);

  // The Tauri app reports how the link went once the browser hands back.
  useEffect(() => {
    const onResult = (e: Event) => {
      const { ok, message } = (e as CustomEvent<GoogleLinkResult>).detail;
      setAwaitingBrowser(false);
      setMsg({ kind: ok ? 'success' : 'error', text: message });
    };
    window.addEventListener(GOOGLE_LINK_RESULT_EVENT, onResult);
    return () => window.removeEventListener(GOOGLE_LINK_RESULT_EVENT, onResult);
  }, []);

  const connectGoogle = async () => {
    if (linking) return;
    setLinking(true);
    setMsg(null);
    try {
      const link = await createGoogleLink();
      if (googleAuthOpensBrowser) setReturnPath('/profile');
      await startGoogleAuth({ link });
      if (googleAuthOpensBrowser) {
        setMsg({ kind: 'info', text: `Finish in your browser with the Google account for ${user.email}.` });
        setAwaitingBrowser(true);
        setLinking(false);
      }
    } catch (err) {
      setMsg({ kind: 'error', text: authErrorMessage(err, err instanceof Error ? err.message : undefined) });
      setLinking(false);
    }
  };

  return (
    <>
      <MethodRow
        title="Google"
        detail={google ? 'Connected' : 'Not connected'}
        action={!google && (
          <button type="button" style={{ ...button(), opacity: linking ? 0.6 : 1 }} onClick={connectGoogle} disabled={linking}>
            {linking ? 'Opening…' : 'Connect'}
          </button>
        )}
      />
      <MethodRow title="Email and password" detail={password ? 'Password set' : 'No password yet'} />
      {msg && <Notice kind={msg.kind}>{msg.text}</Notice>}
    </>
  );
}

function Sessions() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const everywhere = async () => {
    if (busy || !(await confirmAction({
      title: 'Sign out everywhere?',
      message: 'You’ll be signed out of Nexora on every device, including this one.',
      confirmLabel: 'Sign out',
    }))) return;
    setBusy(true);
    setError(null);
    try {
      await signOutEverywhere(router);
    } catch (err) {
      setError(authErrorMessage(err));
      setBusy(false);
    }
  };

  return (
    <>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <button type="button" style={button()} onClick={() => signOut(router)} disabled={busy}>
          Sign out
        </button>
        <button type="button" style={{ ...button('danger'), opacity: busy ? 0.6 : 1 }} onClick={everywhere} disabled={busy}>
          {busy ? 'Signing out…' : 'Sign out of all devices'}
        </button>
      </div>
      {error && <Notice kind="error">{error}</Notice>}
    </>
  );
}

/** The home's saved Wi-Fi (owners and admins): what new devices are offered
 *  during setup. Only its name is shown; it can be changed or forgotten. */
function HomeWifiSection() {
  const [loaded, setLoaded] = useState(false);
  const [canSave, setCanSave] = useState(false);
  const [wifi, setWifi] = useState<SavedWifi | null>(null);
  const [editing, setEditing] = useState(false);
  const [ssid, setSsid] = useState('');
  const [pass, setPass] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  useEffect(() => {
    getHomeWifi().then(h => { setWifi(h.wifi); setCanSave(h.canSave); setLoaded(true); });
  }, []);

  if (!loaded) return <p style={{ color: '#6a6775', margin: 0 }}>Loading…</p>;
  if (!canSave) {
    return <p style={{ color: '#938f9e', margin: 0, fontSize: 14 }}>Saving your Wi-Fi isn’t available on this server.</p>;
  }

  const startEdit = () => { setSsid(wifi?.ssid ?? ''); setPass(''); setEditing(true); setError(null); setDone(null); };

  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (!ssid.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await saveHomeWifi({ ssid: ssid.trim(), pass });
      setWifi({ ssid: ssid.trim(), pass });
      setEditing(false);
      setDone('Saved. New devices will be offered this network.');
    } catch (err) {
      setError(authErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const forget = async () => {
    if (busy || !(await confirmAction({
      title: 'Forget your home’s Wi-Fi?',
      message: 'New devices will ask for the network again. Devices already set up keep theirs.',
      confirmLabel: 'Forget',
    }))) return;
    setBusy(true);
    setError(null);
    try {
      await forgetHomeWifi();
      setWifi(null);
      setDone('Forgotten.');
    } catch (err) {
      setError(authErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <p style={{ color: '#938f9e', margin: 0, fontSize: 14, lineHeight: 1.5 }}>
        New devices are offered this network during setup, so nobody has to type it. It’s stored encrypted.
        Devices already set up keep the network they have: to move one, use Devices → Wi‑Fi setup over Bluetooth.
      </p>
      {editing ? (
        <form onSubmit={save} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <span style={label}>Network name</span>
            <input style={input} value={ssid} onChange={e => setSsid(e.target.value)} autoComplete="off" autoCapitalize="none" spellCheck={false} maxLength={32} disabled={busy} autoFocus />
          </label>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <span style={label}>Password</span>
            <input style={input} type="password" value={pass} onChange={e => setPass(e.target.value)} autoComplete="off" maxLength={64} disabled={busy} />
          </label>
          <div style={{ display: 'flex', gap: 8 }}>
            <button type="submit" style={{ ...button('primary'), opacity: busy || !ssid.trim() ? 0.6 : 1 }} disabled={busy || !ssid.trim()}>
              {busy ? 'Saving…' : 'Save'}
            </button>
            <button type="button" style={button()} onClick={() => setEditing(false)} disabled={busy}>Cancel</button>
          </div>
        </form>
      ) : (
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
          <span style={{ flex: 1, minWidth: 0, fontSize: 15, color: wifi ? '#e6e4ec' : '#6a6775', overflowWrap: 'anywhere' }}>
            {wifi ? wifi.ssid : 'No network saved'}
          </span>
          <button type="button" style={button()} onClick={startEdit} disabled={busy}>{wifi ? 'Change' : 'Add'}</button>
          {wifi && <button type="button" style={button('danger')} onClick={forget} disabled={busy}>Forget</button>}
        </div>
      )}
      {error && <Notice kind="error">{error}</Notice>}
      {done && !editing && <Notice kind="success">{done}</Notice>}
    </>
  );
}

/** Deleting the account. A home others share needs a choice first: hand it
 *  to one of them, or delete it for everyone. */
function DeleteAccount({ user }: { user: User }) {
  const router = useRouter();
  const [plan, setPlan] = useState<DeletionPlan | null>(null);
  const [choices, setChoices] = useState<Record<string, HomeChoice>>({});
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const open = async () => {
    setBusy(true);
    setError(null);
    try {
      const p = await getDeletionPlan();
      // Handing over to the first member is the gentle default.
      setChoices(Object.fromEntries(p.homes.map(h => [h.home_id, { action: 'transfer', to: h.members[0].user_id }])));
      setPlan(p);
    } catch (err) {
      setError(authErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  if (!plan) {
    return (
      <>
        <p style={{ margin: 0, fontSize: 14, color: '#938f9e', lineHeight: 1.5 }}>
          Permanently deletes your account and the rooms, devices, commands and automations in your home.
        </p>
        <div>
          <button type="button" style={{ ...button('danger'), opacity: busy ? 0.6 : 1 }} onClick={open} disabled={busy}>
            {busy ? 'Loading…' : 'Delete account…'}
          </button>
        </div>
        {error && <Notice kind="error">{error}</Notice>}
      </>
    );
  }

  const needsSignIn = !plan.needs_password && !plan.recent_sign_in;
  const handedTo = plan.homes.flatMap(h => {
    const c = choices[h.home_id];
    const m = c?.action === 'transfer' ? h.members.find(x => x.user_id === c.to) : undefined;
    return m ? [`${h.name} goes to ${m.name || m.email}.`] : [];
  });
  const deletedShared = plan.homes.filter(h => choices[h.home_id]?.action === 'delete').map(h => `${h.name} is deleted for everyone in it.`);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    if (plan.needs_password && !password) return setError('Enter your password.');
    if (!(await confirmAction({
      title: 'Delete your account?',
      message: ['This can’t be undone.', ...handedTo, ...deletedShared].join(' '),
      confirmLabel: 'Delete account',
      typeToConfirm: 'DELETE',
    }))) return;
    setBusy(true);
    setError(null);
    try {
      await deleteAccount(router, plan.needs_password ? password : undefined, choices);
    } catch (err) {
      setError(authErrorMessage(err));
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit} style={{ display: 'flex', flexDirection: 'column', gap: 14 }} noValidate>
      {plan.homes.map(h => {
        const c = choices[h.home_id];
        const set = (next: HomeChoice) => setChoices(prev => ({ ...prev, [h.home_id]: next }));
        const others = h.members.length === 1 ? '1 other person' : `${h.members.length} other people`;
        return (
          <fieldset key={h.home_id} style={{ border: '1px solid #2d2c33', borderRadius: 12, padding: 14, margin: 0, display: 'flex', flexDirection: 'column', gap: 10 }}>
            <legend style={{ ...label, padding: '0 6px' }}>{h.name} · shared with {others}</legend>
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 14, color: '#e6e4ec', flexWrap: 'wrap' }}>
              <input
                type="radio" name={`home-${h.home_id}`} checked={c?.action === 'transfer'}
                onChange={() => set({ action: 'transfer', to: h.members[0].user_id })}
              />
              Hand it over to
              <select
                style={{ ...input, width: 'auto', flex: '1 1 140px', padding: '7px 10px', fontSize: 14 }}
                value={c?.action === 'transfer' ? c.to : h.members[0].user_id}
                onChange={e => set({ action: 'transfer', to: e.target.value })}
                aria-label={`New owner of ${h.name}`}
              >
                {h.members.map(m => <option key={m.user_id} value={m.user_id}>{m.name || m.email}</option>)}
              </select>
            </label>
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 14, color: '#e6e4ec' }}>
              <input
                type="radio" name={`home-${h.home_id}`} checked={c?.action === 'delete'}
                onChange={() => set({ action: 'delete' })}
              />
              Delete it for everyone
            </label>
          </fieldset>
        );
      })}
      {plan.needs_password && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <input type="email" autoComplete="username" value={user.email} readOnly hidden />
          <label style={label} htmlFor="profile-delete-password">Your password</label>
          <input
            id="profile-delete-password" style={input} type="password" autoComplete="current-password"
            maxLength={PASSWORD_MAX_LENGTH} value={password} onChange={e => setPassword(e.target.value)}
          />
        </div>
      )}
      {needsSignIn && (
        <Notice kind="info">For your security, sign in again first. You can delete your account for a few minutes after.</Notice>
      )}
      {error && <Notice kind="error">{error}</Notice>}
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        {needsSignIn ? (
          <button type="button" style={button('primary')} onClick={() => signOut(router, { returnTo: '/profile' })}>
            Sign in again
          </button>
        ) : (
          <button type="submit" style={{ ...button('danger'), opacity: busy ? 0.6 : 1 }} disabled={busy}>
            {busy ? 'Deleting…' : 'Delete my account'}
          </button>
        )}
        <button type="button" style={button()} onClick={() => { setPlan(null); setError(null); }} disabled={busy}>
          Cancel
        </button>
      </div>
    </form>
  );
}

/** Account details, sign-in methods, password, and sign-out. */
export default function ProfileScreen() {
  const isWide = useIsWide();
  const { user, isLoading } = useGetUser();
  const since = memberSince(user?.created_at);

  return (
    <div
      style={{
        background: '#151419', width: '100%', fontFamily: font,
        ...(isWide
          ? { minHeight: '100dvh' }
          : { height: '100dvh', display: 'flex', flexDirection: 'column', overflow: 'hidden' }),
      }}
    >
      {isWide && <NavBar />}

      <div style={{ flex: 1, overflowY: isWide ? undefined : 'auto' }}>
        <div style={{
          maxWidth: 560, margin: '0 auto', display: 'flex', flexDirection: 'column', gap: 16,
          padding: isWide
            ? '28px 24px 48px'
            : 'calc(26px + env(safe-area-inset-top, 0px)) 16px calc(28px + env(safe-area-inset-bottom, 0px))',
        }}>
          <h1 style={{ fontSize: isWide ? 22 : 19, fontWeight: 600, color: '#fff', margin: 0 }}>Profile</h1>

          {isLoading || !user ? (
            <p style={{ color: '#6a6775', margin: 0 }}>Loading…</p>
          ) : (
            <>
              <section style={{ ...card, flexDirection: 'row', alignItems: 'center', gap: 16 }}>
                <Avatar user={user} />
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontSize: 18, fontWeight: 600, color: '#fff', overflowWrap: 'anywhere' }}>{user.name}</div>
                  <div style={{ fontSize: 14, color: '#938f9e', overflowWrap: 'anywhere' }}>{user.email}</div>
                  {since && <div style={{ fontSize: 12.5, color: '#6a6775', marginTop: 2 }}>Member since {since}</div>}
                </div>
              </section>

              <section style={card} aria-labelledby="profile-details">
                <h2 id="profile-details" style={sectionTitle}>Details</h2>
                <NameForm user={user} />
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <span style={label}>Email</span>
                  <span style={{ fontSize: 15, color: '#938f9e', overflowWrap: 'anywhere' }}>{user.email}</span>
                </div>
              </section>

              <section style={card} aria-labelledby="profile-methods">
                <h2 id="profile-methods" style={sectionTitle}>Sign-in methods</h2>
                <SignInMethods user={user} />
              </section>

              <section style={card} aria-labelledby="profile-password">
                <h2 id="profile-password" style={sectionTitle}>
                  {user.auth_methods?.password ? 'Change password' : 'Add a password'}
                </h2>
                {!user.auth_methods?.password && (
                  <Notice kind="info">
                    Add a password to also sign in with {user.email}. For your security this works only shortly after signing in.
                  </Notice>
                )}
                <PasswordForm user={user} />
              </section>

              {canManage(user) && (
                <section style={card} aria-labelledby="profile-wifi">
                  <h2 id="profile-wifi" style={sectionTitle}>Home Wi‑Fi</h2>
                  <HomeWifiSection />
                </section>
              )}

              <section style={card} aria-labelledby="profile-sessions">
                <h2 id="profile-sessions" style={sectionTitle}>Sessions</h2>
                <Sessions />
              </section>

              <section style={card} aria-labelledby="profile-delete">
                <h2 id="profile-delete" style={sectionTitle}>Delete account</h2>
                <DeleteAccount user={user} />
              </section>
            </>
          )}
        </div>
      </div>

      {!isWide && <MobileTabBar />}
    </div>
  );
}
