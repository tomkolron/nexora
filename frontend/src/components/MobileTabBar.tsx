'use client';
import NextLink from 'next/link';
import { usePathname } from 'next/navigation';

export default function MobileTabBar() {
  const pathname = usePathname();
  const tabs = [
    { href: '/dashboard', label: 'Home' },
    { href: '/commands', label: 'Commands' },
    { href: '/rooms', label: 'Rooms' },
    { href: '/devices', label: 'Devices' },
  ];
  return (
    <div style={{ borderTop: '2px solid #21242c', display: 'flex', flexShrink: 0 }}>
      {tabs.map(t => {
        const active = pathname.startsWith(t.href);
        return (
          <NextLink
            key={t.href} href={t.href}
            style={{
              flex: 1, padding: '13px 0', textAlign: 'center',
              fontSize: 13, fontWeight: active ? 800 : 700,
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
