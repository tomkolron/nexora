'use client';
import { Box, HStack, Link, Text } from '@chakra-ui/react';
import NextLink from 'next/link';
import { usePathname } from 'next/navigation';

const links = [
  { href: '/dashboard', label: 'Dashboard' },
  { href: '/templates', label: 'Templates' },
  { href: '/devices', label: 'Devices' },
];

export default function NavBar() {
  const pathname = usePathname();
  return (
    <Box borderBottomWidth={1} px={8} py={3}>
      <HStack spacing={6}>
        <Text fontWeight="bold" fontSize="lg">Nexora</Text>
        {links.map(l => (
          <Link
            as={NextLink}
            key={l.href}
            href={l.href}
            fontWeight={pathname.startsWith(l.href) ? 'semibold' : 'normal'}
            color={pathname.startsWith(l.href) ? 'white' : 'gray.400'}
            _hover={{ color: 'white' }}
          >
            {l.label}
          </Link>
        ))}
      </HStack>
    </Box>
  );
}
