'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { useGetUser } from '@/lib/api';

export default function HomePage() {
  const { user, isLoading } = useGetUser();
  const router = useRouter();

  useEffect(() => {
    if (!isLoading) {
      router.replace(user ? '/dashboard' : '/login');
    }
  }, [user, isLoading, router]);

  return null;
}
