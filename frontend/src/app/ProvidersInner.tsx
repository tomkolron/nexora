'use client';

import { ChakraProvider, ColorModeScript } from '@chakra-ui/react';
import theme from '@/theme';
import type { ReactNode } from 'react';
import WebLocalFirstInit from './WebLocalFirstInit';

export default function ProvidersInner({ children }: { children: ReactNode }) {
  return (
    <>
      <ColorModeScript initialColorMode={theme.config.initialColorMode} />
      <ChakraProvider theme={theme}>
        <WebLocalFirstInit />
        {children}
      </ChakraProvider>
    </>
  );
}
