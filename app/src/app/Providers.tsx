'use client';

import dynamic from 'next/dynamic';
import type { ReactNode } from 'react';

// Dynamically import the actual providers with SSR disabled.
// This prevents Chakra UI hooks from running during static export prerendering,
// which would crash with "Cannot read properties of null (reading 'useState')"
// since there is no React dispatcher context during SSG.
// The Tauri app is fully client-side — there is no server to hydrate against —
// so skipping SSR for the provider tree has no functional downside.
const ProvidersInner = dynamic(() => import('./ProvidersInner'), { ssr: false });

export default function Providers({ children }: { children: ReactNode }) {
  return <ProvidersInner>{children}</ProvidersInner>;
}
