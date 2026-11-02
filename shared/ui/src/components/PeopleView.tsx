'use client';
// People: who shares this home, their roles and limits, and invite links.
// Owners and admins invite and manage; everyone sees who's here and can
// leave a home they were invited to. See lib/home and backend/src/homes.

import { useState } from 'react';
import { Check, Copy, Link2, LogOut, Mail, Send, Share2, Trash2, UserCog } from 'lucide-react';
import { type User, useGetUser } from '@/lib/api';
import { apiErrorMessage } from '../lib/apiError';
import { type AccessRule, type HomeRole, ROLE_DESCRIPTION, ROLE_LABEL, canManage } from '../lib/home';
import {
  type CreatedInvite, type HomeMember, type Invite, createInvite, removeMember, resendInvite, revokeInvite, updateMember,
  useHomePeople, useInvites,
} from '../lib/people';
import AccessEditor from './AccessEditor';
import { Button, C, Choice, Label, Note, Sheet, TextInput } from './AutomationUI';
import { AddFab, IconButton } from './IconButton';
import { PageHeader } from './PageHeader';
import { alpha, FONT, T } from '../tokens';
import { confirmAction } from './ConfirmDialog';

type MemberRole = Exclude<HomeRole, 'owner'>;

function Initial({ name }: { name: string }) {
  return (
    <span style={{
      width: 40, height: 40, borderRadius: '50%', flexShrink: 0, background: T.chip, color: T.text2,
      display: 'flex', alignItems: 'center', justifyContent: 'center', fontWeight: 600, fontSize: 15,
    }}>{(name.trim()[0] ?? '?').toUpperCase()}</span>
  );
}

function RoleChip({ role }: { role: HomeRole }) {
  const strong = role === 'owner' || role === 'admin';
  return (
    <span style={{
      fontSize: 11, fontWeight: 600, borderRadius: 999, padding: '3px 9px', flexShrink: 0,
      color: strong ? T.accent : T.text2, background: strong ? alpha(T.accent, 0.14) : T.chip,
    }}>{ROLE_LABEL[role]}</span>
  );
}

/** Roles this account may hand out: only the owner makes admins. */
function assignableRoles(me: User | undefined): MemberRole[] {
  return me?.home?.role === 'admin' ? ['member', 'guest'] : ['admin', 'member', 'guest'];
}

function RolePicker({ value, onChange, roles }: { value: MemberRole; onChange: (r: MemberRole) => void; roles: MemberRole[] }) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <Choice<MemberRole> value={value} onChange={onChange} options={roles.map(r => ({ value: r, label: ROLE_LABEL[r] }))} />
      <span style={{ fontSize: 13, color: C.muted, lineHeight: 1.5 }}>{ROLE_DESCRIPTION[value]}</span>
    </div>
  );
}

function daysLeft(iso: string): string {
  const days = Math.ceil((new Date(iso).getTime() - Date.now()) / 86_400_000);
  return days <= 1 ? 'expires within a day' : `expires in ${days} days`;
}

// ── Invite ───────────────────────────────────────────────────────────────────

