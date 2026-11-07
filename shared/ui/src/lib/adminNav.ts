// Nexora's own admin pages (app admins only, see backend/src/admin.rs), for
// the "Admin" group in the sidebar (NavBar) and the phone menu (SideDrawer).

import { Activity, Factory, Rocket, UserCog, type LucideIcon } from 'lucide-react';

export type AdminLink = { href: string; label: string; icon: LucideIcon };

const LINKS: (AdminLink & { webOnly?: boolean })[] = [
  { href: '/admin/accounts', label: 'Accounts', icon: UserCog },
  { href: '/admin/monitoring', label: 'Monitoring', icon: Activity },
  { href: '/admin/releases', label: 'Releases', icon: Rocket },
  // Flashing needs Chrome's Web Serial: the website only.
  { href: '/admin/factory', label: 'Factory', icon: Factory, webOnly: true },
];

/** The admin pages this account sees here: none for everyone but app admins. */
export function adminLinks(appAdmin: boolean | undefined, native: boolean): AdminLink[] {
  if (!appAdmin) return [];
  return LINKS.filter(l => !(l.webOnly && native)).map(({ href, label, icon }) => ({ href, label, icon }));
}

export const isAdminPath = (pathname: string) => pathname === '/admin' || pathname.startsWith('/admin/');

const OPEN_KEY = 'nexora:admin-nav-open';

/** Whether the group was left open (it opens on an admin page regardless). */
export function adminGroupOpen(): boolean {
  try { return localStorage.getItem(OPEN_KEY) === '1'; } catch { return false; }
}

export function rememberAdminGroup(open: boolean) {
  try { localStorage.setItem(OPEN_KEY, open ? '1' : '0'); } catch { /* private mode */ }
}
