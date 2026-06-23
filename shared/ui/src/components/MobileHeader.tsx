'use client';

import NexoraLogo from '@/components/NexoraLogo';
import LogoutButton from '@/components/LogoutButton';

export default function MobileHeader() {
  return (
    <div style={{
      padding: '14px 18px',
      flexShrink: 0,
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'space-between',
      borderBottom: '2px solid #21242c',
      background: '#0e0f13',
    }}>
      <NexoraLogo />
      <LogoutButton />
    </div>
  );
}