function InviteSheet({ open, onClose, me }: { open: boolean; onClose: () => void; me: User | undefined }) {
  const roles = assignableRoles(me);
  const [role, setRole] = useState<MemberRole>('member');
  const [email, setEmail] = useState('');
  const [access, setAccess] = useState<AccessRule[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<CreatedInvite | null>(null);
  const [copied, setCopied] = useState(false);

  const close = () => {
    onClose();
    // Reset after the sheet has gone, so the link doesn't flash away.
    setTimeout(() => { setRole('member'); setEmail(''); setAccess([]); setCreated(null); setError(null); setCopied(false); }, 250);
  };

  const create = async () => {
    if (!email.trim()) {
      setError('Enter their email address: the invite is sent there.');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      setCreated(await createInvite({ role, email, access: role === 'admin' ? [] : access }));
    } catch (e) {
      setError(apiErrorMessage(e, 'Couldn’t create the invite. Try again.'));
    } finally {
      setSaving(false);
    }
  };

  const copy = async () => {
    if (!created?.url) return;
    try {
      await navigator.clipboard.writeText(created.url);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setError('Couldn’t copy. Select the link and copy it yourself.');
    }
  };

  const canShare = typeof navigator !== 'undefined' && typeof navigator.share === 'function';
  const share = () => {
    if (!created?.url) return;
    navigator.share({
      title: 'Join my Nexora home',
      text: `${me?.name ?? 'I'} invited you to ${me?.home?.owner_name ?? me?.name ?? 'my'}’s home on Nexora.`,
      url: created.url,
    }).catch(() => { /* dismissed */ });
  };

  return (
    <Sheet
      open={open}
      onClose={close}
      title={created ? (created.sent ? 'Invite sent' : 'Invite link ready') : 'Invite someone'}
      subtitle={created ? undefined : 'We’ll email them a link to join this home with their own account.'}
      maxWidth={560}
      footer={created ? (
        <Button kind="primary" full onClick={close}>Done</Button>
      ) : (
        <Button kind="primary" full onClick={create} disabled={saving}>{saving ? 'Sending…' : 'Send invite'}</Button>
      )}
    >
      {created?.sent ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div style={{
            display: 'flex', alignItems: 'center', gap: 12, padding: '14px 16px', borderRadius: 12,
            border: `1px solid ${C.border}`, background: C.raised,
          }}>
            <Mail size={18} color={T.accent} style={{ flexShrink: 0 }} aria-hidden />
            <span style={{ fontSize: 14.5, color: T.text, minWidth: 0, overflowWrap: 'anywhere' }}>
              We emailed an invite to <strong>{created.email}</strong>.
            </span>
          </div>
          <Note>
            The link in it works once and {daysLeft(created.expires_at)}. If they’re new to Nexora, it lets them create their
            account and join in one step; if they already have one, they sign in and join. You can resend or cancel it below.
          </Note>
        </div>
      ) : created ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div style={{
            display: 'flex', alignItems: 'center', gap: 10, padding: '12px 14px', borderRadius: 12,
            border: `1px solid ${C.border}`, background: C.raised,
          }}>
            <Link2 size={16} color={T.accent} style={{ flexShrink: 0 }} aria-hidden />
            <input
              readOnly value={created.url} aria-label="Invite link" onFocus={e => e.currentTarget.select()}
              style={{ flex: 1, minWidth: 0, border: 'none', background: 'transparent', color: T.text, fontFamily: FONT.mono, fontSize: 12.5, outline: 'none' }}
            />
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <Button kind="secondary" onClick={copy}>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                {copied ? <Check size={15} aria-hidden /> : <Copy size={15} aria-hidden />}{copied ? 'Copied' : 'Copy link'}
              </span>
            </Button>
            {canShare && (
              <Button kind="secondary" onClick={share}>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}><Share2 size={15} aria-hidden />Share…</span>
              </Button>
            )}
          </div>
          {error && <Note tone="error">{error}</Note>}
          <Note>
            This server can’t send email, so send the link to {created.email ?? 'them'} yourself. It works once and
            {' '}{daysLeft(created.expires_at)}{created.email ? `, and only for ${created.email}` : ''}.
          </Note>
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <Label>Role</Label>
            <RolePicker value={role} onChange={setRole} roles={roles} />
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <Label>Their email</Label>
            <TextInput type="email" inputMode="email" autoCapitalize="none" autoComplete="off" placeholder="name@example.com" value={email} onChange={e => setEmail(e.target.value)} />
            <span style={{ fontSize: 12.5, color: C.faint, lineHeight: 1.45 }}>The invite link is emailed here, and only this address can use it.</span>
          </div>
          {role !== 'admin' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <Label>What they can use</Label>
              <span style={{ fontSize: 12.5, color: C.faint, lineHeight: 1.45, marginTop: -4 }}>Everything by default. Make rooms or single devices view-only or hidden, for example for a child.</span>
              <AccessEditor value={access} onChange={setAccess} />
            </div>
          )}
          {error && <Note tone="error">{error}</Note>}
        </div>
      )}
    </Sheet>
  );
}

// ── Edit a member ────────────────────────────────────────────────────────────

