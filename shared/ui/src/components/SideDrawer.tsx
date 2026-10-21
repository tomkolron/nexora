'use client';
// The "More" menu on phones: a sheet that rises from the bottom with every
// page as an icon tile, sized to its content. (Kept under its old name; it
// used to slide in from the side.)
import { useEffect, useState } from 'react';
import NextLink from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import {
  Cpu, Download, House, ListChecks, LogOut, Plug, Settings, User, Zap,
  type LucideIcon,
} from 'lucide-react';
import { isNative } from '@/lib/mobileSession';
import { signOut } from '../lib/auth';
import { useSwipeToClose } from '../lib/swipeToClose';

export type NavItem = { href: string; label: string; icon: LucideIcon };

const NAV_ITEMS: NavItem[] = [
  { href: '/dashboard', label: 'Home', icon: House },
  { href: '/automations', label: 'Automations', icon: Zap },
  { href: '/devices', label: 'Devices', icon: Cpu },
  { href: '/commands', label: 'Commands', icon: ListChecks },
  { href: '/integrations', label: 'Integrations', icon: Plug },
  { href: '/download', label: 'Download', icon: Download },
  { href: '/profile', label: 'Profile', icon: User },
];

// The native app has no download page (it is the download); it has Settings
// instead, with the app version and updates.
const NATIVE_NAV_ITEMS: NavItem[] = [
  ...NAV_ITEMS.filter(item => item.href !== '/download'),
  { href: '/settings', label: 'Settings', icon: Settings },
];

export const navItems = () => (isNative() ? NATIVE_NAV_ITEMS : NAV_ITEMS);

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
  const swipeRef = useSwipeToClose<HTMLDivElement>(onClose, open);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  const handleSignOut = async () => {
    if (loading) return;
    setLoading(true);
    try {
      onClose();
      await signOut(router);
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
          background: 'rgba(8,9,12,0.6)',
          opacity: open ? 1 : 0,
          pointerEvents: open ? 'auto' : 'none',
          transition: 'opacity 0.2s ease',
        }}
      />
      <div
        ref={swipeRef}
        role="dialog"
        aria-label="All pages"
        aria-hidden={!open}
        style={{
          position: 'fixed', left: 0, right: 0, bottom: 0, zIndex: 101,
          maxHeight: '94dvh', overflowY: 'auto',
          background: '#15171d', border: '2px solid #2c313c', borderBottom: 'none',
          borderRadius: '22px 22px 0 0',
          padding: '8px 16px calc(16px + env(safe-area-inset-bottom, 0px))',
          transform: open ? 'translateY(0)' : 'translateY(105%)',
          visibility: open ? 'visible' : 'hidden',
          transition: open
            ? 'transform 0.24s cubic-bezier(0.2,0.8,0.2,1)'
            : 'transform 0.2s ease, visibility 0s linear 0.2s',
        }}
      >
        <div style={{ width: 40, height: 5, borderRadius: 999, background: '#373d49', margin: '6px auto 16px' }} />
        <nav style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 8 }}>
          {navItems().map(({ href, label, icon: Icon }) => {
            const active = pathname.startsWith(href);
            return (
              <NextLink
                key={href}
                href={href}
                onClick={onClose}
                tabIndex={open ? 0 : -1}
                style={{
                  display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 7,
                  padding: '13px 4px 11px', borderRadius: 14, textDecoration: 'none',
                  background: active ? 'rgba(167,139,250,0.12)' : '#1b1e26',
                  border: `2px solid ${active ? 'rgba(167,139,250,0.45)' : 'transparent'}`,
                  color: active ? '#c4b5fd' : '#c6cad4',
                }}
              >
                <Icon size={21} strokeWidth={2.1} aria-hidden />
                <span style={{ fontSize: 11.5, fontWeight: active ? 800 : 700, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', maxWidth: '100%' }}>
                  {label}
                </span>
              </NextLink>
            );
          })}
        </nav>
        <button
          type="button"
          onClick={handleSignOut}
          tabIndex={open ? 0 : -1}
          disabled={loading}
          style={{
            marginTop: 14, width: '100%', padding: '12px 0', borderRadius: 12,
            border: '2px solid rgba(239,122,110,0.35)', background: '#1b1217', color: '#ef7a6e',
            fontSize: 14, fontWeight: 800, cursor: loading ? 'default' : 'pointer',
            opacity: loading ? 0.6 : 1, fontFamily: 'inherit',
            display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8,
          }}
        >
          <LogOut size={16} aria-hidden />
          {loading ? 'Signing out…' : 'Sign out'}
        </button>
      </div>
    </>
  );
}
