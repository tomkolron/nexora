'use client';
// Bottom tab bar on phones: the four pages used most, as icons with a short
// label, and "More" for the rest (a sheet with every page).

import { useState } from 'react';
import NextLink from 'next/link';
import { usePathname } from 'next/navigation';
import { Cpu, House, LayoutGrid, Menu, Zap } from 'lucide-react';
import SideDrawer from '@/components/SideDrawer';

const tabs = [
  { href: '/dashboard', label: 'Home', icon: House },
  { href: '/rooms', label: 'Rooms', icon: LayoutGrid },
  { href: '/automations', label: 'Automations', icon: Zap },
  { href: '/devices', label: 'Devices', icon: Cpu },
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
  const onTab = tabs.some(t => pathname.startsWith(t.href));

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
          const active = pathname.startsWith(href);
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
