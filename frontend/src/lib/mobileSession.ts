// Web session backend for the shared @nexora/ui session adapter.
// On web the backend sets an httpOnly session cookie, so there is no
// client-side token to manage: isNative() is false and the token methods are
// no-ops (the API client authenticates via the cookie with withCredentials).
// Native session storage lives in the Tauri app (app/), not here.

import { configureSession } from '@nexora/ui';

export const isNative = () => false;

export async function storeSessionToken(_token: string): Promise<void> {}

export async function getSessionToken(): Promise<string | null> {
  return null;
}

export async function clearSessionToken(): Promise<void> {}

// Wire up the shared adapter so @nexora/ui/lib/api and LogoutButton work.
configureSession({ isNative, storeSessionToken, getSessionToken, clearSessionToken });
