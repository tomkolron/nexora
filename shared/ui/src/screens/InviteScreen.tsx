'use client';
// Where an emailed invite link lands (/invite?token=…). Someone new to Nexora
// creates their account right here and is in the home straight away (the
// link proves their address). Someone who already has an account signs in
// and is asked whether to join. Either can decline. Public: the token in the
// link is the invitation, and it only ever goes to the invitee's inbox.

import { useEffect, useState, type FormEvent } from 'react';
import NextLink from 'next/link';
import { useRouter } from 'next/navigation';
import NexoraLogo from '@/components/NexoraLogo';
import PasswordPolicy from '@/components/PasswordPolicy';
import { api, type User } from '@/lib/api';
import { isNative } from '@/lib/mobileSession';
import { setReturnPath, signOut, signupFromInvite } from '../lib/auth';
import { apiErrorMessage } from '../lib/apiError';
import { ROLE_DESCRIPTION, ROLE_LABEL } from '../lib/home';
import { PASSWORD_MAX_LENGTH, passwordProblem } from '../lib/passwordPolicy';
import { type InvitePreview, acceptInvite, declineInvite, previewInvite } from '../lib/people';
import styles from '../components/LoginSignup.module.css';
import { confirmAction } from '../components/ConfirmDialog';

type State =
  | { phase: 'loading' }
  | { phase: 'gone'; message: string }
  | { phase: 'ready'; invite: InvitePreview; me: User | null }
  | { phase: 'joined'; invite: InvitePreview }
  | { phase: 'declined'; invite: InvitePreview };

const withArticle = (role: string) => `${/^[aeiou]/i.test(role) ? 'an' : 'a'} ${role}`;

export default function InviteScreen() {
  const router = useRouter();
  const [token, setToken] = useState('');
  const [state, setState] = useState<State>({ phase: 'loading' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const t = new URLSearchParams(window.location.search).get('token') ?? '';
    setToken(t);
    if (!t) {
      setState({ phase: 'gone', message: 'This link is missing its invite. Open the full link from the email.' });
      return;
    }
    let live = true;
    // Who's signed in first: the preview then says whether this account can join.
    api.get<User>('/users/me').then(r => r.data).catch(() => null)
      .then(async me => ({ me, invite: await previewInvite(t) }))
      .then(({ me, invite }) => { if (live) setState({ phase: 'ready', invite, me }); })
      .catch(e => {
        if (live) setState({ phase: 'gone', message: apiErrorMessage(e, 'This invite couldn’t be opened. Ask for a new one.') });
      });
    return () => { live = false; };
  }, []);

  const here = `/invite?token=${encodeURIComponent(token)}`;

  const card = (children: React.ReactNode) => (
    <div className={styles.root}>
      <div className={styles.card}>
        <div className={styles.logo}><NexoraLogo size="lg" /></div>
        {children}
      </div>
    </div>
  );
  const heading = (title: string, description: React.ReactNode) => (
    <div className={styles.heading}>
      <h1 className={styles.title}>{title}</h1>
      <p className={styles.description}>{description}</p>
    </div>
  );
  const errorLine = error && <p className={styles.error} role="alert">{error}</p>;

  if (state.phase === 'loading') {
    return card(<p className={styles.description}>Opening your invite…</p>);
  }

  if (state.phase === 'gone') {
    return card(
      <>
        {heading('This invite can’t be used', state.message)}
        <p className={styles.switch}><NextLink href="/login">Go to sign in</NextLink></p>
      </>,
    );
  }

  const { invite } = state;
  const role = ROLE_LABEL[invite.role].toLowerCase();
  const who = invite.invited_by ? `${invite.invited_by} invited you` : 'You’ve been invited';

  if (state.phase === 'declined') {
    return card(
      <>
        {heading('Invite declined', `You won’t join ${invite.home_name}. If you change your mind, ask for a new invite.`)}
        <p className={styles.switch}><NextLink href="/">Go to Nexora</NextLink></p>
      </>,
    );
  }

  if (state.phase === 'joined') {
    return card(
      <>
        {heading('You’re in', `Welcome to ${invite.home_name}. You can now use it as ${withArticle(role)}.`)}
        {!isNative() && (
          <div style={{ width: '100%', display: 'flex', flexDirection: 'column', gap: 10 }}>
            <NextLink href="/download" className={styles.button} style={{ textDecoration: 'none' }}>
              Get the Nexora app
            </NextLink>
            <p className={styles.hint}>
              The app controls devices faster and works on your phone. You can also keep using Nexora right here.
            </p>
          </div>
        )}
        <button type="button" className={styles.primary} onClick={() => { window.location.href = '/dashboard'; }}>
          Open {invite.home_name}
        </button>
      </>,
    );
  }

  const run = async (action: () => Promise<void>, onDone: () => void, fallback: string) => {
    setBusy(true);
    setError(null);
    try {
      await action();
      onDone();
    } catch (e) {
      setError(apiErrorMessage(e, fallback));
    } finally {
      setBusy(false);
    }
  };
  const decline = async () => {
    if (!(await confirmAction({
      title: `Decline the invite to ${invite.home_name}?`,
      message: 'The link will stop working.',
      confirmLabel: 'Decline',
    }))) return;
    run(() => declineInvite(token), () => setState({ phase: 'declined', invite }), 'Couldn’t decline. Try again.');
  };
  const declineLink = (
    <p className={styles.switch}>
      Not for you?{' '}
      <button type="button" className={styles.linkButton} onClick={decline} disabled={busy}>Decline</button>
    </p>
  );

  const { me } = state;

  // Signed in: just ask.
  if (me) {
    const problem = invite.join_problem;
    if (problem) {
      return card(
        <>
          {heading(`Join ${invite.home_name}`, problem.message)}
          {problem.error === 'wrong_account' ? (
            <>
              <p className={styles.hint} style={{ margin: 0 }}>
                You’re signed in as <strong>{me.email}</strong>; this invite is for <strong>{invite.email}</strong>.
              </p>
              <button type="button" className={styles.primary} onClick={() => signOut(router, { returnTo: here })}>
                Use {invite.email ?? 'another account'}
              </button>
            </>
          ) : (
            <p className={styles.switch}><NextLink href="/dashboard">Back to your home</NextLink></p>
          )}
          {declineLink}
        </>,
      );
    }
    return card(
      <>
        {heading(`Join ${invite.home_name}?`, `${who} as ${withArticle(role)}.`)}
        <p className={styles.hint} style={{ margin: 0 }}>{ROLE_DESCRIPTION[invite.role]}</p>
        {errorLine}
        <button
          type="button" className={styles.primary} disabled={busy} aria-busy={busy}
          onClick={() => run(() => acceptInvite(token), () => setState({ phase: 'joined', invite }), 'Couldn’t join. Try again.')}
        >
          {busy ? 'Joining…' : 'Join'}
        </button>
        <button type="button" className={styles.button} disabled={busy} onClick={decline}>Decline</button>
      </>,
    );
  }

  // Signed out, with an account: sign in, then come back here to be asked.
  if (invite.has_account) {
    return card(
      <>
        {heading(`Join ${invite.home_name}`, `${who} as ${withArticle(role)}.`)}
        <p className={styles.hint} style={{ margin: 0 }}>{ROLE_DESCRIPTION[invite.role]}</p>
        <p className={styles.hint} style={{ margin: 0 }}>
          <strong>{invite.email}</strong> already has a Nexora account. Sign in with it to join.
        </p>
        <button
          type="button" className={styles.primary}
          onClick={() => { setReturnPath(here); router.push(`/login?email=${encodeURIComponent(invite.email ?? '')}`); }}
        >
          Sign in to join
        </button>
        {declineLink}
      </>,
    );
  }

  // New to Nexora: create the account here, and join with it.
  return card(<InviteSignup invite={invite} token={token} who={who} role={role} declineLink={declineLink} onJoined={() => setState({ phase: 'joined', invite })} />);
}

