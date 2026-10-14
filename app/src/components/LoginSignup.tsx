'use client';

import { useState, useEffect } from 'react';
import NexoraLogo from '@/components/NexoraLogo';
import { openUrl } from '@tauri-apps/plugin-opener';
import { invoke } from '@tauri-apps/api/core';
import { useDevLogin, type UseDevLogin } from '@nexora/ui/lib/devLogin';
import styles from './LoginSignup.module.css';

const API_BASE_URL = process.env.NEXT_PUBLIC_API_URL;
const OAUTH_COMPLETE_URL = process.env.NEXT_PUBLIC_OAUTH_COMPLETE_URL;

// Detect mobile at runtime from the webview user-agent.
// The Tauri Android webview always includes "Android" in the UA string.
// This avoids @tauri-apps/plugin-os which reads window.__TAURI_OS_PLUGIN_INTERNALS__
// synchronously and can fail before the Tauri runtime has injected it.
function isMobilePlatform(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /android/i.test(navigator.userAgent) || /iphone|ipad|ipod/i.test(navigator.userAgent);
}

const GoogleIcon = ({ className }: { className?: string }) => (
  <svg width="18" height="18" viewBox="0 0 18 18" className={className}>
    <path fill="#4285F4" d="M16.51 8H8.98v3h4.3c-.18 1-.74 1.48-1.6 2.04v2.01h2.6a7.8 7.8 0 0 0 2.38-5.88c0-.57-.05-.66-.15-1.18z"/>
    <path fill="#34A353" d="M8.98 17c2.16 0 3.97-.72 5.3-1.94l-2.6-2a4.8 4.8 0 0 1-7.18-2.54H1.83v2.07A8 8 0 0 0 8.98 17z"/>
    <path fill="#FBBC05" d="M4.5 10.52a4.8 4.8 0 0 1 0-3.04V5.41H1.83a8 8 0 0 0 0 7.18z"/>
    <path fill="#EA4335" d="M8.98 4.18c1.17 0 2.23.4 3.06 1.2l2.3-2.3A8 8 0 0 0 1.83 5.4L4.5 7.49a4.77 4.77 0 0 1 4.48-3.31z"/>
  </svg>
);

export default function LoginSignup() {
  const [waiting, setWaiting] = useState(false);
  const devLogin = useDevLogin('/');

  useEffect(() => {
    const reset = () => setWaiting(false);
    window.addEventListener('nexora:oauth-failed', reset);
    return () => window.removeEventListener('nexora:oauth-failed', reset);
  }, []);

  const handleGoogleLogin = async () => {
    if (waiting) return;
    if (isMobilePlatform()) {
      const url = `${API_BASE_URL}/auth/google/login?tauri=true`;
      try {
        setWaiting(true);
        await openUrl(url);
      } catch (e) {
        console.error('[login] openUrl failed:', e);
        setWaiting(false);
      }
    } else {
      const baseUrl = `${API_BASE_URL}/auth/google/login`;
      const successUrl =
        OAUTH_COMPLETE_URL ?? `${window.location.origin}/auth/oauth-complete`;
      const errorUrl = `${successUrl}${successUrl.includes('?') ? '&' : '?'}status=error`;
      try {
        setWaiting(true);
        await invoke('start_oauth_and_open', { baseUrl, successUrl, errorUrl });
      } catch (e) {
        console.error('[login] start_oauth_and_open failed:', e);
        setWaiting(false);
      }
    }
  };

  return (
    <div className={styles.root}>
      <div className={styles.card}>
        <div className={styles.logo}>
          <NexoraLogo size="lg" />
        </div>

        <p className={styles.description}>
          Sign in to control your home
        </p>

        <GoogleButton onClick={handleGoogleLogin} waiting={waiting} />

        {devLogin.enabled && (
          <>
            <div className={styles.divider}>or</div>
            <DevLoginForm {...devLogin} />
          </>
        )}
      </div>
    </div>
  );
}

/** Dev/demo only: any email gets a session. Hidden unless the backend says so. */
export function DevLoginForm({ email, setEmail, busy, error, submit }: UseDevLogin) {
  return (
    <form
      className={styles.devForm}
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <input
        className={styles.devInput}
        type="email"
        inputMode="email"
        autoComplete="email"
        placeholder="you@example.com"
        aria-label="Email address"
        value={email}
        onChange={(e) => setEmail(e.target.value)}
        disabled={busy}
      />
      <button type="submit" className={styles.button} disabled={busy || !email.trim()}>
        {busy ? 'Signing in…' : 'Continue with email'}
      </button>
      {error && <p className={styles.devError}>{error}</p>}
      <p className={styles.devHint}>Dev login — no password, creates the account if new.</p>
    </form>
  );
}

function GoogleButton({ onClick, waiting }: { onClick: () => void; waiting?: boolean }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={styles.button}
      disabled={waiting}
      aria-busy={waiting}
      data-waiting={waiting ? 'true' : 'false'}
    >
      <GoogleIcon className={styles.googleIcon} />
      {waiting ? 'Waiting for browser…' : 'Continue with Google'}
    </button>
  );
}
