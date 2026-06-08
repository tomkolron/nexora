'use client';

import { Inter } from 'next/font/google';
import { ChakraProvider, ColorModeScript, Box } from '@chakra-ui/react';
import { ThemeProvider } from '@/contexts/ThemeContext';
import { CurrencyProvider } from '@/contexts/CurrencyContext';
import ImpersonationWrapper from '@/components/ImpersonationWrapper';
import theme from '@/theme';
import Script from 'next/script';

const inter = Inter({ 
  subsets: ['latin'],
  variable: '--font-inter',
  display: 'swap',
});

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {

  const isDev = process.env.NODE_ENV === 'development';

  return (
    <html lang="en">
      <head>
        <title>Track Budget</title>
        {!isDev && (
          <>
            <Script
              src="https://www.googletagmanager.com/gtag/js?id=G-Q7LLH2LW0F"
              strategy="beforeInteractive"
            />
            <Script
              id="google-analytics"
              strategy="beforeInteractive"
              dangerouslySetInnerHTML={{
                __html: `
                  window.dataLayer = window.dataLayer || [];
                  function gtag(){dataLayer.push(arguments);}
                  gtag('js', new Date());
                  gtag('config', 'G-Q7LLH2LW0F');
                `,
              }}
              />
          </>
        )}
      </head>
      <body className={inter.variable}>
        <ColorModeScript initialColorMode={theme.config.initialColorMode} />
        <ChakraProvider theme={theme}>
          <ThemeProvider>
            <CurrencyProvider>
              <ImpersonationWrapper>
                <Box pl="var(--sidebar-left-space, 0px)" pb="var(--bottom-bar-space, 0px)" transition="padding 0.2s ease">
                  <Box maxW="container.2xl" mx="auto" px={{ base: 3, md: 5 }} py={{ base: 3, md: 5 }} minH="100vh">
                    {children}
                  </Box>
                </Box>
              </ImpersonationWrapper>
            </CurrencyProvider>
          </ThemeProvider>
        </ChakraProvider>
      </body>
    </html>
  );
}