function InviteSignup({ invite, token, who, role, declineLink, onJoined }: {
  invite: InvitePreview;
  token: string;
  who: string;
  role: string;
  declineLink: React.ReactNode;
  onJoined: () => void;
}) {
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const email = invite.email ?? '';

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    const problem = passwordProblem(password, email);
    if (problem) {
      setError(problem);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await signupFromInvite(token, name, password);
      onJoined();
    } catch (err) {
      setError(apiErrorMessage(err, 'Couldn’t create your account. Try again.'));
      setBusy(false);
    }
  };

  return (
    <>
      <div className={styles.heading}>
        <h1 className={styles.title}>Join {invite.home_name}</h1>
        <p className={styles.description}>
          {who} as {withArticle(role)}. Create your Nexora account to join; it takes a few seconds.
        </p>
      </div>
      <p className={styles.hint} style={{ margin: 0 }}>{ROLE_DESCRIPTION[invite.role]}</p>
      <form className={styles.form} onSubmit={submit} noValidate>
        <div className={styles.field}>
          <label className={styles.label} htmlFor="invite-email">Email</label>
          <input id="invite-email" className={styles.input} type="email" value={email} readOnly aria-readonly style={{ opacity: 0.75 }} />
        </div>
        <div className={styles.field}>
          <label className={styles.label} htmlFor="invite-name">
            Name <span className={styles.optional}>(optional)</span>
          </label>
          <input
            id="invite-name" className={styles.input} type="text" autoComplete="name" maxLength={80}
            value={name} onChange={e => setName(e.target.value)} disabled={busy}
          />
        </div>
        <div className={styles.field}>
          <label className={styles.label} htmlFor="invite-password">Password</label>
          <div className={styles.inputWrap}>
            <input
              id="invite-password" className={styles.input} type={showPassword ? 'text' : 'password'}
              autoComplete="new-password" maxLength={PASSWORD_MAX_LENGTH} required
              value={password} onChange={e => setPassword(e.target.value)} disabled={busy}
            />
            <button
              type="button" className={styles.reveal} onClick={() => setShowPassword(s => !s)}
              aria-label={showPassword ? 'Hide password' : 'Show password'} aria-pressed={showPassword}
            >
              {showPassword ? 'Hide' : 'Show'}
            </button>
          </div>
          <PasswordPolicy password={password} email={email} />
        </div>
        {error && <p className={styles.error} role="alert">{error}</p>}
        <button type="submit" className={styles.primary} disabled={busy} aria-busy={busy}>
          {busy ? 'Creating your account…' : 'Create account and join'}
        </button>
      </form>
      {declineLink}
    </>
  );
}
