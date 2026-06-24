'use client';

import dynamic from 'next/dynamic';
import type { ReactNode } from 'react';

const ProvidersInner = dynamic(() => import('./ProvidersInner'), { ssr: false });

export default function Providers({ children }: { children: ReactNode }) {
  return <ProvidersInner>{children}</ProvidersInner>;
}
