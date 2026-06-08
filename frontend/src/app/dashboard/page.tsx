'use client';

import { useState } from 'react';
import { Box, Button, Code, Heading, HStack, Text, VStack, useToast } from '@chakra-ui/react';
import { useGetUser, controlLed } from '@/lib/api';

export default function DashboardPage() {
  const { user, isLoading } = useGetUser();
  const [ledState, setLedState] = useState<'ON' | 'OFF'>('OFF');
  const [busy, setBusy] = useState(false);
  const toast = useToast();

  const toggle = async (state: 'ON' | 'OFF') => {
    setBusy(true);
    try {
      await controlLed(state);
      setLedState(state);
    } catch {
      toast({ title: 'Failed to send command', status: 'error', duration: 3000 });
    } finally {
      setBusy(false);
    }
  };

  if (isLoading) return <Box p={8}><Text>Loading...</Text></Box>;
  if (!user) return null;

  return (
    <Box p={8} maxW="600px" mx="auto">
      <VStack align="start" spacing={8}>
        <Box>
          <Heading size="lg">Hi {user.name.split(' ')[0]} 👋</Heading>
          <Text color="gray.500" mt={1}>{user.email}</Text>
        </Box>

        {/* LED test control */}
        <Box w="full" p={6} borderWidth={1} borderRadius="lg">
          <Heading size="md" mb={4}>Test LED</Heading>
          <Text mb={4} color="gray.600">
            Current state: <strong>{ledState}</strong>
          </Text>
          <HStack>
            <Button
              colorScheme="green"
              isDisabled={ledState === 'ON' || busy}
              isLoading={busy && ledState === 'OFF'}
              onClick={() => toggle('ON')}
            >
              Turn ON
            </Button>
            <Button
              colorScheme="red"
              isDisabled={ledState === 'OFF' || busy}
              isLoading={busy && ledState === 'ON'}
              onClick={() => toggle('OFF')}
            >
              Turn OFF
            </Button>
          </HStack>
        </Box>

        {/* MQTT credentials for flashing ESP32 */}
        <Box w="full" p={6} borderWidth={1} borderRadius="lg">
          <Heading size="md" mb={2}>ESP32 credentials</Heading>
          <Text color="gray.500" mb={4} fontSize="sm">
            Add these to your <Code>credentials.h</Code> to connect your devices.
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
