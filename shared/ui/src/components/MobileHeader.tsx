'use client';
// The phone top bar: logo, wordmark and the avatar, which opens the sheet with
// every page (Integrations, Profile, Settings…) that the tab bar has no room for.

import { useState } from 'react';
import NexoraLogo from '@/components/NexoraLogo';
import SideDrawer from '@/components/SideDrawer';
import { useGetUser } from '@/lib/api';
import { Avatar } from './NavBar';

export default function MobileHeader() {
  const { user } = useGetUser();
  const [open, setOpen] = useState(false);
  return (
    <>
      <div style={{
        padding: 'calc(12px + env(safe-area-inset-top, 0px)) 16px 12px',
        flexShrink: 0, display: 'flex', alignItems: 'center', gap: 10,
      }}>
        <div style={{ flex: 1, minWidth: 0 }}><NexoraLogo /></div>
        <button
          type="button"
          onClick={() => setOpen(true)}
          aria-label="Profile and more pages"
          style={{ background: 'none', border: 'none', padding: 0, cursor: 'pointer', borderRadius: '50%' }}
        >
          <Avatar name={user?.name} size={32} />
        </button>
      </div>
      <SideDrawer open={open} onClose={() => setOpen(false)} />
    </>
  );
}
