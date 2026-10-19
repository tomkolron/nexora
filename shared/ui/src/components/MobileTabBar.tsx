'use client';

import { useState } from 'react';
import NextLink from 'next/link';
import { usePathname } from 'next/navigation';
import SideDrawer, { HamburgerIcon } from '@/components/SideDrawer';
import { SEVERITY_COLOR, attentionCount, useHealthSummary } from '../lib/health';

const tabs = [
  { href: '/dashboard', label: 'Home' },
  { href: '/commands', label: 'Commands' },
];

export default function MobileTabBar() {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  // A dot on the menu button points at Home health (inside the drawer).
  const { summary } = useHealthSummary();
  const alert = attentionCount(summary) > 0;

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
            position: 'relative',
          }}>
            <HamburgerIcon />
            {alert && (
              <span aria-label="Home health needs attention" style={{
                position: 'absolute', top: 5, right: 5, width: 8, height: 8, borderRadius: 999,
                background: summary && summary.critical > 0 ? SEVERITY_COLOR.critical : SEVERITY_COLOR.warning,
              }} />
            )}
          </span>
        </button>
      </div>
      <SideDrawer open={open} onClose={() => setOpen(false)} />
    </>
  );
}
