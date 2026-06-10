'use client';
import { Box, HStack, Link, Spacer } from '@chakra-ui/react';
import NextLink from 'next/link';
import { usePathname } from 'next/navigation';
import LogoutButton from '@/components/LogoutButton';

const links = [
  { href: '/dashboard', label: 'Home' },
  { href: '/rooms', label: 'Rooms' },
];

export default function NavBar() {
  const pathname = usePathname();
  return (
    <Box borderBottomWidth={1} px={8} py={3}>
      <HStack spacing={6}>
        <Link as={NextLink} href="/dashboard" fontWeight="bold" fontSize="lg" color="white" _hover={{ textDecoration: 'none' }}>
          Nexora
        </Link>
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
        <Spacer />
        <LogoutButton />
      </HStack>
    </Box>
  );
}
