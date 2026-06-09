'use client';
import { useEffect, useState } from 'react';
import { Badge, Box, Heading, HStack, Text } from '@chakra-ui/react';
import { useParams } from 'next/navigation';
import { GridLayout, Layout } from 'react-grid-layout';
import 'react-grid-layout/css/styles.css';
import 'react-resizable/css/styles.css';
import NavBar from '@/components/NavBar';
import DeviceWidget from '@/components/DeviceWidget';
import { DeviceDashboard, getDeviceDashboard, useGetUser } from '@/lib/api';
import { useMqtt } from '@/hooks/useMqtt';

const COLS = 6;
const ROW_H = 140;

export default function DeviceDashboardPage() {
  const { id } = useParams<{ id: string }>();
  const { user } = useGetUser();
  const { connected, messages, publish } = useMqtt(user?.id);
  const [dashboard, setDashboard] = useState<DeviceDashboard | null>(null);
  const [liveStates, setLiveStates] = useState<Record<string, string>>({});

  useEffect(() => {
    getDeviceDashboard(id).then(setDashboard);
  }, [id]);

  useEffect(() => {
    if (!user || !dashboard) return;
    const base = `home/${user.id}/devices/${dashboard.device.id}/`;
    const updated: Record<string, string> = {};
    for (const [topic, value] of Object.entries(messages)) {
      if (topic.startsWith(base)) updated[topic.slice(base.length)] = value;
    }
    if (Object.keys(updated).length) setLiveStates(prev => ({ ...prev, ...updated }));
  }, [messages, user, dashboard]);

  const getState = (suffix: string) => liveStates[suffix] ?? dashboard?.states[suffix];

  const handleCommand = (cmdSuffix: string, value: string) => {
    if (!user || !dashboard) return;
    const base = `home/${user.id}/devices/${dashboard.device.id}`;
    publish(`${base}/${cmdSuffix}`, value);
    // Mirror to state topic for persistence without a device
    const stateSuffix = cmdSuffix.replace(/\/cmd$/, '/state').replace(/_cmd$/, '');
    publish(`${base}/${stateSuffix}`, value);
  };

  if (!dashboard) return <><NavBar /><Box p={8}><Text>Loading…</Text></Box></>;

  const { device, template, components } = dashboard;
  const layout: Layout = components.map(c => ({
    i: c.id, x: c.grid_x, y: c.grid_y, w: c.grid_w, h: c.grid_h,
  }));

  return (
    <>
      <NavBar />
      <Box p={8}>
        <HStack justify="space-between" mb={6}>
          <Box>
            <Heading size="lg">{device.name}</Heading>
            <Text color="gray.500" fontSize="sm">Template: {template.name}</Text>
          </Box>
          <Badge colorScheme={connected ? 'green' : 'red'} px={3} py={1} borderRadius="full">
            {connected ? 'Connected' : 'Disconnected'}
          </Badge>
        </HStack>

        {components.length === 0 ? (
          <Box p={12} borderWidth={1} borderRadius="lg" borderStyle="dashed" textAlign="center">
            <Text color="gray.500">This template has no components yet.</Text>
          </Box>
        ) : (
          <GridLayout
            width={1200}
            layout={layout}
            gridConfig={{ cols: COLS, rowHeight: ROW_H }}
            dragConfig={{ enabled: false }}
            resizeConfig={{ enabled: false }}
          >
            {components.map(c => (
              <Box key={c.id}>
                <DeviceWidget
                  component={c}
                  state={getState(c.topic_suffix)}
                  connected={connected}
                  onCommand={handleCommand}
                />
              </Box>
            ))}
          </GridLayout>
        )}

        <Box mt={8} p={4} borderWidth={1} borderRadius="lg">
          <Text fontSize="sm" fontWeight="semibold" mb={2}>ESP32 credentials</Text>
          <Text fontSize="xs" color="gray.500" fontFamily="mono">MQTT_USER: {user?.id}</Text>
          <Text fontSize="xs" color="gray.500" fontFamily="mono">MQTT_PASSWORD: {user?.mqtt_secret}</Text>
          <Text fontSize="xs" color="gray.500" fontFamily="mono" mt={1}>Device ID: {device.id}</Text>
          <Text fontSize="xs" color="gray.400" mt={2}>
            Topic base: home/{user?.id}/devices/{device.id}/…
          </Text>
        </Box>
      </Box>
    </>
  );
}
