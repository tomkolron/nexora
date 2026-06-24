'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { ChakraProvider, ColorModeScript } from '@chakra-ui/react';
import { Capacitor } from '@capacitor/core';
import { App as CapApp } from '@capacitor/app';
import { Browser } from '@capacitor/browser';
import { storeSessionToken } from '@/lib/mobileSession';
import theme from '@/theme';
import type { ReactNode } from 'react';

export default function ProvidersInner({ children }: { children: ReactNode }) {
  const router = useRouter();

  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return;

    const listenerPromise = CapApp.addListener('appUrlOpen', async (event) => {
      if (event.url.startsWith('com.nexora.app://callback')) {
        const url = new URL(event.url);
        const code = url.searchParams.get('code');
        let authed = false;
        if (code) {
          try {
            const apiBase = process.env.NEXT_PUBLIC_API_URL ?? '';
            const res = await fetch(`${apiBase}/exchange?code=${encodeURIComponent(code)}`, {
              credentials: 'include',
            });
            if (res.ok) {
              const { token } = await res.json();
              if (token) { await storeSessionToken(token); authed = true; }
            }
          } catch {
            // Network error — fall through to login redirect below.
          }
        }
        await Browser.close();
        router.replace(authed ? '/dashboard' : '/login');
      }
    });

    return () => { listenerPromise.then(l => l.remove()); };
  }, [router]);

  return (
    <>
      <ColorModeScript initialColorMode={theme.config.initialColorMode} />
      <ChakraProvider theme={theme}>
        {children}
      </ChakraProvider>
    </>
  );
}
