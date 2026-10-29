'use client';
import { Suspense } from 'react';
import DeviceDetail from '@nexora/ui/components/DeviceDetail';
import { useGetUser } from '@/lib/api';
import { useMqtt } from '@/hooks/useMqtt';
import { useLocalDevices } from '@/hooks/useLocalDevices';

function DevicePageContent() {
  const { user } = useGetUser();
  const mqtt = useMqtt(user?.id, user?.mqtt_secret, user?.mqtt_broker, user?.mqtt_port, user?.mqtt_tls, user?.mqtt_url);
  const { localDevices } = useLocalDevices(user?.id, user?.mqtt_secret);
  return <DeviceDetail user={user} mqtt={mqtt} isLocal={id => localDevices.has(id)} />;
}

export default function DevicePage() {
  return (
    <Suspense fallback={<div style={{ background: '#151419', minHeight: '100dvh', padding: 22, color: '#6a6775' }}>Loading…</div>}>
      <DevicePageContent />
    </Suspense>
  );
}
