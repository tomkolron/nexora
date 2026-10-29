'use client';
import { Button } from '@chakra-ui/react';
import { useRouter } from 'next/navigation';
import { signOut } from '../lib/auth';

export default function LogoutButton() {
  const router = useRouter();

  const handleLogout = () => signOut(router);

  return (
    <Button
      size="sm" variant="ghost"
      color="#938f9e" fontSize="14px" fontWeight="700"
      _hover={{ color: '#ffffff', bg: 'transparent' }}
      px={2}
      onClick={handleLogout}
    >
      Sign out
    </Button>
  );
}
