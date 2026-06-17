'use client';
import NextLink from 'next/link';
import { usePathname } from 'next/navigation';

const tabs = [
  { href: '/dashboard', label: 'Home' },
  { href: '/rooms', label: 'Rooms' },
];

export default function MobileTabBar() {
  const pathname = usePathname();
  return (
    <div style={{ borderTop: '2px solid #21242c', display: 'flex', flexShrink: 0, background: '#0e0f13' }}>
      {tabs.map(t => {
        const active = pathname.startsWith(t.href);
        return (
          <NextLink
            key={t.href} href={t.href}
            style={{
              flex: 1, padding: '14px 0', textAlign: 'center',
              fontSize: 14, fontWeight: active ? 800 : 700,
              color: active ? '#a78bfa' : '#6b7280',
              textDecoration: 'none',
            }}
          >
            {t.label}
          </NextLink>
        );
      })}
    </div>
  );
}
