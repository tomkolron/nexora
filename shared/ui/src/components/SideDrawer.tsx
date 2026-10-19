'use client';
import { useState } from 'react';
import NextLink from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { clearSessionToken, isNative } from '@/lib/mobileSession';

const NAV_ITEMS = [
  { href: '/rooms', label: 'Rooms' },
  { href: '/devices', label: 'Devices' },
  { href: '/integrations', label: 'Integrations' },
  { href: '/download', label: 'Download' },
];

// The native app has no download page (it is the download); it has Settings
// instead, with the app version and updates.
const NATIVE_NAV_ITEMS = [
  ...NAV_ITEMS.filter(item => item.href !== '/download'),
  { href: '/settings', label: 'Settings' },
];

const API_BASE_URL = process.env.NEXT_PUBLIC_API_URL;

export function HamburgerIcon({ color = '#9aa1ad' }: { color?: string }) {
  return (
    <svg width={18} height={14} viewBox="0 0 18 14" fill="none" aria-hidden>
      <rect x={0} y={0}    width={18} height={2} rx={1} fill={color} />
      <rect x={0} y={6}    width={18} height={2} rx={1} fill={color} />
      <rect x={0} y={12}   width={18} height={2} rx={1} fill={color} />
    </svg>
  );
}

export default function SideDrawer({ open, onClose }: { open: boolean; onClose: () => void }) {
  const pathname = usePathname();
  const router = useRouter();
  const [loading, setLoading] = useState(false);

  const handleSignOut = async () => {
    if (loading) return;
    setLoading(true);
    try {
      onClose();
      if (isNative()) {
        await clearSessionToken();
        router.replace('/login');
      } else {
        window.location.href = `${API_BASE_URL}/auth/signout`;
      }
    } finally {
      setLoading(false);
    }
  };
  return (
    <>
      <div
        onClick={onClose}
        style={{
          position: 'fixed', inset: 0, zIndex: 100,
          background: 'rgba(8,9,12,0.55)',
          opacity: open ? 1 : 0,
          pointerEvents: open ? 'auto' : 'none',
          transition: 'opacity 0.2s ease',
        }}
      />
      <div style={{
        position: 'fixed', top: 0, right: 0, bottom: 0, zIndex: 101,
        width: 230,
        background: '#12141a', borderLeft: '2px solid #21242c',
        display: 'flex', flexDirection: 'column',
        transform: open ? 'translateX(0)' : 'translateX(100%)',
        transition: 'transform 0.22s cubic-bezier(0.4,0,0.2,1)',
      }}>
        <div style={{
          padding: 'calc(17px + env(safe-area-inset-top, 0px)) 18px 14px',
          display: 'flex', alignItems: 'center', justifyContent: 'space-between',
          borderBottom: '2px solid #21242c', flexShrink: 0,
        }}>
          <span style={{ fontSize: 11, fontWeight: 800, letterSpacing: '0.12em', color: '#565e6c', textTransform: 'uppercase' }}>
            More
          </span>
          <button
            onClick={onClose}
            aria-label="Close menu"
            style={{ background: 'none', border: 'none', color: '#6f7787', cursor: 'pointer', fontSize: 17, lineHeight: 1, padding: '2px 4px', fontFamily: 'inherit' }}
          >✕</button>
        </div>
        <nav style={{ flex: 1, padding: '8px 0', display: 'flex', flexDirection: 'column' }}>
          {(isNative() ? NATIVE_NAV_ITEMS : NAV_ITEMS).map(item => {
            const active = pathname.startsWith(item.href);
            return (
              <NextLink
                key={item.href}
                href={item.href}
                onClick={onClose}
                style={{
                  display: 'block', padding: '13px 20px',
                  fontSize: 15, fontWeight: active ? 800 : 700,
                  color: active ? '#a78bfa' : '#c6cad4',
                  textDecoration: 'none',
                  borderLeft: `3px solid ${active ? '#a78bfa' : 'transparent'}`,
                  background: active ? 'rgba(167,139,250,0.08)' : 'transparent',
               }}
              >
                {item.label}
              </NextLink>
            );
          })}
          <button
            type="button"
            onClick={handleSignOut}
            style={{
              margin: 'auto 12px calc(12px + env(safe-area-inset-bottom, 0px))',
              padding: '12px 0',
              borderRadius: 10,
              border: '2px solid rgba(239,122,110,0.45)',
              background: '#1b1217',
              color: '#ef7a6e',
              fontSize: 14,
              fontWeight: 800,
              letterSpacing: '0.08em',
              textTransform: 'uppercase',
              cursor: loading ? 'default' : 'pointer',
              opacity: loading ? 0.6 : 1,
              fontFamily: 'inherit',
            }}
            disabled={loading}
          >
            {loading ? 'Signing out…' : 'Sign out'}
          </button>
        </nav>
      </div>
    </>
  );
}
