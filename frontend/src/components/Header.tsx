'use client';

import { Box, HStack } from '@chakra-ui/react';
import SideMenu from './SideMenu';
import { useRouter } from 'next/navigation';
import Image from 'next/image';

export type HeaderProps = {
  is_authenticated: boolean;
  is_paying: boolean;
  isDemo?: boolean;
}

export default function Header({ is_authenticated = true, is_paying = false, isDemo = false }: HeaderProps) {
  const router = useRouter();

  return (
    <Box>
      <HStack spacing={12}>
        {is_authenticated && !isDemo && <SideMenu is_paying={is_paying} />}
      </HStack>
    </Box>
  );
} 