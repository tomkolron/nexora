// Google sign-in for the web app: a top-level redirect through the backend,
// whose callback sets the session cookie. The Tauri app has its own version
// (system browser + deep link); shared/ui calls whichever `@/lib/googleAuth`
// the host app provides.

const API_BASE_URL = process.env.NEXT_PUBLIC_API_URL;

/**
 * Start Google sign-in. With `link` (from `createGoogleLink`), Google is
 * connected to the signed-in account instead. Resolves once the browser is
 * navigating away; rejects if it couldn't start.
 */
export async function startGoogleAuth(opts: { link?: string } = {}): Promise<void> {
  if (!API_BASE_URL) throw new Error('This build has no server address (NEXT_PUBLIC_API_URL is not set).');
  const query = opts.link ? `?link=${encodeURIComponent(opts.link)}` : '';
  window.location.href = `${API_BASE_URL}/auth/google/login${query}`;
}

/** Whether Google sign-in finishes in another window (and the UI should wait). */
export const googleAuthOpensBrowser = false;
