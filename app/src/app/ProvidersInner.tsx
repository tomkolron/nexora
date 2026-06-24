'use client';

import { ChakraProvider, ColorModeScript } from '@chakra-ui/react';
import TauriInit from './TauriInit';
import theme from '@/theme';
import type { ReactNode } from 'react';

export default function ProvidersInner({ children }: { children: ReactNode }) {
  return (
    <>
      <ColorModeScript initialColorMode={theme.config.initialColorMode} />
      <ChakraProvider theme={theme}>
        <TauriInit />
        {children}
      </ChakraProvider>
    </>
  );
}
