'use client';

import { useState, type FormEvent } from 'react';
import NextLink from 'next/link';
import { useRouter } from 'next/navigation';
import NexoraLogo from '@/components/NexoraLogo';
import PasswordPolicy from '@/components/PasswordPolicy';
import { isNative } from '@/lib/mobileSession';
import {
  SIGNED_IN_EVENT, authErrorMessage, requestPasswordReset, resetPassword,
} from '../lib/auth';
import { PASSWORD_MAX_LENGTH, passwordProblem } from '../lib/passwordPolicy';
import EmailCodeField from './EmailCodeField';
import styles from './LoginSignup.module.css';

/** "Forgot password?": email a code, then choose a new password with it. */
export default function PasswordReset() {
  const router = useRouter();
  const [step, setStep] = useState<'email' | 'code'>('email');
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const sendCode = async () => {
    setError(null);
    setNotice(null);
    if (!email.trim()) return setError('Enter your email address.');
    setBusy(true);
    try {
      await requestPasswordReset(email);
      if (step === 'code') {
        setCode('');
        setNotice('We sent a new code. Only the newest one works.');
      }
      setStep('code');
    } catch (err) {
      setError(authErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    if (step === 'email') return sendCode();
    setError(null);
    setNotice(null);
    if (code.length !== 6) return setError('Enter the 6-digit code from the email.');
    const problem = passwordProblem(password, email);
    if (problem) return setError(problem);
    setBusy(true);
    try {
      await resetPassword(email, code, password);
      if (isNative()) {
        window.dispatchEvent(new CustomEvent(SIGNED_IN_EVENT));
        router.replace('/dashboard');
      } else {
        window.location.href = '/dashboard';
      }
    } catch (err) {
      setError(authErrorMessage(err));
      setBusy(false);
    }
  };

  return (
    <div className={styles.root}>
      <div className={styles.card}>
        <div className={styles.logo}>
          <NexoraLogo size="lg" />
        </div>

        <div className={styles.heading}>
          <h1 className={styles.title}>{step === 'email' ? 'Reset your password' : 'Check your email'}</h1>
          <p className={styles.description}>
            {step === 'email'
              ? 'Enter the email you sign in with and we’ll send you a code.'
              : <>If <strong>{email.trim()}</strong> has a Nexora account, we sent it a 6-digit code.</>}
          </p>
        </div>

        <form className={styles.form} onSubmit={handleSubmit} noValidate>
          {step === 'email' ? (
            <div className={styles.field}>
              <label className={styles.label} htmlFor="auth-email">Email</label>
              <input
                id="auth-email" className={styles.input} type="email" autoComplete="email"
                inputMode="email" autoCapitalize="none" spellCheck={false} required autoFocus
                value={email} onChange={e => setEmail(e.target.value)} disabled={busy}
              />
            </div>
          ) : (
            <>
              <EmailCodeField value={code} onChange={setCode} disabled={busy} autoFocus />
              <div className={styles.field}>
                <label className={styles.label} htmlFor="auth-password">New password</label>
                <div className={styles.inputWrap}>
                  <input
                    id="auth-password" className={styles.input}
                    type={showPassword ? 'text' : 'password'} autoComplete="new-password"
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
                <PasswordPolicy password={password} email={email} />
              </div>
            </>
          )}

          {error && <p className={styles.error} role="alert">{error}</p>}
          {notice && <p className={styles.notice} role="status">{notice}</p>}

          <button type="submit" className={styles.primary} disabled={busy} aria-busy={busy}>
            {busy ? 'Working…' : step === 'email' ? 'Send code' : 'Set new password'}
          </button>
        </form>

        {step === 'code' && (
          <>
            <div className={styles.secondaryRow}>
              <button type="button" className={styles.linkButton} onClick={sendCode} disabled={busy}>Send a new code</button>
              <button
                type="button" className={styles.linkButton} disabled={busy}
                onClick={() => { setStep('email'); setCode(''); setError(null); setNotice(null); }}
              >Use a different email</button>
            </div>
            <p className={styles.hint}>
              Setting a new password signs you out on your other devices. The code expires in 10 minutes.
            </p>
          </>
        )}

        <p className={styles.switch}>
          Remembered it? <NextLink href="/login">Sign in</NextLink>
        </p>
      </div>
    </div>
  );
}
