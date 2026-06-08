'use client';

import { useEffect, useState } from 'react';
import { Badge, Box, Button, Code, Heading, HStack, Text, VStack } from '@chakra-ui/react';
import { useGetUser } from '@/lib/api';
import { useMqtt } from '@/hooks/useMqtt';

export default function DashboardPage() {
  const { user, isLoading } = useGetUser();
  const { connected, messages, publish } = useMqtt(user?.id, user?.id, user?.mqtt_secret);
  const [ledState, setLedState] = useState<'ON' | 'OFF'>('OFF');

  const ledStateTopic = user ? `home/${user.id}/devices/test/led/state` : '';

  useEffect(() => {
    if (!ledStateTopic) return;
    const val = messages[ledStateTopic];
    if (val === 'ON' || val === 'OFF') {
      console.log('[Dashboard] LED state from MQTT:', val);
      setLedState(val);
    }
  }, [messages, ledStateTopic]);

  const toggle = (state: 'ON' | 'OFF') => {
    if (!user) return;
    console.log('[Dashboard] toggle', state, 'connected:', connected);
    publish(`home/${user.id}/devices/test/led/cmd`, state);
    setLedState(state);
  };

  if (isLoading) return <Box p={8}><Text>Loading...</Text></Box>;
  if (!user) return null;

  return (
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
  );
}
