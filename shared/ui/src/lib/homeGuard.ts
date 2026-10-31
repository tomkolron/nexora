'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { useGetUser } from './api';
import { canManage } from './home';

/**
 * For pages only the home's owner and admins use (rooms, devices,
 * integrations, Bluetooth setup): sends anyone else back to Home. The server
 * refuses their changes anyway; this keeps them out of a page full of
 * buttons that can't work.
 */
export function useManagersOnly(): boolean {
  const { user } = useGetUser();
  const router = useRouter();
  const blocked = Boolean(user) && !canManage(user);
  useEffect(() => {
    if (blocked) router.replace('/dashboard');
  }, [blocked, router]);
  return !blocked;
}
