'use client';
// The sidebar on wide screens: logo, the home card, the page list and the
// signed-in person at the bottom. It's fixed to the left edge and pushes the
// page over, so every page that renders it gets the same frame.

import { useEffect, useState } from 'react';
import NextLink from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import useSWR from 'swr';
import { Blocks, ChevronDown, Cpu, Download, House, Settings, ShieldCheck, Sparkles, Timer, Users, type LucideIcon } from 'lucide-react';
import NexoraLogo from '@/components/NexoraLogo';
import { listTemplates, useGetUser } from '@/lib/api';
import { isNative } from '@/lib/mobileSession';
import { signOut } from '../lib/auth';
import { pageAllowed } from '../lib/home';
import { adminGroupOpen, adminLinks, isAdminPath, rememberAdminGroup } from '../lib/adminNav';
import { FONT, T } from '../tokens';

export const SIDEBAR_WIDTH = 244;

const allLinks: NavLink[] = [
  { href: '/dashboard', label: 'Home', icon: House },
  { href: '/automations', label: 'Automations', icon: Timer },
  { href: '/commands', label: 'Commands', icon: Sparkles },
  { href: '/devices', label: 'Devices', icon: Cpu },
  { href: '/integrations', label: 'Integrations', icon: Blocks },
  { href: '/people', label: 'People', icon: Users },
  { href: '/download', label: 'Download', icon: Download },
];

export type NavLink = { href: string; label: string; icon?: LucideIcon };

/** "Asia/Jerusalem" → "Jerusalem". */
function cityOf(timeZone: string): string {
  return (timeZone.split('/').pop() ?? timeZone).replace(/_/g, ' ');
}

/** The signed-in person: their Google picture when they have one (as on the
 *  profile page), otherwise their initial. */
export function Avatar({ name, picture, size = 34 }: { name?: string; picture?: string | null; size?: number }) {
  // Remember which picture failed, so a new one gets its own try.
  const [broken, setBroken] = useState<string | null>(null);
  if (picture && broken !== picture) {
    return (
      // eslint-disable-next-line @next/next/no-img-element -- remote avatar; the app is a static export
      <img
        src={picture} alt="" aria-hidden width={size} height={size}
        referrerPolicy="no-referrer" onError={() => setBroken(picture)}
        style={{ width: size, height: size, borderRadius: '50%', objectFit: 'cover', flexShrink: 0, display: 'block' }}
      />
    );
  }
  return (
    <span aria-hidden style={{
      width: size, height: size, borderRadius: '50%', background: T.border, flexShrink: 0,
      display: 'flex', alignItems: 'center', justifyContent: 'center',
      fontFamily: FONT.display, fontSize: size >= 34 ? 15 : 14, fontWeight: 600, color: T.text,
    }}>{(name?.trim()[0] ?? '?').toUpperCase()}</span>
  );
}

function SideLink({ link, active }: { link: NavLink; active: boolean }) {
  const Icon = link.icon ?? Settings;
  return (
    <NextLink
      href={link.href}
      aria-current={active ? 'page' : undefined}
      style={{
        display: 'flex', alignItems: 'center', gap: 12, padding: '9px 10px', borderRadius: 10,
        textDecoration: 'none', fontSize: 14, fontWeight: active ? 600 : 500,
        color: active ? T.text : T.muted, background: active ? T.surfaceActive : 'transparent',
      }}
    >
      <Icon size={18} strokeWidth={1.75} color={active ? T.accent : T.muted2} aria-hidden />
      {link.label}
    </NextLink>
  );
}

