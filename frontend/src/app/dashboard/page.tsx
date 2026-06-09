'use client';
import { useEffect, useMemo, useState } from 'react';
import {
  Badge, Box, Heading, HStack, SimpleGrid, Text, VStack,
} from '@chakra-ui/react';
import NavBar from '@/components/NavBar';
import DeviceWidget from '@/components/DeviceWidget';
import {
  DeviceDashboard, getDeviceDashboard, listDevices, listTemplates, Template, useGetUser,
} from '@/lib/api';
import { useMqtt } from '@/hooks/useMqtt';

export default function DashboardPage() {
  const { user, isLoading } = useGetUser();
  const { connected, messages, publish } = useMqtt(user?.id);

  const [rooms, setRooms] = useState<Template[]>([]);
  const [dashboards, setDashboards] = useState<Record<string, DeviceDashboard>>({});
  const [optimisticStates, setOptimisticStates] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);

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
            // Key by template/room ID — one board per room (first device wins)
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

  if (isLoading || loading) return <><NavBar /><Box p={8}><Text color="gray.500">Loading…</Text></Box></>;
  if (!user) return null;

  return (
    <>
      <NavBar />
      <Box p={8}>
        <HStack mb={6}>
          <Heading size="lg">Dashboard</Heading>
          <Badge colorScheme={connected ? 'green' : 'red'} px={2} borderRadius="full">
            {connected ? 'Connected' : 'Disconnected'}
          </Badge>
        </HStack>

        {roomBoards.length === 0 ? (
          <Box p={16} borderWidth={1} borderRadius="xl" borderStyle="dashed" textAlign="center">
            <Text color="gray.400" mb={2}>No rooms yet.</Text>
            <Text color="gray.500" fontSize="sm">
              Go to Rooms and create your first room.
            </Text>
          </Box>
        ) : (
          <VStack align="stretch" spacing={6}>
            {roomBoards.map(({ room, board }) => (
              <Box key={room.id} borderWidth={1} borderRadius="xl" overflow="hidden">
                <HStack px={5} py={3} borderBottomWidth={1} bg="gray.800">
                  <Text fontWeight="semibold">{room.name}</Text>
                </HStack>
                <Box p={4}>
                  {board.components.length === 0 ? (
                    <Text fontSize="sm" color="gray.500">No components in this room yet.</Text>
                  ) : (
                    <SimpleGrid columns={{ base: 1, sm: 2, md: 3, lg: 4 }} spacing={3}>
                      {board.components.map(c => (
                        <Box key={c.id} borderWidth={1} borderRadius="lg" minH="140px">
                          <DeviceWidget
                            component={c}
                            state={getState(board.device.id, c.topic_suffix)}
                            connected={connected}
                            onCommand={(cmd, val) => handleCommand(board.device.id, cmd, val)}
                          />
                        </Box>
                      ))}
                    </SimpleGrid>
                  )}
                </Box>
              </Box>
            ))}
          </VStack>
        )}
      </Box>
    </>
  );
}
