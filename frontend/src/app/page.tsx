'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { api } from '@/lib/api';
import Landing from '@/components/landing/Landing';

/** Longest we keep the screen blank while asking whether someone is signed in. */
const SESSION_CHECK_MS = 1500;

export default function HomePage() {
  const router = useRouter();
  const [showLanding, setShowLanding] = useState(false);

  useEffect(() => {
    let done = false;
    // Not useGetUser: on a 401 it sends the visitor to /login, but signed-out
    // visitors here should see the landing page.
    api.get('/users/me')
      .then(() => { done = true; router.replace('/dashboard'); })
      .catch(() => { done = true; setShowLanding(true); });
    // A slow or unreachable API shouldn't leave visitors on a blank page.
    const t = window.setTimeout(() => { if (!done) setShowLanding(true); }, SESSION_CHECK_MS);
    return () => window.clearTimeout(t);
  }, [router]);

  return showLanding ? <Landing /> : null;
}
