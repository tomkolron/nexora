'use client';
import NextLink from 'next/link';
import { usePathname } from 'next/navigation';
import LogoutButton from '@/components/LogoutButton';
import NexoraLogo from '@/components/NexoraLogo';

const allLinks = [
  { href: '/dashboard', label: 'Home' },
  { href: '/commands', label: 'Commands' },
  { href: '/rooms', label: 'Rooms' },
  { href: '/devices', label: 'Devices' },
  { href: '/integrations', label: 'Integrations' },
  { href: '/automations', label: 'Automations' },
  { href: '/download', label: 'Download' },
];

/**
 * `showAutomations` is opt-in because the route only exists in the native app.
 * Presence detection is Android-only for now — pairing needs a local address the
 * browser cannot read — so linking it unconditionally would put a dead entry in
 * the web build's nav.
 */
export default function NavBar(
  { hideDownload = false, showAutomations = false }:
  { hideDownload?: boolean; showAutomations?: boolean },
) {
  const pathname = usePathname();
  const links = allLinks.filter(l =>
    (l.href !== '/download' || !hideDownload) &&
    (l.href !== '/automations' || showAutomations));
  return (
    <nav style={{
      display: 'flex', alignItems: 'center',
      padding: '16px 24px', borderBottom: '2px solid #21242c',
      background: '#0e0f13',
    }}>
      <NextLink href="/dashboard" style={{ textDecoration: 'none', marginRight: 20 }}>
        <NexoraLogo />
      </NextLink>
      <div style={{ display: 'flex', alignItems: 'center' }}>
        {links.map(l => {
          const active = pathname.startsWith(l.href);
          return (
            <NextLink
              key={l.href} href={l.href}
              style={{
                textDecoration: 'none', fontSize: 14,
                fontWeight: active ? 800 : 700,
                color: active ? '#ffffff' : '#666d7a',
                marginRight: 24,
              }}
            >
              {l.label}
            </NextLink>
          );
        })}
      </div>
      <div style={{ marginLeft: 'auto' }}>
        <LogoutButton />
      </div>
    </nav>
  );
}
