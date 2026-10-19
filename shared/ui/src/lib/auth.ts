'use client';

// Email + password auth, profile changes, and sign-out — shared by the web
// app and the Tauri app. Google sign-in differs per platform and lives in each
// app's `@/lib/googleAuth`.
//
// Sessions: the backend answers every sign-in with the session token in the
// body *and* as the web session cookie. The web app relies on the cookie; the
// native app stores the token (see `@/lib/mobileSession`) and sends it as a
// Bearer header.

import axios from 'axios';
import { mutate } from 'swr';
import { api } from './api';
import { clearSessionToken, isNative, storeSessionToken } from '@/lib/mobileSession';

const API_BASE_URL = process.env.NEXT_PUBLIC_API_URL;

/** Fired on window after a password sign-in on native, so the app can sync. */
export const SIGNED_IN_EVENT = 'nexora:signed-in';

type SessionResponse = { token: string; user: { id: string; name: string; email: string } };

/** The server's user-facing message for a failed auth request. */
export function authErrorMessage(err: unknown, fallback = 'Something went wrong. Try again.'): string {
  if (axios.isAxiosError(err)) {
    const message = (err.response?.data as { message?: unknown } | undefined)?.message;
    if (typeof message === 'string' && message) return message;
    if (!err.response) return "Can't reach the server. Check your connection and try again.";
    if (err.response.status === 429) return 'Too many attempts. Wait a minute and try again.';
  }
  return fallback;
}

/** The server's machine-readable error code (`error` field), if any. */
export function authErrorCode(err: unknown): string | undefined {
  if (!axios.isAxiosError(err)) return undefined;
  const code = (err.response?.data as { error?: unknown } | undefined)?.error;
  return typeof code === 'string' ? code : undefined;
}

/** Messages for the `auth_error` query parameter the Google callback sets. */
export const OAUTH_ERROR_MESSAGES: Record<string, string> = {
  account_exists:
    'An account with this email already uses password sign-in. Sign in with your email and password, then connect Google from your profile.',
  google_email_mismatch:
    'Your Google account must use the same email as your Nexora account. Choose that Google account and try again.',
  link_expired: 'That request to connect Google expired. Try again.',
};

async function adoptSession(token: string) {
  if (isNative()) await storeSessionToken(token);
}

/** Drop every cached API response — they belong to the previous session. */
async function clearApiCache() {
  await mutate(() => true, undefined, { revalidate: false });
}

export async function loginWithPassword(email: string, password: string): Promise<void> {
  const res = await api.post<SessionResponse>('/auth/login', { email: email.trim(), password });
  await adoptSession(res.data.token);
  await clearApiCache();
}

export async function signupWithPassword(name: string, email: string, password: string): Promise<void> {
  const res = await api.post<SessionResponse>('/auth/signup', {
    name: name.trim() || undefined,
    email: email.trim(),
    password,
  });
  await adoptSession(res.data.token);
  await clearApiCache();
}

/**
 * Set a first password (Google accounts, shortly after signing in) or change
 * the current one. Signs out every other session; this one gets a new token.
 */
export async function changePassword(newPassword: string, currentPassword?: string): Promise<void> {
  const res = await api.post<SessionResponse>('/users/me/password', {
    current_password: currentPassword || undefined,
    new_password: newPassword,
  });
  await adoptSession(res.data.token);
  await mutate('/users/me');
}

export async function updateProfileName(name: string): Promise<string> {
  const res = await api.put<{ name: string }>('/users/me', { name });
  await mutate('/users/me');
  return res.data.name;
}

/** A short-lived token for `/auth/google/login?link=…` (connect Google). */
export async function createGoogleLink(): Promise<string> {
  const res = await api.post<{ link: string }>('/users/me/google/link');
  return res.data.link;
}

type Router = { replace: (href: string) => void };

/** Sign out of this device. */
export async function signOut(router: Router): Promise<void> {
  if (isNative()) {
    await clearSessionToken();
    await clearApiCache();
    router.replace('/login');
  } else {
    // The cookie is httpOnly; only the server can clear it.
    window.location.href = `${API_BASE_URL}/auth/signout`;
  }
}

/** Revoke every session for this account, including this one. */
export async function signOutEverywhere(router: Router): Promise<void> {
  await api.post('/users/me/sessions/revoke');
  if (isNative()) {
    await clearSessionToken();
    await clearApiCache();
    router.replace('/login');
  } else {
    // The response already cleared the cookie.
    window.location.href = '/login';
  }
}
