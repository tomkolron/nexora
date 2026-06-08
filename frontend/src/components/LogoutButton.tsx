'use client';

import { Button, useToast } from '@chakra-ui/react';
import { useRouter } from 'next/navigation';

export default function LogoutButton() {
  const router = useRouter();
  const toast = useToast();

  const handleLogout = () => {
    localStorage.removeItem('userId');
    toast({
      title: 'Logged out successfully',
      status: 'success',
      duration: 3000,
      isClosable: true,
    });
    router.push('/login');
  };

  return (
    <Button
      colorScheme="red"
      variant="outline"
      onClick={handleLogout}
      size="sm"
    >
      Logout
    </Button>
  );
} 