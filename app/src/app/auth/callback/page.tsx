'use client';

import { Suspense, useEffect, useRef } from 'react';
import { useSearchParams } from 'next/navigation';
import { storeSessionToken } from '@/lib/mobileSession';

function AuthCallbackContent() {
  const params = useSearchParams();
  const done = useRef(false);

  useEffect(() => {
    // Guard against React Strict Mode double-invocation consuming the single-use code twice.
    if (done.current) return;
    done.current = true;

    const code = params.get('code');
    if (!code) {
      window.location.href = '/login';
      return;
    }

    const apiBase = process.env.NEXT_PUBLIC_API_URL ?? '';
    fetch(`${apiBase}/exchange?code=${encodeURIComponent(code)}`)
      .then(async (r) => {
        if (!r.ok) throw new Error(`exchange ${r.status}`);
        return r.json();
      })
      .then(async ({ token }) => {
        if (token) {
          await storeSessionToken(token);
          window.location.href = '/';
        } else {
          window.location.href = '/login';
        }
      })
      .catch((err) => {
        console.error('[auth/callback] exchange failed:', err);
        window.location.href = '/login';
      });
  }, []);

  return (
    <div style={{
      minHeight: '100dvh', display: 'flex', alignItems: 'center', justifyContent: 'center',
      background: '#0e0f13', color: '#9aa1ad',
      fontFamily: 'var(--font-manrope, system-ui, sans-serif)', fontSize: 15,
    }}>
      Signing you in…
    </div>
  );
}

export default function AuthCallbackPage() {
  return (
    <Suspense fallback={
      <div style={{
        minHeight: '100dvh', display: 'flex', alignItems: 'center', justifyContent: 'center',
        background: '#0e0f13', color: '#9aa1ad',
        fontFamily: 'var(--font-manrope, system-ui, sans-serif)', fontSize: 15,
      }}>
        Signing you in…
      </div>
    }>
      <AuthCallbackContent />
    </Suspense>
  );
}
