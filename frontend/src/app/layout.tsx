'use client';

import { Inter } from 'next/font/google';
import { ChakraProvider, ColorModeScript } from '@chakra-ui/react';
import theme from '@/theme';

const inter = Inter({
  subsets: ['latin'],
  variable: '--font-inter',
  display: 'swap',
});

export default function RootLayout({ children }: { children: React.ReactNode }) {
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
