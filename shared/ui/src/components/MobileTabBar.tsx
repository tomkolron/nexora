'use client';
// Bottom tab bar on phones: Home, Automations, Commands and Devices, and
// "More" for the rest (a sheet with every page). Rooms are managed from Home.

import { useState } from 'react';
import NextLink from 'next/link';
import { usePathname } from 'next/navigation';
import { Cpu, House, Menu, Sparkles, Timer, Users } from 'lucide-react';
import SideDrawer from '@/components/SideDrawer';
import { T } from '../tokens';
import { useGetUser } from '@/lib/api';
import { canManage } from '../lib/home';

const allTabs = [
  { href: '/dashboard', label: 'Home', icon: House },
  { href: '/automations', label: 'Automations', icon: Timer },
  { href: '/commands', label: 'Commands', icon: Sparkles },
  { href: '/devices', label: 'Devices', icon: Cpu },
];
// Members of a shared home don't manage devices; People is their fourth tab.
const memberTabs = [...allTabs.slice(0, 3), { href: '/people', label: 'People', icon: Users }];

export default function MobileTabBar() {
  const pathname = usePathname();
  const { user } = useGetUser();
  const tabs = canManage(user) ? allTabs : memberTabs;
  // A room's page belongs to Home, where rooms are managed.
  const isActive = (href: string) => pathname.startsWith(href) || (href === '/dashboard' && pathname.startsWith('/rooms'));
  const [open, setOpen] = useState(false);
  const onTab = tabs.some(t => isActive(t.href));
  const tab = (active: boolean): React.CSSProperties => ({
    flex: 1, minWidth: 0, padding: '4px 2px', textDecoration: 'none', border: 'none', background: 'transparent',
    display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 4,
    color: active ? T.text : T.muted2, fontSize: 11, fontWeight: active ? 600 : 500, cursor: 'pointer', fontFamily: 'inherit',
  });

  return (
    <>
    <nav style={{
      borderTop: `1px solid ${T.hairline}`,
      background: T.bgSunken,
      display: 'flex',
      alignItems: 'stretch',
      flexShrink: 0,
      padding: '6px 4px calc(4px + env(safe-area-inset-bottom, 0px))',
    }}>
      {tabs.map(({ href, label, icon: Icon }) => {
        const active = isActive(href);
        return (
          <NextLink key={href} href={href} aria-current={active ? 'page' : undefined} style={tab(active)}>
            <Icon size={22} strokeWidth={1.75} color={active ? T.accent : T.muted2} aria-hidden />
            <span style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', maxWidth: '100%' }}>{label}</span>
          </NextLink>
        );
      })}
      <button type="button" onClick={() => setOpen(true)} aria-label="More pages" style={tab(open || !onTab)}>
        <Menu size={22} strokeWidth={1.75} color={open || !onTab ? T.accent : T.muted2} aria-hidden />
        <span>More</span>
      </button>
    </nav>
    <SideDrawer open={open} onClose={() => setOpen(false)} />
    </>
  );
}
