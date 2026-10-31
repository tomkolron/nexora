'use client';

import { useEffect, useState, type FormEvent } from 'react';
import NextLink from 'next/link';
import { useRouter } from 'next/navigation';
import NexoraLogo from '@/components/NexoraLogo';
import PasswordPolicy from '@/components/PasswordPolicy';
import { googleAuthOpensBrowser, startGoogleAuth } from '@/lib/googleAuth';
import { isNative } from '@/lib/mobileSession';
import {
  type LoginChallenge, OAUTH_ERROR_MESSAGES, SIGNED_IN_EVENT, authErrorCode, authErrorMessage, loginWithPassword,
  resendLoginCode, signupWithPassword, startSignup, takeReturnPath, verifyLoginCode,
} from '../lib/auth';
import EmailCodeField from './EmailCodeField';
import { PASSWORD_MAX_LENGTH, passwordProblem } from '../lib/passwordPolicy';
import styles from './LoginSignup.module.css';

const GoogleIcon = ({ className }: { className?: string }) => (
  <svg width="18" height="18" viewBox="0 0 18 18" className={className} aria-hidden>
    <path fill="#4285F4" d="M16.51 8H8.98v3h4.3c-.18 1-.74 1.48-1.6 2.04v2.01h2.6a7.8 7.8 0 0 0 2.38-5.88c0-.57-.05-.66-.15-1.18z"/>
    <path fill="#34A353" d="M8.98 17c2.16 0 3.97-.72 5.3-1.94l-2.6-2a4.8 4.8 0 0 1-7.18-2.54H1.83v2.07A8 8 0 0 0 8.98 17z"/>
    <path fill="#FBBC05" d="M4.5 10.52a4.8 4.8 0 0 1 0-3.04V5.41H1.83a8 8 0 0 0 0 7.18z"/>
    <path fill="#EA4335" d="M8.98 4.18c1.17 0 2.23.4 3.06 1.2l2.3-2.3A8 8 0 0 0 1.83 5.4L4.5 7.49a4.77 4.77 0 0 1 4.48-3.31z"/>
  </svg>
);

export type AuthMode = 'login' | 'signup';

