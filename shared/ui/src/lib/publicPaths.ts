/** Pages a signed-out visitor may stay on: the landing page, sign-in/up, password reset, invite links, product setup and app downloads. */
const PUBLIC_PAGES = new Set(['/', '/login', '/signup', '/reset-password', '/invite', '/setup', '/download']);

export function isPublicPath(pathname: string): boolean {
  // trailingSlash: true (Next static export) means the URL can be '/login/'
  // as well as '/login' — compare without it.
  const path = pathname.replace(/\/+$/, '') || '/';
  return PUBLIC_PAGES.has(path) || path.startsWith('/releases/');
}
