'use client';
// Where an invite link lands (/invite?token=…): says who invited you to which
// home, gets you signed up or signed in, joins the home, then points you to
// the app. Public: the token in the link is the invitation.

import { useEffect, useState } from 'react';
import NextLink from 'next/link';
import { useRouter } from 'next/navigation';
import NexoraLogo from '@/components/NexoraLogo';
import { api, type User } from '@/lib/api';
import { isNative } from '@/lib/mobileSession';
import { setReturnPath, signOut } from '../lib/auth';
import { apiErrorMessage } from '../lib/apiError';
import { ROLE_DESCRIPTION, ROLE_LABEL } from '../lib/home';
import { type InvitePreview, acceptInvite, previewInvite } from '../lib/people';
import styles from '../components/LoginSignup.module.css';

type State =
  | { phase: 'loading' }
  | { phase: 'gone'; message: string }
  | { phase: 'ready'; invite: InvitePreview; me: User | null }
  | { phase: 'joined'; invite: InvitePreview };

export default function InviteScreen() {
  const router = useRouter();
  const [token, setToken] = useState('');
  const [state, setState] = useState<State>({ phase: 'loading' });
  const [joining, setJoining] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const t = new URLSearchParams(window.location.search).get('token') ?? '';
    setToken(t);
    if (!t) {
      setState({ phase: 'gone', message: 'This link is missing its invite. Open the full link you were sent.' });
      return;
    }
    let live = true;
    Promise.all([
      previewInvite(t),
      // Not useGetUser: signed out is a normal state here, not a reason to
      // leave for /login.
      api.get<User>('/users/me').then(r => r.data).catch(() => null),
    ])
      .then(([invite, me]) => { if (live) setState({ phase: 'ready', invite, me }); })
      .catch(e => {
        if (live) setState({ phase: 'gone', message: apiErrorMessage(e, 'This invite couldn’t be opened. Ask for a new one.') });
      });
    return () => { live = false; };
  }, []);

  const here = `/invite?token=${encodeURIComponent(token)}`;
  const goAuth = (path: '/signup' | '/login') => {
    // Back here after signing up or in, to finish joining.
    setReturnPath(here);
    router.push(path);
  };

  const join = async () => {
    if (state.phase !== 'ready') return;
    setJoining(true);
    setError(null);
    try {
      await acceptInvite(token);
      setState({ phase: 'joined', invite: state.invite });
    } catch (e) {
      setError(apiErrorMessage(e, 'Couldn’t join. Try again.'));
    } finally {
      setJoining(false);
    }
  };

  const card = (children: React.ReactNode) => (
    <div className={styles.root}>
      <div className={styles.card}>
        <div className={styles.logo}><NexoraLogo size="lg" /></div>
        {children}
      </div>
    </div>
  );

  if (state.phase === 'loading') {
    return card(<p className={styles.description}>Opening your invite…</p>);
  }

  if (state.phase === 'gone') {
    return card(
      <>
        <div className={styles.heading}>
          <h1 className={styles.title}>This invite can’t be used</h1>
          <p className={styles.description}>{state.message}</p>
        </div>
        <p className={styles.switch}><NextLink href="/login">Go to sign in</NextLink></p>
      </>,
    );
  }

  const { invite } = state;
  const role = ROLE_LABEL[invite.role].toLowerCase();

  if (state.phase === 'joined') {
    return card(
      <>
        <div className={styles.heading}>
          <h1 className={styles.title}>You’re in</h1>
          <p className={styles.description}>
            Welcome to {invite.home_name}. You can now use it as {role === 'admin' ? 'an' : 'a'} {role}.
          </p>
        </div>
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

  const { me } = state;
  return card(
    <>
      <div className={styles.heading}>
        <h1 className={styles.title}>Join {invite.home_name}</h1>
        <p className={styles.description}>
          {invite.invited_by ? `${invite.invited_by} invited you` : 'You’ve been invited'} as {role === 'admin' ? 'an' : 'a'} {role}.
        </p>
      </div>
      <p className={styles.hint} style={{ margin: 0 }}>{ROLE_DESCRIPTION[invite.role]}</p>
      {invite.email_hint && (
        <p className={styles.hint} style={{ margin: 0 }}>This invite is for <strong>{invite.email_hint}</strong>.</p>
      )}

      {error && <p className={styles.error} role="alert">{error}</p>}

      {me ? (
        <>
          <button type="button" className={styles.primary} onClick={join} disabled={joining} aria-busy={joining}>
            {joining ? 'Joining…' : `Join as ${me.name || me.email}`}
          </button>
          <p className={styles.switch}>
            Not you?{' '}
            <button type="button" className={styles.linkButton} onClick={() => signOut(router, { returnTo: here })}>
              Use another account
            </button>
          </p>
        </>
      ) : (
        <>
          <button type="button" className={styles.primary} onClick={() => goAuth('/signup')}>Create an account</button>
          <p className={styles.switch}>
            Already have one?{' '}
            <button type="button" className={styles.linkButton} onClick={() => goAuth('/login')}>Sign in</button>
          </p>
        </>
      )}
    </>,
  );
}
