'use client';

import { useEffect, useState } from 'react';
import { Badge, Box, Button, Code, Heading, HStack, Text, VStack } from '@chakra-ui/react';
import NavBar from '@/components/NavBar';
import { getDeviceStates, useGetUser } from '@/lib/api';
import { useMqtt } from '@/hooks/useMqtt';

export default function DashboardPage() {
  const { user, isLoading } = useGetUser();
  const { connected, messages, publish } = useMqtt(user?.id);
  const [ledState, setLedState] = useState<'ON' | 'OFF'>('OFF');

  // Load persisted state on first mount
  useEffect(() => {
    getDeviceStates()
      .then(states => {
        const s = states['test/led'];
        if (s === 'ON' || s === 'OFF') setLedState(s);
      })
      .catch(() => {});
  }, []);

  const ledStateTopic = user ? `home/${user.id}/devices/test/led/state` : '';
  const mqttLedState = messages[ledStateTopic];

  useEffect(() => {
    if (mqttLedState === 'ON' || mqttLedState === 'OFF') {
      console.log('[Dashboard] LED state from MQTT:', mqttLedState);
      setLedState(mqttLedState);
    }
  }, [mqttLedState]);

  const toggle = (state: 'ON' | 'OFF') => {
    if (!user) return;
    console.log('[Dashboard] toggle', state, 'connected:', connected);
    publish(`home/${user.id}/devices/test/led/cmd`, state);
    // Also publish to state so the backend persists it (ESP32 would do this in production)
    publish(`home/${user.id}/devices/test/led/state`, state);
    setLedState(state);
  };

  if (isLoading) return <><NavBar /><Box p={8}><Text>Loading...</Text></Box></>;
  if (!user) return null;

  return (
    <>
    <NavBar />
    <Box p={8} maxW="600px" mx="auto">
      <VStack align="start" spacing={8}>

        <HStack justify="space-between" w="full">
          <Box>
            <Heading size="lg">Hi {user.name.split(' ')[0]} 👋</Heading>
            <Text color="gray.500" mt={1}>{user.email}</Text>
          </Box>
          <Badge colorScheme={connected ? 'green' : 'red'} px={3} py={1} borderRadius="full">
            {connected ? 'Connected' : 'Disconnected'}
          </Badge>
        </HStack>

        <Box w="full" p={6} borderWidth={1} borderRadius="lg">
          <Heading size="md" mb={1}>Test LED</Heading>
          <Text color="gray.500" fontSize="sm" mb={4}>
            Updates in real time when the ESP32 or remote changes state.
          </Text>
          <HStack mb={4}>
            <Text fontWeight="medium">State:</Text>
            <Badge colorScheme={ledState === 'ON' ? 'yellow' : 'gray'} px={2}>
              {ledState}
            </Badge>
          </HStack>
          <HStack>
            <Button
              colorScheme="green"
              isDisabled={!connected || ledState === 'ON'}
              onClick={() => toggle('ON')}
            >
              Turn ON
            </Button>
            <Button
              colorScheme="red"
              isDisabled={!connected || ledState === 'OFF'}
              onClick={() => toggle('OFF')}
            >
              Turn OFF
            </Button>
          </HStack>
        </Box>

        <Box w="full" p={6} borderWidth={1} borderRadius="lg">
          <Heading size="md" mb={2}>ESP32 credentials</Heading>
          <Text color="gray.500" mb={4} fontSize="sm">
            Add these to <Code>credentials.h</Code> to connect your devices.
          </Text>
          <VStack align="start" spacing={2} fontSize="sm" fontFamily="mono">
            <Text><strong>MQTT_USER</strong>: {user.id}</Text>
            <Text><strong>MQTT_PASSWORD</strong>: {user.mqtt_secret}</Text>
          </VStack>
        </Box>

      </VStack>
    </Box>
    </>
  );
}
