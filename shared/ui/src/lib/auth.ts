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

type SessionResponse = {
  token: string;
  user: { id: string; name: string; email: string };
  device_token?: string;
  /** "Remember this device for 2 weeks" (see rememberTrustedToken). */
  trusted_token?: string;
};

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
  link_session_mismatch:
    'Connecting Google has to be finished where it was started, while signed in to that Nexora account. Press Connect again from your profile.',
  link_unsupported: 'Connect Google from the Nexora app or website.',
  google_email_unverified:
    "Your Google account's email address isn't verified. Verify it with Google, or sign up with email and password instead.",
};

// Device token: proof that this device signed in to an email before, which
// exempts it from the per-email brute-force slowdown (see the backend's
// login_throttle). Not a credential. The web app gets it as an httpOnly
// cookie; the native app keeps it here and sends it with each sign-in.
const DEVICE_TOKEN_KEY = 'nexora:device-tokens';

function deviceTokens(): Record<string, string> {
  try {
    return JSON.parse(localStorage.getItem(DEVICE_TOKEN_KEY) ?? '{}') as Record<string, string>;
  } catch {
    return {};
  }
}

function rememberDeviceToken(email: string, token: string | undefined) {
  if (!isNative() || !token) return;
  try {
    localStorage.setItem(DEVICE_TOKEN_KEY, JSON.stringify({ ...deviceTokens(), [email]: token }));
  } catch {
    /* storage unavailable: the device just isn't remembered */
  }
}

const deviceTokenFor = (email: string) => (isNative() ? deviceTokens()[email] : undefined);

// "Remember this device for 2 weeks": a password sign-in from here skips the
// emailed code until it expires. A credential, unlike the device token: the
// web app gets it as an httpOnly cookie; the native app keeps it here.
const TRUSTED_TOKEN_KEY = 'nexora:trusted-tokens';

function trustedTokens(): Record<string, string> {
  try {
    return JSON.parse(localStorage.getItem(TRUSTED_TOKEN_KEY) ?? '{}') as Record<string, string>;
  } catch {
    return {};
  }
}

function rememberTrustedToken(email: string, token: string | undefined) {
  if (!isNative() || !token) return;
  try {
    localStorage.setItem(TRUSTED_TOKEN_KEY, JSON.stringify({ ...trustedTokens(), [email]: token }));
  } catch {
    /* storage unavailable: the code is just asked for again */
  }
}

const trustedTokenFor = (email: string) => (isNative() ? trustedTokens()[email] : undefined);

async function adoptSession(token: string) {
  if (isNative()) await storeSessionToken(token);
}

/** Drop every cached API response — they belong to the previous session. */
async function clearApiCache() {
  await mutate(() => true, undefined, { revalidate: false });
}

/** Keeps the session (and device token) a sign-in, sign-up or password reset returned. */
async function adoptSignIn(res: { data: SessionResponse }) {
  rememberDeviceToken(res.data.user.email, res.data.device_token);
  rememberTrustedToken(res.data.user.email, res.data.trusted_token);
  await adoptSession(res.data.token);
  await clearApiCache();
}

/** The second step of a sign-in: the code emailed to the account. */
export type LoginChallenge = { challenge: string };

/**
 * Signs in with a password. Resolves to `null` when signed in, or to a
 * challenge when this device isn't remembered and the server emailed a code
 * (finish with `verifyLoginCode`). `remember` asks to skip the code on this
 * device for two weeks.
 */
export async function loginWithPassword(email: string, password: string, remember = false): Promise<LoginChallenge | null> {
  const key = email.trim().toLowerCase();
  const res = await api.post<SessionResponse | { verification: 'email_code'; challenge: string }>('/auth/login', {
    email: email.trim(),
    password,
    remember,
    device_token: deviceTokenFor(key),
    trusted_token: trustedTokenFor(key),
  });
  if (res.status === 202 && 'challenge' in res.data) return { challenge: res.data.challenge };
  await adoptSignIn(res as { data: SessionResponse });
  return null;
}

export async function verifyLoginCode(challenge: LoginChallenge, code: string, remember: boolean): Promise<void> {
  const res = await api.post<SessionResponse>('/auth/login/verify', { challenge: challenge.challenge, code, remember });
  await adoptSignIn(res);
}

export async function resendLoginCode(challenge: LoginChallenge): Promise<void> {
  await api.post('/auth/login/resend', { challenge: challenge.challenge });
}

/**
 * Step one of sign-up: the server emails a code to `email`. Resolves to
 * `'none'` when the server doesn't verify addresses (email isn't set up
 * there), in which case `signupWithPassword` needs no code.
 */
export async function startSignup(email: string): Promise<'email' | 'none'> {
  const res = await api.post<{ verification?: string }>('/auth/signup/start', { email: email.trim() });
  return res.data.verification === 'none' ? 'none' : 'email';
}

/** Sign-up from an emailed invite link: the account is created and joins the
 *  home in one step (the link proves the address, so no code). */
