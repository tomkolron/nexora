'use client';
// The phone top bar: logo, wordmark and the avatar, which opens Profile.

import NextLink from 'next/link';
import NexoraLogo from '@/components/NexoraLogo';
import { useGetUser } from '@/lib/api';
import { Avatar } from './NavBar';

export default function MobileHeader() {
  const { user } = useGetUser();
  return (
    <div style={{
      padding: 'calc(12px + env(safe-area-inset-top, 0px)) 16px 12px',
      flexShrink: 0, display: 'flex', alignItems: 'center', gap: 10,
    }}>
      <div style={{ flex: 1, minWidth: 0 }}><NexoraLogo /></div>
      <NextLink href="/profile" aria-label="Profile" style={{ borderRadius: '50%', textDecoration: 'none' }}>
        <Avatar name={user?.name} picture={user?.profile_picture} size={32} />
      </NextLink>
    </div>
  );
}
