'use client';

// Password-less dev/demo login. The backend only serves these endpoints when
// NEXORA_DEV_LOGIN is set, so on a normal deployment `enabled` stays false and
// the login screen renders exactly as before.

import { useCallback, useEffect, useState } from 'react';
import { isNative, storeSessionToken } from '@/lib/mobileSession';

const API_BASE_URL = process.env.NEXT_PUBLIC_API_URL;

export type UseDevLogin = {
  /** True once the backend confirms dev login is switched on. */
  enabled: boolean;
  email: string;
  setEmail: (v: string) => void;
  busy: boolean;
  error: string | null;
  submit: () => Promise<void>;
};

export function useDevLogin(redirectTo: string): UseDevLogin {
  const [enabled, setEnabled] = useState(false);
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch(`${API_BASE_URL}/auth/dev-login`, { credentials: 'include' })
      .then((r) => (r.ok ? r.json() : { enabled: false }))
      .then((d) => {
        if (!cancelled) setEnabled(Boolean(d?.enabled));
      })
      .catch(() => {
        // Backend unreachable or endpoint absent — stay hidden.
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const submit = useCallback(async () => {
    const value = email.trim();
    if (!value || busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`${API_BASE_URL}/auth/dev-login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ email: value }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error ?? `login failed (${res.status})`);
      // Native clients authenticate with a Bearer token; the browser uses the
      // session cookie the response already set.
      if (isNative() && data?.token) await storeSessionToken(data.token);
      window.location.href = redirectTo;
    } catch (e) {
      console.error('[dev-login] failed:', e);
      setError(e instanceof Error ? e.message : 'login failed');
      setBusy(false);
    }
  }, [email, busy, redirectTo]);

  return { enabled, email, setEmail, busy, error, submit };
}