export async function signupFromInvite(token: string, name: string, password: string): Promise<void> {
  const res = await api.post<SessionResponse>(`/invites/${encodeURIComponent(token)}/signup`, {
    name: name.trim() || undefined,
    password,
  });
  await adoptSignIn(res);
}

export async function signupWithPassword(name: string, email: string, password: string, code?: string): Promise<void> {
  const res = await api.post<SessionResponse>('/auth/signup', {
    name: name.trim() || undefined,
    email: email.trim(),
    password,
    code: code?.trim() || undefined,
  });
  await adoptSignIn(res);
}

/** Emails a reset code if `email` has an account (the answer is the same either way). */
export async function requestPasswordReset(email: string): Promise<void> {
  await api.post('/auth/password/forgot', { email: email.trim() });
}

/** Sets a new password with the emailed code, signs out every other session and signs in here. */
export async function resetPassword(email: string, code: string, newPassword: string): Promise<void> {
  const res = await api.post<SessionResponse>('/auth/password/reset', {
    email: email.trim(),
    code: code.trim(),
    new_password: newPassword,
  });
  await adoptSignIn(res);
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

/** A single-use id for `/auth/google/login?link=…` (connect Google). */
export async function createGoogleLink(): Promise<string> {
  const res = await api.post<{ link: string }>('/users/me/google/link');
  return res.data.link;
}

/** Codes with this prefix finish connecting Google instead of signing in. */
export const GOOGLE_LINK_CODE_PREFIX = 'link-';
/** Fired on window with `{ ok: boolean; message: string }` after a native link attempt. */
export const GOOGLE_LINK_RESULT_EVENT = 'nexora:google-link-result';
export type GoogleLinkResult = { ok: boolean; message: string };

/**
 * Native apps: finish connecting Google with the code the OAuth callback
 * sent back. It only works for the account this app is signed in to.
 */
export async function completeGoogleLink(code: string): Promise<GoogleLinkResult> {
  try {
    await api.post('/users/me/google/link/complete', { code });
    await mutate('/users/me');
    return { ok: true, message: 'Google connected.' };
  } catch (err) {
    return { ok: false, message: authErrorMessage(err, "Connecting Google didn't finish. Try again.") };
  }
}

// ── Where to go after the next sign-in ────────────────────────────────────────
// Sign-in normally lands on /dashboard. Flows that start elsewhere (Profile →
// "Sign in again", Profile → Connect Google in the Tauri app, whose result
// arrives through TauriInit) leave a return path here. Per tab, short-lived,
// and same-origin paths only.

const RETURN_KEY = 'nexora:return-after-sign-in';
const RETURN_TTL_MS = 15 * 60 * 1000;

function isLocalPath(path: string): boolean {
  return path.startsWith('/') && !path.startsWith('//') && !path.startsWith('/\\');
}

export function setReturnPath(path: string): void {
  if (!isLocalPath(path)) return;
  try {
    sessionStorage.setItem(RETURN_KEY, JSON.stringify({ path, at: Date.now() }));
  } catch {
    /* storage unavailable: fall back to the dashboard */
  }
}

/** The pending return path (cleared on read), or null. */
export function takeReturnPath(): string | null {
  try {
    const raw = sessionStorage.getItem(RETURN_KEY);
    if (!raw) return null;
    sessionStorage.removeItem(RETURN_KEY);
    const { path, at } = JSON.parse(raw) as { path?: unknown; at?: unknown };
    if (typeof path !== 'string' || typeof at !== 'number' || Date.now() - at > RETURN_TTL_MS) return null;
    return isLocalPath(path) ? path : null;
  } catch {
    return null;
  }
}

type Router = { replace: (href: string) => void };

/**
 * Sign out of this device. With `returnTo`, the next sign-in in this tab
 * comes back there instead of the dashboard.
 */
export async function signOut(router: Router, opts: { returnTo?: string } = {}): Promise<void> {
  if (opts.returnTo) setReturnPath(opts.returnTo);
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

// ── Deleting the account ─────────────────────────────────────────────────────

/** A home this account owns that others are in: it needs a choice. */
export interface SharedHomeChoice {
  home_id: string;
  name: string;
  members: { user_id: string; name: string; email: string }[];
}

export interface DeletionPlan {
  homes: SharedHomeChoice[];
  /** Else a sign-in within the last few minutes is needed. */
  needs_password: boolean;
  recent_sign_in: boolean;
}

export type HomeChoice = { action: 'transfer'; to: string } | { action: 'delete' };

export async function getDeletionPlan(): Promise<DeletionPlan> {
  return (await api.get<DeletionPlan>('/users/me/deletion')).data;
}

/** Deletes the account (see backend users/delete.rs) and signs out here. */
export async function deleteAccount(
  router: Router,
  password: string | undefined,
  homes: Record<string, HomeChoice>,
): Promise<void> {
  await api.post('/users/me/delete', { password: password || undefined, homes });
  if (isNative()) {
    await clearSessionToken();
    await clearApiCache();
    router.replace('/login');
  } else {
    // The response already cleared the cookie.
    window.location.href = '/login';
  }
}
