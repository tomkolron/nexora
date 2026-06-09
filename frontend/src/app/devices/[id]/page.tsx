'use client';
import { useEffect, useState } from 'react';
import { Badge, Box, Button, Heading, HStack, Text } from '@chakra-ui/react';
import { useParams } from 'next/navigation';
import { GridLayout, Layout } from 'react-grid-layout';
import 'react-grid-layout/css/styles.css';
import 'react-resizable/css/styles.css';
import NextLink from 'next/link';
import NavBar from '@/components/NavBar';
import DeviceWidget from '@/components/DeviceWidget';
import { DeviceDashboard, getDeviceDashboard, useGetUser } from '@/lib/api';
import { useMqtt } from '@/hooks/useMqtt';

const COLS = 6;
const ROW_H = 200;

export default function DeviceDashboardPage() {
  const { id } = useParams<{ id: string }>();
  const { user } = useGetUser();
  const { connected, messages, publish } = useMqtt(user?.id);
  const [dashboard, setDashboard] = useState<DeviceDashboard | null>(null);
  const [liveStates, setLiveStates] = useState<Record<string, string>>({});

  useEffect(() => { getDeviceDashboard(id).then(setDashboard); }, [id]);

  // Merge incoming MQTT messages for this device into liveStates
  useEffect(() => {
    if (!user || !dashboard) return;
    const base = `home/${user.id}/devices/${dashboard.device.id}/`;
    const updated: Record<string, string> = {};
    for (const [topic, value] of Object.entries(messages)) {
      if (topic.startsWith(base)) updated[topic.slice(base.length)] = value;
    }
    if (Object.keys(updated).length) setLiveStates(prev => ({ ...prev, ...updated }));
  }, [messages, user, dashboard]);

  const getState = (topicSuffix: string) => liveStates[topicSuffix] ?? dashboard?.states[topicSuffix];

  const handleCommand = (cmdSuffix: string, value: string) => {
    if (!user || !dashboard) return;
    const base = `home/${user.id}/devices/${dashboard.device.id}`;
    // Send the command
    publish(`${base}/${cmdSuffix}`, value);
    // Mirror to state topic — ESP32 does this in production; we do it for testing without hardware
    const stateSuffix = cmdSuffix === 'cmd' ? 'state' : cmdSuffix.replace(/cmd$/, 'state');
    publish(`${base}/${stateSuffix}`, value);
    // Optimistic local update so UI reacts immediately
    setLiveStates(prev => ({ ...prev, [stateSuffix]: value }));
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
            <HStack mb={1}>
              <Heading size="lg">{device.name}</Heading>
              <Badge colorScheme={connected ? 'green' : 'red'} px={2} borderRadius="full">
                {connected ? 'Connected' : 'Disconnected'}
              </Badge>
            </HStack>
            <Text color="gray.500" fontSize="sm">
              Template: {template.name} · <Button as={NextLink} href={`/templates/${template.id}`} variant="link" size="sm" color="blue.400">Edit template</Button>
            </Text>
          </Box>
        </HStack>

        {components.length === 0 ? (
          <Box p={12} borderWidth={1} borderRadius="lg" borderStyle="dashed" textAlign="center">
            <Text color="gray.500">No components in this template yet.</Text>
            <Button mt={4} as={NextLink} href={`/templates/${template.id}`} colorScheme="blue">Edit template</Button>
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
              <Box key={c.id} borderWidth={1} borderRadius="lg" overflow="hidden">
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
          <Text fontSize="xs" fontFamily="mono" color="gray.400">MQTT_USER: {user?.id}</Text>
          <Text fontSize="xs" fontFamily="mono" color="gray.400">MQTT_PASSWORD: {user?.mqtt_secret}</Text>
          <Text fontSize="xs" fontFamily="mono" color="gray.400" mt={1}>Device ID: {device.id}</Text>
          <Text fontSize="xs" fontFamily="mono" color="gray.400">Topic: home/{user?.id}/devices/{device.id}/state · /cmd</Text>
        </Box>
      </Box>
    </>
  );
}
