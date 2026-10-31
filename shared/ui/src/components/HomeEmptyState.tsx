'use client';
// The home screen with no rooms to show, worded for what this account can do
// about it: the owner and admins create rooms; members and guests only see
// what the owner shares with them, so they're told whom to ask instead.

import NextLink from 'next/link';
import { Button } from './AutomationUI';
import { FONT, T } from '../tokens';
import { type HomeRole, roleOf } from '../lib/home';
import type { User } from '../lib/api';

const linkButton: React.CSSProperties = {
  border: `1px solid ${T.border}`, background: T.surface2, color: T.text, borderRadius: 10,
  padding: '11px 16px', fontSize: 14, fontWeight: 600, textDecoration: 'none',
};

function copy(role: HomeRole, owner: string): { title: string; body: string } {
  switch (role) {
    case 'owner':
      return { title: 'Welcome to Nexora', body: 'Create a room to start adding controls, or connect a brand you already use.' };
    case 'admin':
      return {
        title: `${owner}’s home has no rooms yet`,
        body: 'As an admin you can set it up: create a room and add devices, and everyone in the home can use them.',
      };
    case 'member':
      return {
        title: 'Nothing shared with you yet',
        body: `${owner} hasn’t given you any rooms. Once they do, the rooms show up here and you can control them, and build commands and automations with them.`,
      };
    case 'guest':
      return {
        title: 'Nothing shared with you yet',
        body: `${owner} hasn’t given you any rooms. Once they do, you can use them right here.`,
      };
  }
}

export default function HomeEmptyState({ user, onCreateRoom }: { user: User | null | undefined; onCreateRoom: () => void }) {
  const role = roleOf(user);
  const owner = user?.home?.owner_name || 'The owner';
  const { title, body } = copy(role, owner);
  const manager = role === 'owner' || role === 'admin';
  return (
    <div
      data-empty-state={role}
      style={{ padding: '56px 24px', border: `1px dashed ${T.borderStrong}`, borderRadius: 16, textAlign: 'center' }}
    >
      <p style={{ fontFamily: FONT.display, color: T.text, margin: '0 0 6px', fontSize: 20, fontWeight: 600, letterSpacing: '-0.02em' }}>
        {title}
      </p>
      <p style={{ color: T.muted, fontSize: 15, margin: '0 auto 18px', maxWidth: 400 }}>{body}</p>
      <div style={{ display: 'flex', gap: 10, justifyContent: 'center', flexWrap: 'wrap' }}>
        {manager ? (
          <>
            <Button kind="primary" onClick={onCreateRoom}>Create a room</Button>
            <NextLink href="/integrations" style={linkButton}>Connect an integration</NextLink>
          </>
        ) : (
          <NextLink href="/people" style={linkButton}>See who’s in this home</NextLink>
        )}
      </div>
    </div>
  );
}