/** Sign-in and sign-up screen: Google plus email + password. */
export default function LoginSignup({ mode = 'login' }: { mode?: AuthMode }) {
  const router = useRouter();
  const isSignup = mode === 'signup';
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [waitingForGoogle, setWaitingForGoogle] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // Step two: the code emailed to the address. Sign-up: proves the address
  // (when the server verifies addresses). Sign-in: a device that isn't
  // remembered (`challenge` holds the proof the password was right).
  const [codeStep, setCodeStep] = useState(false);
  const [code, setCode] = useState('');
  const [challenge, setChallenge] = useState<LoginChallenge | null>(null);
  const [remember, setRemember] = useState(false);

  useEffect(() => {
    // TauriInit fires this when the Google code exchange fails.
    const reset = () => setWaitingForGoogle(false);
    window.addEventListener('nexora:oauth-failed', reset);
    return () => window.removeEventListener('nexora:oauth-failed', reset);
  }, []);

  useEffect(() => {
    // The web Google callback redirects here with ?auth_error=<code>.
    const params = new URLSearchParams(window.location.search);
    // Invite links send people here with their address filled in.
    const prefill = params.get('email');
    if (prefill) setEmail(prefill);
    const code = params.get('auth_error');
    if (code) setError(OAUTH_ERROR_MESSAGES[code] ?? "Google sign-in didn't finish. Try again.");
  }, []);

  const busy = submitting || waitingForGoogle;

  const handleGoogle = async () => {
    if (busy) return;
    setError(null);
    setWaitingForGoogle(true);
    try {
      await startGoogleAuth();
      // On web the page is navigating away; keep the button disabled.
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setWaitingForGoogle(false);
    }
  };

  /** Off to the app once a sign-in, or a sign-up, has succeeded. */
  const goToApp = () => {
    const next = takeReturnPath() ?? '/dashboard';
    if (isNative()) {
      window.dispatchEvent(new CustomEvent(SIGNED_IN_EVENT));
      router.replace(next);
    } else {
      // Full navigation, like the Google redirect, so every provider starts
      // from the new session.
      window.location.href = next;
    }
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setError(null);
    setNotice(null);
    if (codeStep) {
      if (code.length !== 6) return setError('Enter the 6-digit code from the email.');
    } else {
      if (!email.trim()) return setError('Enter your email address.');
      if (!password) return setError('Enter your password.');
      if (isSignup) {
        const problem = passwordProblem(password, email);
        if (problem) return setError(problem);
      }
    }
    setSubmitting(true);
    try {
      if (!isSignup && challenge) {
        await verifyLoginCode(challenge, code, remember);
      } else if (!isSignup) {
        const needsCode = await loginWithPassword(email, password, remember);
        if (needsCode) {
          setChallenge(needsCode);
          setCodeStep(true);
          setCode('');
          setPassword('');
          setSubmitting(false);
          return;
        }
      } else if (codeStep) {
        await signupWithPassword(name, email, password, code);
      } else if ((await startSignup(email)) === 'email') {
        setCodeStep(true);
        setCode('');
        setSubmitting(false);
        return;
      } else {
        // This server doesn't verify addresses: sign up in one step.
        await signupWithPassword(name, email, password);
      }
      goToApp();
    } catch (err) {
      if (authErrorCode(err) === 'challenge_expired') {
        // Took too long, or the password changed meanwhile: start over.
        setChallenge(null);
        setCodeStep(false);
      }
      setError(authErrorMessage(err));
      // Sign-up keeps the password so a wrong code doesn't mean typing it again.
      if (!isSignup) setPassword('');
      setSubmitting(false);
    }
  };

  const resendCode = async () => {
    if (busy) return;
    setError(null);
    setNotice(null);
    setSubmitting(true);
    try {
      if (challenge) await resendLoginCode(challenge);
      else await startSignup(email);
      setCode('');
      setNotice('We sent a new code. Only the newest one works.');
    } catch (err) {
      setError(authErrorMessage(err));
    } finally {
      setSubmitting(false);
    }
  };

  const changeEmail = () => {
    setCodeStep(false);
    setChallenge(null);
    setCode('');
    setError(null);
    setNotice(null);
  };

  if (codeStep) {
    return (
      <div className={styles.root}>
        <div className={styles.card}>
          <div className={styles.logo}>
            <NexoraLogo size="lg" />
          </div>
          <div className={styles.heading}>
            <h1 className={styles.title}>Check your email</h1>
            <p className={styles.description}>
              {challenge ? (
                <>This device isn’t remembered, so we sent a 6-digit code to <strong>{email.trim()}</strong>. Enter it to finish signing in.</>
              ) : (
                <>We sent a 6-digit code to <strong>{email.trim()}</strong>. Enter it to finish creating your account.</>
              )}
            </p>
          </div>
          <form className={styles.form} onSubmit={handleSubmit} noValidate>
            <EmailCodeField value={code} onChange={setCode} disabled={busy} autoFocus />
            {challenge && <RememberBox checked={remember} onChange={setRemember} disabled={busy} />}
            {error && <p className={styles.error} role="alert">{error}</p>}
            {notice && <p className={styles.notice} role="status">{notice}</p>}
            <button type="submit" className={styles.primary} disabled={busy} aria-busy={submitting}>
              {submitting ? 'Working…' : challenge ? 'Sign in' : 'Create account'}
            </button>
          </form>
          <div className={styles.secondaryRow}>
            <button type="button" className={styles.linkButton} onClick={resendCode} disabled={busy}>Send a new code</button>
            <button type="button" className={styles.linkButton} onClick={changeEmail} disabled={busy}>
              {challenge ? 'Back' : 'Use a different email'}
            </button>
          </div>
          <p className={styles.hint}>Can’t find it? Check your spam folder. The code expires in 10 minutes.</p>
        </div>
      </div>
    );
  }

  return (
    <div className={styles.root}>
      <div className={styles.card}>
        <div className={styles.logo}>
          <NexoraLogo size="lg" />
        </div>

        <div className={styles.heading}>
          <h1 className={styles.title}>{isSignup ? 'Create your account' : 'Welcome back'}</h1>
          <p className={styles.description}>
            {isSignup ? 'Set up Nexora to control your home' : 'Sign in to control your home'}
          </p>
        </div>

        <button
          type="button"
          onClick={handleGoogle}
          className={styles.button}
          disabled={busy}
          aria-busy={waitingForGoogle}
          data-waiting={waitingForGoogle ? 'true' : 'false'}
        >
          <GoogleIcon className={styles.googleIcon} />
          {waitingForGoogle && googleAuthOpensBrowser ? 'Waiting for browser…' : 'Continue with Google'}
        </button>
        {waitingForGoogle && googleAuthOpensBrowser && (
          <button type="button" className={styles.linkButton} onClick={() => setWaitingForGoogle(false)}>
            Cancel
          </button>
        )}

        <div className={styles.divider}>or</div>

        <form className={styles.form} onSubmit={handleSubmit} noValidate>
          {isSignup && (
            <div className={styles.field}>
              <label className={styles.label} htmlFor="auth-name">
                Name <span className={styles.optional}>(optional)</span>
              </label>
              <input
                id="auth-name" className={styles.input} type="text" autoComplete="name"
                maxLength={80} value={name} onChange={e => setName(e.target.value)} disabled={busy}
              />
            </div>
          )}
          <div className={styles.field}>
            <label className={styles.label} htmlFor="auth-email">Email</label>
            <input
              id="auth-email" className={styles.input} type="email" autoComplete="email"
              inputMode="email" autoCapitalize="none" spellCheck={false} required
              value={email} onChange={e => setEmail(e.target.value)} disabled={busy}
            />
          </div>
          <div className={styles.field}>
            <div className={styles.labelRow}>
              <label className={styles.label} htmlFor="auth-password">Password</label>
              {!isSignup && <NextLink href="/reset-password" className={styles.labelLink}>Forgot password?</NextLink>}
            </div>
            <div className={styles.inputWrap}>
              <input
                id="auth-password" className={styles.input}
                type={showPassword ? 'text' : 'password'}
                autoComplete={isSignup ? 'new-password' : 'current-password'}
                maxLength={PASSWORD_MAX_LENGTH} required
                value={password} onChange={e => setPassword(e.target.value)} disabled={busy}
              />
              <button
                type="button" className={styles.reveal}
                onClick={() => setShowPassword(s => !s)}
                aria-label={showPassword ? 'Hide password' : 'Show password'}
                aria-pressed={showPassword}
              >
                {showPassword ? 'Hide' : 'Show'}
              </button>
            </div>
            {isSignup && <PasswordPolicy password={password} email={email} />}
          </div>
          {!isSignup && <RememberBox checked={remember} onChange={setRemember} disabled={busy} />}

          {error && <p className={styles.error} role="alert">{error}</p>}

          <button type="submit" className={styles.primary} disabled={busy} aria-busy={submitting}>
            {submitting
              ? (isSignup ? 'Continuing…' : 'Signing in…')
              : (isSignup ? 'Continue' : 'Sign in')}
          </button>
        </form>

        {!isSignup && (
          <p className={styles.hint}>
            Signed up with Google? Continue with Google, then add a password from your profile.
          </p>
        )}

        <p className={styles.switch}>
          {isSignup ? (
            <>Already have an account? <NextLink href="/login">Sign in</NextLink></>
          ) : (
            <>New to Nexora? <NextLink href="/signup">Create an account</NextLink></>
          )}
        </p>
      </div>
    </div>
  );
}

/** "Remember this device for 2 weeks": skips the emailed sign-in code here until then. */
function RememberBox({ checked, onChange, disabled }: { checked: boolean; onChange: (v: boolean) => void; disabled: boolean }) {
  return (
    <label className={styles.checkRow}>
      <input type="checkbox" checked={checked} onChange={e => onChange(e.target.checked)} disabled={disabled} />
      <span>Remember this device for 2 weeks</span>
    </label>
  );
}