export default function NavBar({ hideDownload = false, extraLinks = [] }: {
  hideDownload?: boolean;
  /** Consumer-specific pages, appended after the shared ones. */
  extraLinks?: NavLink[];
}) {
  const pathname = usePathname();
  const router = useRouter();
  const { user } = useGetUser();
  const { data: rooms, mutate: reloadRooms } = useSWR(user ? 'nav:rooms' : null, listTemplates, { revalidateOnFocus: false });
  // Rooms come from the local copy, which fills in after the first sync.
  useEffect(() => {
    const reload = () => { reloadRooms(); };
    window.addEventListener('nexora:sync-complete', reload);
    return () => window.removeEventListener('nexora:sync-complete', reload);
  }, [reloadRooms]);
  const links = [
    ...(hideDownload ? allLinks.filter(l => l.href !== '/download') : allLinks),
    ...extraLinks,
  ].filter(l => pageAllowed(user, l.href));
  // Nexora's own admin pages, grouped under "Admin" (open on an admin page).
  const admin = adminLinks(user?.app_admin, isNative());
  const onAdminPage = isAdminPath(pathname);
  const [adminOpen, setAdminOpen] = useState(false);
  useEffect(() => { setAdminOpen(onAdminPage || adminGroupOpen()); }, [onAdminPage]);
  const toggleAdmin = () => setAdminOpen(o => { rememberAdminGroup(!o); return !o; });
  // A room's page belongs to Home, where rooms are managed.
  const isActive = (href: string) => pathname.startsWith(href) || (href === '/dashboard' && pathname.startsWith('/rooms'));
  const firstName = user?.name?.split(' ')[0] ?? '';
  // A shared home is named after its owner, whoever is looking.
  const ownerFirstName = (user?.home?.owner_name ?? user?.name ?? '').split(' ')[0];
  const city = cityOf(Intl.DateTimeFormat().resolvedOptions().timeZone);

  return (
    <>
      {/* Push the page right of the fixed sidebar. Gone with the sidebar on narrow screens. */}
      <style>{`body{padding-left:${SIDEBAR_WIDTH}px}`}</style>
      <aside style={{
        position: 'fixed', top: 0, left: 0, bottom: 0, width: SIDEBAR_WIDTH, zIndex: 20,
        padding: '24px 16px', display: 'flex', flexDirection: 'column', gap: 28,
        background: T.bgSunken, borderRight: `1px solid ${T.hairline}`, boxSizing: 'border-box', overflowY: 'auto',
      }}>
        <NextLink href="/dashboard" style={{ textDecoration: 'none', padding: '0 8px' }}>
          <NexoraLogo />
        </NextLink>

        <div style={{
          display: 'flex', alignItems: 'center', gap: 10, padding: '10px 12px', borderRadius: 12,
          background: T.surface, border: `1px solid ${T.border}`,
        }}>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontSize: 14, fontWeight: 600, color: T.text, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
              {ownerFirstName ? `${ownerFirstName}'s Home` : 'Home'}
            </div>
            <div style={{ fontFamily: FONT.mono, fontSize: 11, color: T.muted, marginTop: 2, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
              {city}{rooms ? ` · ${rooms.length} room${rooms.length === 1 ? '' : 's'}` : ''}
            </div>
          </div>
        </div>

        <nav style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
          {links.map(l => <SideLink key={l.href} link={l} active={isActive(l.href)} />)}
          {admin.length > 0 && (
            <>
              <button
                type="button" onClick={toggleAdmin} aria-expanded={adminOpen}
                style={{
                  all: 'unset', boxSizing: 'border-box', cursor: 'pointer',
                  display: 'flex', alignItems: 'center', gap: 12, padding: '9px 10px', borderRadius: 10,
                  fontSize: 14, fontWeight: onAdminPage && !adminOpen ? 600 : 500,
                  color: onAdminPage && !adminOpen ? T.text : T.muted,
                }}
              >
                <ShieldCheck size={18} strokeWidth={1.75} color={onAdminPage ? T.accent : T.muted2} aria-hidden />
                <span style={{ flex: 1 }}>Admin</span>
                <ChevronDown size={16} color={T.muted2} aria-hidden style={{ transform: adminOpen ? 'rotate(180deg)' : 'none', transition: 'transform 0.15s ease' }} />
              </button>
              {adminOpen && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 2, marginLeft: 19, paddingLeft: 9, borderLeft: `1px solid ${T.hairline}` }}>
                  {admin.map(l => <SideLink key={l.href} link={l} active={pathname.startsWith(l.href)} />)}
                </div>
              )}
            </>
          )}
        </nav>

        <div style={{
          marginTop: 'auto', paddingTop: 12, borderTop: `1px solid ${T.hairline}`,
          display: 'flex', alignItems: 'center', gap: 10,
        }}>
          <NextLink href="/profile" style={{ display: 'flex', alignItems: 'center', gap: 10, flex: 1, minWidth: 0, textDecoration: 'none' }}>
            <Avatar name={user?.name} picture={user?.profile_picture} />
            <div style={{ minWidth: 0 }}>
              <div style={{ fontSize: 14, fontWeight: 500, color: T.text, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{firstName || 'Profile'}</div>
              <div style={{ fontSize: 12, color: T.muted }}>Profile</div>
            </div>
          </NextLink>
          <button
            type="button"
            onClick={() => signOut(router)}
            style={{ background: 'none', border: 'none', padding: 0, fontSize: 13, color: T.muted, cursor: 'pointer', fontFamily: 'inherit' }}
          >Sign out</button>
        </div>
      </aside>
    </>
  );
}