function MemberSheet({ member, me, onClose }: { member: HomeMember | null; me: User | undefined; onClose: () => void }) {
  const [role, setRole] = useState<MemberRole>('member');
  const [access, setAccess] = useState<AccessRule[]>([]);
  const [loadedFor, setLoadedFor] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (member && loadedFor !== member.user_id) {
    setLoadedFor(member.user_id);
    setRole(member.role === 'owner' ? 'member' : member.role);
    setAccess(member.access);
    setError(null);
  }

  const save = async () => {
    if (!member) return;
    setSaving(true);
    setError(null);
    try {
      await updateMember(member.user_id, { role, access: role === 'admin' ? [] : access });
      onClose();
    } catch (e) {
      setError(apiErrorMessage(e, 'Couldn’t save. Try again.'));
    } finally {
      setSaving(false);
    }
  };

  const remove = async () => {
    if (!member || !(await confirmAction({
      title: `Remove ${member.name || member.email}?`,
      message: 'They’ll lose access to this home right away.',
      confirmLabel: 'Remove',
    }))) return;
    setSaving(true);
    try {
      await removeMember(member.user_id);
      onClose();
    } catch (e) {
      setError(apiErrorMessage(e, 'Couldn’t remove them. Try again.'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Sheet
      open={Boolean(member)}
      onClose={() => { onClose(); setLoadedFor(null); }}
      title={member?.name || member?.email || ''}
      subtitle={member?.email}
      maxWidth={560}
      footer={
        <div style={{ display: 'flex', gap: 10 }}>
          <Button kind="danger" onClick={remove} disabled={saving}>Remove</Button>
          <div style={{ flex: 1 }}><Button kind="primary" full onClick={save} disabled={saving}>{saving ? 'Saving…' : 'Save'}</Button></div>
        </div>
      }
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <Label>Role</Label>
          <RolePicker value={role} onChange={setRole} roles={assignableRoles(me)} />
        </div>
        {role !== 'admin' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <Label>What they can use</Label>
            <AccessEditor value={access} onChange={setAccess} />
          </div>
        )}
        {error && <Note tone="error">{error}</Note>}
      </div>
    </Sheet>
  );
}

// ── Page ─────────────────────────────────────────────────────────────────────

export default function PeopleView({ wide }: { wide: boolean }) {
  const { user } = useGetUser();
  const manager = canManage(user);
  const { people, error, isLoading } = useHomePeople();
  const { invites } = useInvites(manager);
  const [inviting, setInviting] = useState(false);
  const [editing, setEditing] = useState<HomeMember | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const isOwner = user?.home?.role === 'owner' || !user?.home;
  const canEdit = (m: HomeMember) =>
    manager && m.role !== 'owner' && m.user_id !== user?.id && (isOwner || m.role !== 'admin');

  const leave = async () => {
    if (!(await confirmAction({
      title: `Leave ${people?.name ?? 'this home'}?`,
      message: 'You’ll lose access until someone invites you again.',
      confirmLabel: 'Leave',
    }))) return;
    try {
      await removeMember('me');
      window.location.href = '/dashboard';
    } catch (e) {
      setActionError(apiErrorMessage(e, 'Couldn’t leave. Try again.'));
    }
  };

  const [resent, setResent] = useState<string | null>(null);
  const resend = async (inv: Invite) => {
    setActionError(null);
    try {
      const res = await resendInvite(inv.id);
      if (res.sent) {
        setResent(inv.id);
        setTimeout(() => setResent(r => (r === inv.id ? null : r)), 3000);
      } else if (res.url) {
        await navigator.clipboard?.writeText(res.url).catch(() => {});
        setActionError('This server can’t send email; a new link was copied to your clipboard.');
      }
    } catch (e) {
      setActionError(apiErrorMessage(e, 'Couldn’t resend the invite. Try again.'));
    }
  };

  const cancelInvite = async (inv: Invite) => {
    try {
      await revokeInvite(inv.id);
    } catch (e) {
      setActionError(apiErrorMessage(e, 'Couldn’t cancel the invite. Try again.'));
    }
  };

  const card: React.CSSProperties = { background: T.surface, border: `1px solid ${T.border}`, borderRadius: 16 };
  const row = (i: number): React.CSSProperties => ({
    display: 'flex', alignItems: 'center', gap: 14, padding: '14px 18px', flexWrap: 'wrap',
    borderTop: i === 0 ? 'none' : `1px solid ${T.hairline}`,
  });

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: wide ? 32 : 24 }}>
      <PageHeader
        title="People"
        wide={wide}
        description={people
          ? isOwner
            ? 'Everyone here shares your rooms, devices and automations. Invite family and housemates, and choose what each of them can use.'
            : `You’re ${people.your_role === 'admin' ? 'an admin' : `a ${ROLE_LABEL[people.your_role].toLowerCase()}`} in ${people.name}.`
          : undefined}
      />

      {(error || actionError) && <Note tone="error">{actionError ?? apiErrorMessage(error, 'Couldn’t load the people in this home.')}</Note>}
      {isLoading && <div style={{ color: T.faint }}>Loading…</div>}

      {people && (
        <section style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <h2 style={{ margin: 0, fontFamily: FONT.display, fontSize: 20, fontWeight: 600, letterSpacing: '-0.02em', color: T.text }}>
            {people.name}
            <span style={{ fontFamily: FONT.mono, fontSize: 12, color: T.faint, fontWeight: 400, marginLeft: 10 }}>{people.members.length}</span>
          </h2>
          <div style={card}>
            {people.members.map((m, i) => (
              <div key={m.user_id} style={row(i)}>
                <Initial name={m.name || m.email} />
                <div style={{ flex: '1 1 200px', minWidth: 0 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <span style={{ fontSize: 15, fontWeight: 600, color: T.text }}>{m.name || m.email}</span>
                    {m.user_id === user?.id && <span style={{ fontSize: 12, color: T.muted }}>(you)</span>}
                    <RoleChip role={m.role} />
                    {m.access.length > 0 && (
                      <span style={{ fontSize: 11, fontWeight: 600, color: T.warn, background: alpha(T.warn, 0.12), borderRadius: 999, padding: '3px 9px' }}>Limited</span>
                    )}
                  </div>
                  <div style={{ fontSize: 13, color: T.muted, marginTop: 3, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{m.email}</div>
                </div>
                {canEdit(m) && <IconButton icon={UserCog} label={`Edit ${m.name || m.email}`} onClick={() => setEditing(m)} />}
                {m.user_id === user?.id && m.role !== 'owner' && (
                  <Button kind="ghost" small onClick={leave}>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}><LogOut size={14} aria-hidden />Leave</span>
                  </Button>
                )}
              </div>
            ))}
          </div>
          {isOwner && people.members.length === 1 && (
            <Note>Only you so far. Tap + to invite someone by email; they’ll get a link to join with their own account.</Note>
          )}
        </section>
      )}

      {manager && invites.length > 0 && (
        <section style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <h2 style={{ margin: 0, fontFamily: FONT.display, fontSize: 20, fontWeight: 600, letterSpacing: '-0.02em', color: T.text }}>Waiting to join</h2>
          <div style={card}>
            {invites.map((inv, i) => (
              <div key={inv.id} style={row(i)}>
                <span style={{
                  width: 40, height: 40, borderRadius: '50%', flexShrink: 0, border: `1px dashed ${T.borderStrong}`,
                  display: 'flex', alignItems: 'center', justifyContent: 'center', color: T.muted,
                }}><Link2 size={16} aria-hidden /></span>
                <div style={{ flex: '1 1 200px', minWidth: 0 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <span style={{ fontSize: 15, fontWeight: 600, color: T.text }}>{inv.email ?? 'Anyone with the link'}</span>
                    <RoleChip role={inv.role} />
                  </div>
                  <div style={{ fontFamily: FONT.mono, fontSize: 12, color: T.muted, marginTop: 3 }}>{daysLeft(inv.expires_at)}</div>
                </div>
                {resent === inv.id ? (
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 13, color: T.online }}><Check size={14} aria-hidden />Sent</span>
                ) : (
                  <IconButton icon={Send} label={`Resend invite to ${inv.email ?? 'them'}`} onClick={() => resend(inv)} />
                )}
                <IconButton icon={Trash2} label="Cancel invite" tone="danger" onClick={() => cancelInvite(inv)} />
              </div>
            ))}
          </div>
        </section>
      )}

      {manager && <AddFab label="Invite someone" onClick={() => setInviting(true)} wide={wide} />}
      <InviteSheet open={inviting} onClose={() => setInviting(false)} me={user} />
      <MemberSheet member={editing} me={user} onClose={() => setEditing(null)} />
    </div>
  );
}
