'use client';
// Bottom tab bar on phones: Home, Automations, Commands and Devices. Every
// other page is behind the avatar in the top bar. Rooms are managed from Home.

import NextLink from 'next/link';
import { usePathname } from 'next/navigation';
import { Cpu, House, Sparkles, Timer } from 'lucide-react';
import { T } from '../tokens';

const tabs = [
  { href: '/dashboard', label: 'Home', icon: House },
  { href: '/automations', label: 'Automations', icon: Timer },
  { href: '/commands', label: 'Commands', icon: Sparkles },
  { href: '/devices', label: 'Devices', icon: Cpu },
];

export default function MobileTabBar() {
  const pathname = usePathname();
  // A room's page belongs to Home, where rooms are managed.
  const isActive = (href: string) => pathname.startsWith(href) || (href === '/dashboard' && pathname.startsWith('/rooms'));

  return (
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
          <NextLink
            key={href} href={href} aria-current={active ? 'page' : undefined}
            style={{
              flex: 1, minWidth: 0, padding: '4px 2px', textDecoration: 'none',
              display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 4,
              color: active ? T.text : T.muted2, fontSize: 11, fontWeight: active ? 600 : 500,
            }}
          >
            <Icon size={22} strokeWidth={1.75} color={active ? T.accent : T.muted2} aria-hidden />
            <span style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', maxWidth: '100%' }}>{label}</span>
          </NextLink>
        );
      })}
    </nav>
  );
}
