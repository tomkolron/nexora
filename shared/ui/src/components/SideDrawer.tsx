'use client';
// The "More" menu on phones: a sheet that rises from the bottom with every
// page as an icon tile, sized to its content. (Kept under its old name; it
// used to slide in from the side.)
import { useEffect, useState } from 'react';
import NextLink from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import {
  Blocks, ChevronDown, Cpu, Download, House, LogOut, Settings, ShieldCheck, Sparkles, Timer, User, Users,
  type LucideIcon,
} from 'lucide-react';
import { T } from '../tokens';
import { isNative } from '@/lib/mobileSession';
import { signOut } from '../lib/auth';
import { useSwipeToClose } from '../lib/swipeToClose';
import { useGetUser } from '@/lib/api';
import { pageAllowed } from '../lib/home';
import { adminGroupOpen, adminLinks, isAdminPath, rememberAdminGroup } from '../lib/adminNav';

export type NavItem = { href: string; label: string; icon: LucideIcon };

const NAV_ITEMS: NavItem[] = [
  { href: '/dashboard', label: 'Home', icon: House },
  { href: '/automations', label: 'Automations', icon: Timer },
  { href: '/commands', label: 'Commands', icon: Sparkles },
  { href: '/devices', label: 'Devices', icon: Cpu },
  { href: '/integrations', label: 'Integrations', icon: Blocks },
  { href: '/people', label: 'People', icon: Users },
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

export function HamburgerIcon({ color = '#938f9e' }: { color?: string }) {
  return (
    <svg width={18} height={14} viewBox="0 0 18 14" fill="none" aria-hidden>
      <rect x={0} y={0}    width={18} height={2} rx={1} fill={color} />
      <rect x={0} y={6}    width={18} height={2} rx={1} fill={color} />
      <rect x={0} y={12}   width={18} height={2} rx={1} fill={color} />
    </svg>
  );
}

function DrawerLink({ item, active, open, onClose }: { item: NavItem; active: boolean; open: boolean; onClose: () => void }) {
  const Icon = item.icon;
  return (
    <NextLink
      href={item.href}
      onClick={onClose}
      tabIndex={open ? 0 : -1}
      style={{
        display: 'flex', alignItems: 'center', gap: 14, minHeight: 50,
        padding: '0 6px', borderRadius: 10, textDecoration: 'none',
        background: active ? T.surfaceActive : 'transparent',
        color: active ? T.text : T.text2,
      }}
    >
      <Icon size={18} strokeWidth={1.75} color={active ? T.accent : T.muted2} aria-hidden />
      <span style={{ fontSize: 15, fontWeight: active ? 600 : 500 }}>{item.label}</span>
    </NextLink>
  );
}

export default function SideDrawer({ open, onClose }: { open: boolean; onClose: () => void }) {
  const pathname = usePathname();
  const router = useRouter();
  const { user } = useGetUser();
  const [loading, setLoading] = useState(false);
  const swipeRef = useSwipeToClose<HTMLDivElement>(onClose, open);
  // Nexora's own admin pages, grouped under "Admin" (open on an admin page).
  const admin = adminLinks(user?.app_admin, isNative());
  const onAdminPage = isAdminPath(pathname);
  const [adminOpen, setAdminOpen] = useState(false);
  useEffect(() => { setAdminOpen(onAdminPage || adminGroupOpen()); }, [onAdminPage]);
  const toggleAdmin = () => setAdminOpen(o => { rememberAdminGroup(!o); return !o; });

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
          background: 'rgba(12,11,15,.6)',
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
          background: '#1c1b21', border: '1px solid #2d2c33', borderBottom: 'none',
          borderRadius: '20px 20px 0 0',
          padding: '8px 16px calc(16px + env(safe-area-inset-bottom, 0px))',
          transform: open ? 'translateY(0)' : 'translateY(105%)',
          visibility: open ? 'visible' : 'hidden',
          transition: open
            ? 'transform 0.24s cubic-bezier(0.2,0.8,0.2,1)'
            : 'transform 0.2s ease, visibility 0s linear 0.2s',
        }}
      >
        <div style={{ width: 36, height: 4, borderRadius: 999, background: T.borderStrong, margin: '4px auto 12px' }} />
        <div style={{ fontSize: 13, fontWeight: 500, color: T.muted, padding: '0 4px 6px' }}>All pages</div>
        <nav style={{ display: 'flex', flexDirection: 'column' }}>
          {navItems().filter(({ href }) => pageAllowed(user, href)).map(item => (
            <DrawerLink key={item.href} item={item} active={pathname.startsWith(item.href)} open={open} onClose={onClose} />
          ))}
          {admin.length > 0 && (
            <>
              <button
                type="button" onClick={toggleAdmin} aria-expanded={adminOpen} tabIndex={open ? 0 : -1}
                style={{
                  all: 'unset', boxSizing: 'border-box', cursor: 'pointer', width: '100%',
                  display: 'flex', alignItems: 'center', gap: 14, minHeight: 50, padding: '0 6px', borderRadius: 10,
                  color: T.text2,
                }}
              >
                <ShieldCheck size={18} strokeWidth={1.75} color={onAdminPage ? T.accent : T.muted2} aria-hidden />
                <span style={{ flex: 1, fontSize: 15, fontWeight: 500 }}>Admin</span>
                <ChevronDown size={18} color={T.muted2} aria-hidden style={{ transform: adminOpen ? 'rotate(180deg)' : 'none', transition: 'transform 0.15s ease' }} />
              </button>
              {adminOpen && (
                <div style={{ display: 'flex', flexDirection: 'column', marginLeft: 14, paddingLeft: 10, borderLeft: `1px solid ${T.hairline}` }}>
                  {admin.map(item => (
                    <DrawerLink key={item.href} item={item} active={pathname.startsWith(item.href)} open={open} onClose={onClose} />
                  ))}
                </div>
              )}
            </>
          )}
        </nav>
        <button
          type="button"
          onClick={handleSignOut}
          tabIndex={open ? 0 : -1}
          disabled={loading}
          style={{
            marginTop: 6, width: '100%', minHeight: 50, padding: '0 6px', borderRadius: 10,
            border: 'none', borderTop: `1px solid ${T.hairline}`, background: 'transparent', color: T.danger,
            fontSize: 15, fontWeight: 500, cursor: loading ? 'default' : 'pointer',
            opacity: loading ? 0.6 : 1, fontFamily: 'inherit',
            display: 'flex', alignItems: 'center', gap: 14,
          }}
        >
          <LogOut size={18} strokeWidth={1.75} aria-hidden />
          {loading ? 'Signing out…' : 'Sign out'}
        </button>
      </div>
    </>
  );
}
