'use client';
import { useEffect, useMemo, useState } from 'react';
import {
  Badge, Box, Heading, HStack, SimpleGrid, Text, Tooltip, VStack,
} from '@chakra-ui/react';
import NavBar from '@/components/NavBar';
import DeviceWidget from '@/components/DeviceWidget';
import {
  DeviceDashboard, getDeviceDashboard, listDevices, listTemplates, Template, useGetUser,
} from '@/lib/api';
import { useMqtt } from '@/hooks/useMqtt';

export default function DashboardPage() {
  const { user, isLoading } = useGetUser();
  const { connected, messages, timestamps, publish } = useMqtt(user?.id);
  const [, setTick] = useState(0);
  useEffect(() => {
    const id = setInterval(() => setTick(t => t + 1), 10_000);
    return () => clearInterval(id);
  }, []);

  const [rooms, setRooms] = useState<Template[]>([]);
  const [dashboards, setDashboards] = useState<Record<string, DeviceDashboard>>({});
  const [optimisticStates, setOptimisticStates] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);

  const PONG_TIMEOUT_MS = 35_000;

  useEffect(() => {
    if (!user) return;
    Promise.all([listTemplates(), listDevices()])
      .then(async ([tmpls, devices]) => {
        setRooms(tmpls);
        const results = await Promise.allSettled(
          devices.map(d => getDeviceDashboard(d.id))
        );
        const boardMap: Record<string, DeviceDashboard> = {};
        results.forEach((r, i) => {
          if (r.status === 'fulfilled') {
            const board = r.value;
            if (!boardMap[board.device.template_id]) {
              boardMap[board.device.template_id] = board;
            }
          }
        });
        setDashboards(boardMap);
      })
      .finally(() => setLoading(false));
  }, [user]);

  const getState = (deviceId: string, topicSuffix: string) =>
    messages[`home/${user?.id}/devices/${deviceId}/${topicSuffix}`]
    ?? optimisticStates[`${deviceId}/${topicSuffix}`]
    ?? dashboards[Object.keys(dashboards).find(k => dashboards[k].device.id === deviceId) ?? '']?.states[topicSuffix];

  const getDeviceStatus = (deviceId: string): 'online' | 'offline' | undefined => {
    const pongTopic   = `home/${user?.id}/devices/${deviceId}/pong`;
    const statusTopic = `home/${user?.id}/devices/${deviceId}/status`;
    if (messages[statusTopic] === 'offline') return 'offline';
    const pongTs = timestamps[pongTopic];
    if (pongTs) return (Date.now() - pongTs < PONG_TIMEOUT_MS) ? 'online' : 'offline';
    if (getState(deviceId, 'status') === 'offline') return 'offline';
    return undefined;
  };

  const deviceIds = useMemo(() => Object.values(dashboards).map(b => b.device.id), [dashboards]);
  useEffect(() => {
    if (!user || !connected || deviceIds.length === 0) return;
    deviceIds.forEach(id => publish(`home/${user.id}/devices/${id}/ping`, '1'));
  }, [connected, deviceIds.join(',')]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!user || deviceIds.length === 0) return;
    const interval = setInterval(() => {
      if (connected) deviceIds.forEach(id => publish(`home/${user.id}/devices/${id}/ping`, '1'));
    }, 30_000);
    return () => clearInterval(interval);
  }, [deviceIds.join(','), connected]); // eslint-disable-line react-hooks/exhaustive-deps

  const handleCommand = (deviceId: string, cmdSuffix: string, value: string) => {
    if (!user) return;
    publish(`home/${user.id}/devices/${deviceId}/${cmdSuffix}`, value);
    const stateSuffix = cmdSuffix.endsWith('_cmd') ? cmdSuffix.slice(0, -4) : 'state';
    setOptimisticStates(prev => ({ ...prev, [`${deviceId}/${stateSuffix}`]: value }));
  };

  const roomBoards = useMemo(() =>
    rooms
      .map(r => ({ room: r, board: dashboards[r.id] ?? null }))
      .filter(rb => rb.board !== null),
    [rooms, dashboards]
  );

  if (isLoading || loading) return <><NavBar /><Box p={6}><Text color="gray.500">Loading…</Text></Box></>;
  if (!user) return null;

  return (
    <>
      <NavBar />
      <Box px={{ base: 4, md: 6, lg: 8 }} py={{ base: 4, md: 6 }} maxW="1600px" mx="auto">
        <HStack mb={5}>
          <Heading size="lg">Dashboard</Heading>
          <Badge colorScheme={connected ? 'green' : 'red'} px={2} borderRadius="full" variant="subtle">
            {connected ? '● Broker' : '○ Broker'}
          </Badge>
        </HStack>

        {roomBoards.length === 0 ? (
          <Box p={16} borderWidth={1} borderRadius="xl" borderStyle="dashed" textAlign="center">
            <Text color="gray.400" mb={2}>No rooms yet.</Text>
            <Text color="gray.500" fontSize="sm">Go to Rooms and create your first room.</Text>
          </Box>
        ) : (
          /* Rooms side-by-side on wide screens, stacked on narrow */
          <SimpleGrid columns={{ base: 1, xl: 2 }} spacing={5}>
            {roomBoards.map(({ room, board }) => {
              const devStatus = getDeviceStatus(board.device.id);
              const devOnline = devStatus === 'online';
              const statusLabel = devStatus === 'online' ? 'Device online' : devStatus === 'offline' ? 'Device offline' : 'Device unknown';
              return (
                <Box key={room.id} borderWidth={1} borderRadius="xl" overflow="hidden">
                  <HStack px={4} py={3} borderBottomWidth={1} bg="gray.800" spacing={2}>
                    <Text fontWeight="semibold" fontSize="sm">{room.name}</Text>
                    <Tooltip label={statusLabel} placement="top">
                      <Box
                        w={2} h={2} borderRadius="full" flexShrink={0}
                        bg={devStatus === 'online' ? 'green.400' : devStatus === 'offline' ? 'orange.400' : 'gray.600'}
                        transition="background 0.3s"
                      />
                    </Tooltip>
                  </HStack>
                  <Box p={3}>
                    {board.components.length === 0 ? (
                      <Text fontSize="sm" color="gray.500" py={2}>No components in this room yet.</Text>
                    ) : (
                      /* Auto-fit: 2 per row on mobile, more as the card grows */
                      <SimpleGrid minChildWidth="150px" spacing={3}>
                        {board.components.map(c => (
                          <Box
                            key={c.id}
                            borderWidth={1} borderRadius="lg"
                            minH="155px"
                            opacity={!devOnline && devStatus !== undefined ? 0.45 : 1}
                            transition="opacity 0.3s"
                          >
                            <DeviceWidget
                              component={c}
                              state={getState(board.device.id, c.topic_suffix)}
                              connected={connected && devOnline}
                              onCommand={(cmd, val) => handleCommand(board.device.id, cmd, val)}
                            />
                          </Box>
                        ))}
                      </SimpleGrid>
                    )}
                  </Box>
                </Box>
              );
            })}
          </SimpleGrid>
        )}
      </Box>
    </>
  );
}
