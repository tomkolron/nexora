'use client';
// Bottom tab bar on phones: Home, Devices, Automations and Commands as icons
// with a short label, and "More" for the rest (a sheet with every page).
// Rooms are managed from Home.

import { useState } from 'react';
import NextLink from 'next/link';
import { usePathname } from 'next/navigation';
import { Cpu, House, ListChecks, Menu, Zap } from 'lucide-react';
import SideDrawer from '@/components/SideDrawer';

const tabs = [
  { href: '/dashboard', label: 'Home', icon: House },
  { href: '/devices', label: 'Devices', icon: Cpu },
  { href: '/automations', label: 'Automations', icon: Zap },
  { href: '/commands', label: 'Commands', icon: ListChecks },
];

const tabStyle = (active: boolean): React.CSSProperties => ({
  flex: 1, minWidth: 0, padding: '6px 2px', textDecoration: 'none', border: 'none', background: 'transparent',
  display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 3,
  color: active ? '#c4b5fd' : '#6b7280', fontSize: 10.5, fontWeight: active ? 800 : 700,
  cursor: 'pointer', fontFamily: 'inherit',
});

const pill = (active: boolean): React.CSSProperties => ({
  padding: '4px 16px', borderRadius: 999, display: 'flex',
  background: active ? 'rgba(167,139,250,0.14)' : 'transparent',
});

export default function MobileTabBar() {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  // A room's page belongs to Home, where rooms are managed.
  const isActive = (href: string) => pathname.startsWith(href) || (href === '/dashboard' && pathname.startsWith('/rooms'));
  const onTab = tabs.some(t => isActive(t.href));

  return (
    <>
      <nav style={{
        borderTop: '2px solid #21242c',
        background: '#0e0f13',
        display: 'flex',
        alignItems: 'stretch',
        flexShrink: 0,
        padding: '5px 4px calc(5px + env(safe-area-inset-bottom, 0px))',
      }}>
        {tabs.map(({ href, label, icon: Icon }) => {
          const active = isActive(href);
          return (
            <NextLink key={href} href={href} aria-current={active ? 'page' : undefined} style={tabStyle(active)}>
              <span style={pill(active)}><Icon size={20} strokeWidth={2.1} aria-hidden /></span>
              <span style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', maxWidth: '100%' }}>{label}</span>
            </NextLink>
          );
        })}
        <button type="button" onClick={() => setOpen(true)} aria-label="More pages" style={tabStyle(open || !onTab)}>
          <span style={pill(open || !onTab)}><Menu size={20} strokeWidth={2.1} aria-hidden /></span>
          <span>More</span>
        </button>
      </nav>
      <SideDrawer open={open} onClose={() => setOpen(false)} />
    </>
  );
}
