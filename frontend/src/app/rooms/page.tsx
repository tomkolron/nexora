'use client';
// There's no separate Rooms page any more: rooms are created, edited, hidden
// and deleted from Home. Old links and bookmarks land there.
import { useEffect } from 'react';
import { useRouter } from 'next/navigation';

export default function RoomsPage() {
  const router = useRouter();
  useEffect(() => { router.replace('/dashboard'); }, [router]);
  return <div style={{ background: '#151419', minHeight: '100dvh' }} />;
}
