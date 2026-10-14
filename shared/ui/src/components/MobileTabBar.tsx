'use client';

import { useState } from 'react';
import NextLink from 'next/link';
import { usePathname } from 'next/navigation';
import SideDrawer, { HamburgerIcon } from '@/components/SideDrawer';

const tabs = [
  { href: '/dashboard', label: 'Home' },
  { href: '/commands', label: 'Commands' },
];

/** `showAutomations` is opt-in — see the note on NavBar. */
export default function MobileTabBar({ showAutomations = false }: { showAutomations?: boolean }) {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);

  return (
    <>
      <div style={{
        borderTop: '2px solid #21242c',
        background: '#0e0f13',
        display: 'flex',
        alignItems: 'stretch',
        flexShrink: 0,
        gap: 6,
        padding: '6px 8px calc(6px + env(safe-area-inset-bottom, 0px))',
      }}>
        {tabs.map(tab => {
          const active = pathname.startsWith(tab.href);
          return (
            <NextLink
              key={tab.href}
              href={tab.href}
              style={{
                flex: 1,
                padding: '10px 8px',
                textDecoration: 'none',
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 4,
                color: active ? '#a78bfa' : '#6b7280',
                fontSize: 13,
                fontWeight: active ? 800 : 700,
              }}
            >
              <span style={{ padding: '2px 10px', borderRadius: 999, background: active ? 'rgba(167,139,250,0.12)' : 'transparent' }}>
                {tab.label}
              </span>
            </NextLink>
          );
        })}
        <button
          type="button"
          onClick={() => setOpen(true)}
          style={{
            flex: 1,
            border: 'none',
            background: 'transparent',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            cursor: 'pointer',
            padding: '8px 0',
          }}
          aria-label="Open menu"
        >
          <span style={{
            padding: 10,
            borderRadius: 12,
            background: '#1b1e26',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
          }}>
            <HamburgerIcon />
          </span>
        </button>
      </div>
      <SideDrawer open={open} onClose={() => setOpen(false)} showAutomations={showAutomations} />
    </>
  );
}
