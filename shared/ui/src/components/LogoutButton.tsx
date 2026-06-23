'use client';
import { Button } from '@chakra-ui/react';
import { useRouter } from 'next/navigation';
import { isNative, clearSessionToken } from '@/lib/mobileSession';

const API_BASE_URL = process.env.NEXT_PUBLIC_API_URL;

export default function LogoutButton() {
  const router = useRouter();

  const handleLogout = async () => {
    if (isNative()) {
      await clearSessionToken();
      router.replace('/login');
    } else {
      window.location.href = `${API_BASE_URL}/auth/signout`;
    }
  };

  return (
    <Button
      size="sm" variant="ghost"
      color="#9aa1ad" fontSize="14px" fontWeight="700"
      _hover={{ color: '#ffffff', bg: 'transparent' }}
      px={2}
      onClick={handleLogout}
    >
      Sign out
    </Button>
  );
}
