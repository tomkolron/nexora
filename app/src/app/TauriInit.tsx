'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { getCurrent, onOpenUrl } from '@tauri-apps/plugin-deep-link';
import { storeSessionToken, getSessionToken } from '@/lib/mobileSession';
import { setupTauriMutations } from '@/lib/localMutations';

// Wire up local-first mutation adapter once at module load.
setupTauriMutations();

const SYNC_INTERVAL_MS = 15_000;
const SYNC_COMPLETE_EVENT = 'nexora:sync-complete';

/**
 * Handles Tauri OAuth callbacks (desktop local TCP + mobile deep link).
 * Extracted into its own Client Component so the root layout can be a
 * Server Component and not break Next.js static export prerendering.
 */
export default function TauriInit() {
  const router = useRouter();

  useEffect(() => {
    const apiBase = (process.env.NEXT_PUBLIC_API_URL ?? '').replace(/\/$/, '');
    let syncing = false;

    const runSync = async (label: string, base = apiBase) => {
      if (!base || syncing) return;
      const token = await getSessionToken();
      if (!token) return;
      syncing = true;
      try {
        const status = await invoke<string>('sync_now', { apiBase: base, token });
        if (status !== 'Offline') {
          window.dispatchEvent(new CustomEvent(SYNC_COMPLETE_EVENT));
        }
      } catch (e) {
        console.warn(`[sync] ${label} sync failed:`, e);
      } finally {
        syncing = false;
      }
    };

    // On cold start, sync if we already have a session token.
    runSync('cold-start');

    const syncTimer = window.setInterval(() => runSync('poll'), SYNC_INTERVAL_MS);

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
          const url = `${base.replace(/\/$/, '')}/exchange?code=${encodeURIComponent(code)}`;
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
              // Initial sync in the background — don't block navigation.
              runSync('initial', base);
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
      // Notify the login page so it can re-enable the button.
      window.dispatchEvent(new CustomEvent('nexora:oauth-failed'));
      router.replace('/login');
    }

    function handleDeepLinkUrls(urls: string[]) {
      const url = urls.find((u) => u.startsWith('com.nexora.app://callback'));
      if (!url) return;
      const code = new URL(url).searchParams.get('code');
      if (code) handleCode(code);
    }

    // Mobile cold start: app was launched by the deep link intent — onOpenUrl
    // does not fire for this case; getCurrent() reads the launch intent directly.
    getCurrent().then((urls) => {
      if (urls) handleDeepLinkUrls(urls);
    }).catch(() => {});

    // Desktop dev: local HTTP callback server emits this event.
    const unlistenOAuth = listen<string>('oauth://callback', (e) => handleCode(e.payload));

    // Mobile warm start: app was already running; OS delivers the deep link via
    // onNewIntent (Android) / openURL (iOS), which emits deep-link://new-url.
    const unlistenDeepLink = onOpenUrl(handleDeepLinkUrls);

    return () => {
      window.clearInterval(syncTimer);
      unlistenOAuth.then((fn) => fn());
      unlistenDeepLink.then((fn) => fn());
    };
  }, [router]);

  return null;
}
