// Google sign-in for the Tauri app. Google won't sign in inside an embedded
// webview, so the flow runs in the system browser and comes back with a
// one-time code (desktop: a local callback server; Android: a deep link) that
// TauriInit exchanges for a session token.

import { openUrl } from '@tauri-apps/plugin-opener';
import { invoke } from '@tauri-apps/api/core';

const API_BASE_URL = process.env.NEXT_PUBLIC_API_URL;

// Detect mobile at runtime from the webview user-agent.
// The Tauri Android webview always includes "Android" in the UA string.
// This avoids @tauri-apps/plugin-os which reads window.__TAURI_OS_PLUGIN_INTERNALS__
// synchronously and can fail before the Tauri runtime has injected it.
function isMobilePlatform(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /android/i.test(navigator.userAgent) || /iphone|ipad|ipod/i.test(navigator.userAgent);
}

/**
 * Open Google sign-in in the system browser. With `link` (from
 * `createGoogleLink`), Google is connected to the signed-in account instead.
 * Resolves once the browser is open; the result arrives later via TauriInit.
 */
export async function startGoogleAuth(opts: { link?: string } = {}): Promise<void> {
  if (!API_BASE_URL) {
    throw new Error('This build has no server address (NEXT_PUBLIC_API_URL is not set). Set it in the repo-root .env.development and restart the app.');
  }
  const link = opts.link ? `link=${encodeURIComponent(opts.link)}` : '';
  if (isMobilePlatform()) {
    const url = `${API_BASE_URL}/auth/google/login?tauri=true${link ? `&${link}` : ''}`;
    try {
      await openUrl(url);
    } catch (e) {
      console.error('[login] openUrl failed:', e);
      throw new Error(`Couldn't open the browser: ${String(e)}`);
    }
  } else {
    // The Rust side appends its local callback port.
    const baseUrl = `${API_BASE_URL}/auth/google/login${link ? `?${link}` : ''}`;
    try {
      await invoke('start_oauth_and_open', { baseUrl });
    } catch (e) {
      console.error('[login] start_oauth_and_open failed:', e);
      throw new Error(`Couldn't start Google sign-in: ${String(e)}`);
    }
  }
}

/** Whether Google sign-in finishes in another window (and the UI should wait). */
export const googleAuthOpensBrowser = true;
