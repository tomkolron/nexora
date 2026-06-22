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
      try {
        const res = await fetch(`${apiBase}/exchange?code=${encodeURIComponent(code)}`);
        if (res.ok) {
          const { token } = await res.json();
          if (token) {
            await storeSessionToken(token);
            window.location.href = '/';
            return;
          }
        }
      } catch { /* fall through */ }
      window.location.href = '/login';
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
