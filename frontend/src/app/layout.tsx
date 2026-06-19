'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { Manrope, Space_Grotesk } from 'next/font/google';
import { ChakraProvider, ColorModeScript } from '@chakra-ui/react';
import { Capacitor } from '@capacitor/core';
import { App as CapApp } from '@capacitor/app';
import { Browser } from '@capacitor/browser';
import { storeSessionToken } from '@/lib/mobileSession';
import theme from '@/theme';

const manrope = Manrope({
  subsets: ['latin'],
  variable: '--font-manrope',
  display: 'swap',
});

const spaceGrotesk = Space_Grotesk({
  subsets: ['latin'],
  variable: '--font-space-grotesk',
  display: 'swap',
  weight: ['700'],
});

export default function RootLayout({ children }: { children: React.ReactNode }) {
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
            // Exchange the short-lived one-time code for a session token.
            const apiBase = process.env.NEXT_PUBLIC_API_URL ?? '';
            const res = await fetch(`${apiBase}/auth/exchange?code=${encodeURIComponent(code)}`, {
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
    <html lang="en">
      <head>
        <title>Nexora</title>
        <link rel="icon" href="/favicon.png" type="image/png" />
        <link rel="apple-touch-icon" href="/logo/nexora-icon-180.png" />
      </head>
      <body className={`${manrope.variable} ${spaceGrotesk.variable}`}>
        <ColorModeScript initialColorMode={theme.config.initialColorMode} />
        <ChakraProvider theme={theme}>
          {children}
        </ChakraProvider>
      </body>
    </html>
  );
}
