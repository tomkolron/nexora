'use client';
import { Button } from '@chakra-ui/react';

const API_BASE_URL = process.env.NEXT_PUBLIC_API_URL;

export default function LogoutButton() {
  const handleLogout = () => {
    window.location.href = `${API_BASE_URL}/auth/signout`;
  };

  return (
    <Button size="sm" variant="ghost" color="gray.400" _hover={{ color: 'white' }} onClick={handleLogout}>
      Sign out
    </Button>
  );
}
