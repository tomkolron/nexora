/** Pages a signed-out visitor may stay on: the landing page, sign-in/up and app downloads. */
export function isPublicPath(pathname: string): boolean {
  // trailingSlash: true (Next static export) means the URL can be '/login/'
  // as well as '/login' — compare without it.
  const path = pathname.replace(/\/+$/, '') || '/';
  return path === '/' || path === '/login' || path === '/signup' || path === '/download' || path.startsWith('/releases/');
}
