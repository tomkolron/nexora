'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { Manrope, Space_Grotesk } from 'next/font/google';
import { ChakraProvider, ColorModeScript } from '@chakra-ui/react';
import { listen } from '@tauri-apps/api/event';
import { onOpenUrl } from '@tauri-apps/plugin-deep-link';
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
    const apiBase = process.env.NEXT_PUBLIC_API_URL ?? '';

    async function handleCode(code: string) {
      const baseCandidates: string[] = [];
      if (apiBase) baseCandidates.push(apiBase);
      if (apiBase && apiBase.includes('localhost')) {
        try {
          const parsed = new URL(apiBase);
          parsed.hostname = '127.0.0.1';
          baseCandidates.push(parsed.toString().replace(/\/$/, ''));
        } catch (err) {
          console.error('[auth] failed to parse API base for fallback', err);
        }
      }
      if (baseCandidates.length === 0) baseCandidates.push('http://127.0.0.1:8080');

      let lastError: unknown = null;
      for (const base of baseCandidates) {
        try {
          const url = new URL(`/exchange?code=${encodeURIComponent(code)}`, base).toString();
          const res = await fetch(url);
          if (res.ok) {
            const { token } = await res.json();
            if (token) {
              try {
                await storeSessionToken(token);
              } catch (err) {
                console.error('[auth] storeSessionToken failed', err);
                throw err;
              }
              console.info('[auth] exchange succeeded via', base);
              router.replace('/dashboard');
              return;
            }
            console.error('[auth] exchange response without token', base);
          } else {
            const body = await res.text().catch(() => '<no body>');
            console.error('[auth] exchange failed', base, res.status, body);
          }
        } catch (err) {
          console.error('[auth] exchange request error', base, err);
          lastError = err;
        }
      }

      if (lastError) {
        console.error('[auth] all exchange attempts failed', lastError);
      }
      router.replace('/login');
    }

    // Desktop dev: local HTTP callback server emits this event.
    const unlistenOAuth = listen<string>('oauth://callback', (e) => handleCode(e.payload));

    // Production / mobile: OS delivers the com.nexora.app:// deep link.
    const unlistenDeepLink = onOpenUrl((urls) => {
      const url = urls.find((u) => u.startsWith('com.nexora.app://callback'));
      if (!url) return;
      const code = new URL(url).searchParams.get('code');
      if (code) handleCode(code);
    });

    return () => {
      unlistenOAuth.then((fn) => fn());
      unlistenDeepLink.then((fn) => fn());
    };
  }, [router]);

  return (
    <html lang="en">
      <head>
        <title>Nexora</title>
        <meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1" />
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
