'use client';
import NextLink from 'next/link';
import { usePathname } from 'next/navigation';
import LogoutButton from '@/components/LogoutButton';
import NexoraLogo from '@/components/NexoraLogo';
import { HealthBadge } from './HomeHealth';
import { useHealthSummary } from '../lib/health';

const allLinks = [
  { href: '/dashboard', label: 'Home' },
  { href: '/commands', label: 'Commands' },
  { href: '/automations', label: 'Automations' },
  { href: '/rooms', label: 'Rooms' },
  { href: '/devices', label: 'Devices' },
  { href: '/integrations', label: 'Integrations' },
  { href: '/health', label: 'Health' },
  { href: '/download', label: 'Download' },
];

export default function NavBar({ hideDownload = false }: { hideDownload?: boolean }) {
  const pathname = usePathname();
  const { summary } = useHealthSummary();
  const links = hideDownload ? allLinks.filter(l => l.href !== '/download') : allLinks;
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
                display: 'inline-flex', alignItems: 'center',
              }}
            >
              {l.label}
              {l.href === '/health' && <HealthBadge summary={summary} />}
            </NextLink>
          );
        })}
      </div>
      <div style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 8 }}>
        <NextLink
          href="/profile"
          style={{
            textDecoration: 'none', fontSize: 14,
            fontWeight: pathname.startsWith('/profile') ? 800 : 700,
            color: pathname.startsWith('/profile') ? '#ffffff' : '#9aa1ad',
          }}
        >
          Profile
        </NextLink>
        <LogoutButton />
      </div>
    </nav>
  );
}
