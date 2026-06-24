'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { listen } from '@tauri-apps/api/event';
import { onOpenUrl } from '@tauri-apps/plugin-deep-link';
import { storeSessionToken } from '@/lib/mobileSession';

/**
 * Handles Tauri OAuth callbacks (desktop local TCP + mobile deep link).
 * Extracted into its own Client Component so the root layout can be a
 * Server Component and not break Next.js static export prerendering.
 */
export default function TauriInit() {
  const router = useRouter();

  useEffect(() => {
    const apiBase = process.env.NEXT_PUBLIC_API_URL ?? '';

    async function handleCode(code: string) {
      const baseCandidates: string[] = [];
      if (apiBase) baseCandidates.push(apiBase);
      if (apiBase && apiBase.includes('localhost')) {
        try {
          const parsed = new URL(apiBase);
          parsed.hostname = '127.0.0.1';
          baseCandidates.push(parsed.toString().replace(/\/$/, ''));
        } catch (err) {
          console.error('[auth] failed to parse API base for fallback', err);
        }
      }
      if (baseCandidates.length === 0) baseCandidates.push('http://127.0.0.1:8080');

      let lastError: unknown = null;
      for (const base of baseCandidates) {
        try {
          const url = new URL(`/exchange?code=${encodeURIComponent(code)}`, base).toString();
          const res = await fetch(url);
          if (res.ok) {
            const { token } = await res.json();
            if (token) {
              try {
                await storeSessionToken(token);
              } catch (err) {
                console.error('[auth] storeSessionToken failed', err);
                throw err;
              }
              console.info('[auth] exchange succeeded via', base);
              router.replace('/dashboard');
              return;
            }
            console.error('[auth] exchange response without token', base);
          } else {
            const body = await res.text().catch(() => '<no body>');
            console.error('[auth] exchange failed', base, res.status, body);
          }
        } catch (err) {
          console.error('[auth] exchange request error', base, err);
          lastError = err;
        }
      }

      if (lastError) {
        console.error('[auth] all exchange attempts failed', lastError);
      }
      router.replace('/login');
    }

    // Desktop dev: local HTTP callback server emits this event.
    const unlistenOAuth = listen<string>('oauth://callback', (e) => handleCode(e.payload));

    // Production / mobile: OS delivers the com.nexora.app:// deep link.
    const unlistenDeepLink = onOpenUrl((urls) => {
      const url = urls.find((u) => u.startsWith('com.nexora.app://callback'));
      if (!url) return;
      const code = new URL(url).searchParams.get('code');
      if (code) handleCode(code);
    });

    return () => {
      unlistenOAuth.then((fn) => fn());
      unlistenDeepLink.then((fn) => fn());
    };
  }, [router]);

  return null;
}
