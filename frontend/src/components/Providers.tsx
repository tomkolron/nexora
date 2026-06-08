'use client';

import { ChakraProvider, extendTheme } from '@chakra-ui/react';
import { CurrencyProvider } from '@/contexts/CurrencyContext';
import { ModalProvider } from '@/contexts/ModalContext';

const theme = extendTheme({
  styles: {
    global: {
      body: {
        bg: 'gray.50',
        color: 'gray.800',
      },
    },
  },
  components: {
    Button: {
      defaultProps: {
        colorScheme: 'purple',
      },
    },
  },
});

export default function Providers({ children }: { children: React.ReactNode }) {
  return (
    <ChakraProvider theme={theme}>
      <CurrencyProvider>
        <ModalProvider>
          {children}
        </ModalProvider>
      </CurrencyProvider>
    </ChakraProvider>
  );
} 