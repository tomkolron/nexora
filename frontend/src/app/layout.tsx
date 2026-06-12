'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { Inter } from 'next/font/google';
import { ChakraProvider, ColorModeScript } from '@chakra-ui/react';
import { Capacitor } from '@capacitor/core';
import { App as CapApp } from '@capacitor/app';
import { Browser } from '@capacitor/browser';
import { storeSessionToken } from '@/lib/mobileSession';
import theme from '@/theme';

const inter = Inter({
  subsets: ['latin'],
  variable: '--font-inter',
  display: 'swap',
});

export default function RootLayout({ children }: { children: React.ReactNode }) {
  const router = useRouter();

  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return;

    const listenerPromise = CapApp.addListener('appUrlOpen', async (event) => {
      if (event.url.startsWith('com.nexora.app://callback')) {
        const url = new URL(event.url);
        const token = url.searchParams.get('token');
        if (token) await storeSessionToken(token);
        await Browser.close();
        router.replace('/dashboard');
      }
    });

    return () => { listenerPromise.then(l => l.remove()); };
  }, [router]);

  return (
    <html lang="en">
      <head>
        <title>Nexora</title>
      </head>
      <body className={inter.variable}>
        <ColorModeScript initialColorMode={theme.config.initialColorMode} />
        <ChakraProvider theme={theme}>
          {children}
        </ChakraProvider>
      </body>
    </html>
  );
}
