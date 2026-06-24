'use client';

import { ChakraProvider, ColorModeScript } from '@chakra-ui/react';
import theme from '@/theme';
import type { ReactNode } from 'react';

export default function ProvidersInner({ children }: { children: ReactNode }) {
  return (
    <>
      <ColorModeScript initialColorMode={theme.config.initialColorMode} />
      <ChakraProvider theme={theme}>
        {children}
      </ChakraProvider>
    </>
  );
}
