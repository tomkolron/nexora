'use client';

// People in a shared home: members, roles, limits and invite links
// (backend/src/homes). See lib/home for what each role may do.

import useSWR, { mutate } from 'swr';
import { api } from './api';
import type { AccessRule, HomeRole } from './home';

export type HomeMember = {
  user_id: string;
  name: string;
  email: string;
  profile_picture: string | null;
  role: HomeRole;
  /** Shown to the owner and admins, and to each member for themselves. */
  access: AccessRule[];
  joined_at: string;
};

export type HomePeople = {
  home_id: string;
  name: string;
  your_role: HomeRole;
  members: HomeMember[];
};

export type Invite = {
  id: string;
  /** Always set on new invites; null only on ones made before email was required. */
  email: string | null;
  role: Exclude<HomeRole, 'owner'>;
  access: AccessRule[];
  created_at: string;
  expires_at: string;
};

/** A new (or resent) invite. Normally emailed to the invitee (`sent`); only
 *  a server without email hands the link back to share. */
export type CreatedInvite = Invite & { sent: boolean; url?: string; token?: string };

export type JoinProblem = {
  error: 'wrong_account' | 'own_home' | 'already_member' | 'has_own_home';
  message: string;
};

export type InvitePreview = {
  home_name: string;
  invited_by: string | null;
  role: Exclude<HomeRole, 'owner'>;
  email: string | null;
  /** The invited address already has a Nexora account (sign in to join). */
  has_account: boolean;
  expires_at: string;
  /** Present when signed in. */
  signed_in_as?: string;
  /** Why this account can't join; null when it can. Present when signed in. */
  join_problem?: JoinProblem | null;
};

const MEMBERS_KEY = '/home/members';
const INVITES_KEY = '/home/invites';

/** Everyone in this account's home; pass `enabled: false` to skip the request. */
export function useHomePeople(enabled = true) {
  const { data, error, isLoading, mutate: reload } = useSWR<HomePeople>(enabled ? MEMBERS_KEY : null, async (url: string) => (await api.get(url)).data);
  return { people: data, error, isLoading, reload };
}

/** Pending invites; pass `enabled: false` for accounts that can't see them. */
export function useInvites(enabled: boolean) {
  const { data, error, isLoading, mutate: reload } = useSWR<Invite[]>(enabled ? INVITES_KEY : null, async (url: string) => (await api.get(url)).data);
  return { invites: data ?? [], error, isLoading, reload };
}

export async function createInvite(input: { role: Invite['role']; email: string; access: AccessRule[] }): Promise<CreatedInvite> {
  const res = await api.post<CreatedInvite>(INVITES_KEY, { ...input, email: input.email.trim() });
  await mutate(INVITES_KEY);
  return res.data;
}

/** Emails a pending invite again, with a new link (the old one stops working). */
export async function resendInvite(id: string): Promise<CreatedInvite> {
  const res = await api.post<CreatedInvite>(`${INVITES_KEY}/${id}/resend`);
  await mutate(INVITES_KEY);
  return res.data;
}

export async function revokeInvite(id: string): Promise<void> {
  await api.delete(`${INVITES_KEY}/${id}`);
  await mutate(INVITES_KEY);
}

export async function updateMember(userId: string, change: { role?: Invite['role']; access?: AccessRule[] }): Promise<void> {
  await api.put(`${MEMBERS_KEY}/${userId}`, change);
  await mutate(MEMBERS_KEY);
}

/** Removes someone from the home; `'me'` leaves it. */
export async function removeMember(userId: string | 'me'): Promise<void> {
  await api.delete(`${MEMBERS_KEY}/${userId}`);
  await mutate(MEMBERS_KEY);
}

export async function previewInvite(token: string): Promise<InvitePreview> {
  return (await api.get<InvitePreview>(`/invites/${encodeURIComponent(token)}`)).data;
}

/** Joins the home; afterwards every cached response belongs to the old home. */
export async function acceptInvite(token: string): Promise<void> {
  await api.post(`/invites/${encodeURIComponent(token)}/accept`);
  await mutate(() => true, undefined, { revalidate: true });
}

/** "No thanks": the invite stops working. */
export async function declineInvite(token: string): Promise<void> {
  await api.post(`/invites/${encodeURIComponent(token)}/decline`);
}
