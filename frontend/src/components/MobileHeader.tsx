'use client';
import { useState } from 'react';
import NexoraLogo from '@/components/NexoraLogo';
import LogoutButton from '@/components/LogoutButton';
import SideDrawer, { HamburgerIcon } from '@/components/SideDrawer';

export default function MobileHeader() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <div style={{
        padding: '14px 18px', flexShrink: 0,
        display: 'flex', alignItems: 'center', justifyContent: 'space-between',
        borderBottom: '2px solid #21242c',
      }}>
        <NexoraLogo />
        <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
          <button
            onClick={() => setOpen(true)}
            aria-label="Open menu"
            style={{
              background: 'none', border: 'none', cursor: 'pointer',
              padding: '7px 8px', color: '#9aa1ad',
              display: 'flex', alignItems: 'center', borderRadius: 8,
            }}
          >
            <HamburgerIcon />
          </button>
          <LogoutButton />
        </div>
      </div>
      <SideDrawer open={open} onClose={() => setOpen(false)} />
    </>
  );
}
