'use client';

import { Badge, Box, Button, Heading, HStack, SimpleGrid, Text, VStack } from '@chakra-ui/react';
import NextLink from 'next/link';
import NavBar from '@/components/NavBar';
import { useGetUser } from '@/lib/api';
import { useMqtt } from '@/hooks/useMqtt';

export default function DashboardPage() {
  const { user, isLoading } = useGetUser();
  const { connected } = useMqtt(user?.id);

  if (isLoading) return <><NavBar /><Box p={8}><Text>Loading...</Text></Box></>;
  if (!user) return null;

  return (
    <>
      <NavBar />
      <Box p={8} maxW="800px" mx="auto">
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

          <SimpleGrid columns={2} spacing={4} w="full">
            <Box as={NextLink} href="/templates" p={6} borderWidth={1} borderRadius="lg" _hover={{ borderColor: 'blue.400', cursor: 'pointer' }}>
              <Text fontSize="2xl" mb={2}>🧩</Text>
              <Heading size="sm" mb={1}>Templates</Heading>
              <Text fontSize="sm" color="gray.500">Define reusable device layouts with components.</Text>
            </Box>
            <Box as={NextLink} href="/devices" p={6} borderWidth={1} borderRadius="lg" _hover={{ borderColor: 'blue.400', cursor: 'pointer' }}>
              <Text fontSize="2xl" mb={2}>📡</Text>
              <Heading size="sm" mb={1}>Devices</Heading>
              <Text fontSize="sm" color="gray.500">View and control all your connected devices.</Text>
            </Box>
          </SimpleGrid>

          <Box w="full" p={5} borderWidth={1} borderRadius="lg">
            <Heading size="sm" mb={3}>MQTT credentials</Heading>
            <VStack align="start" spacing={1} fontSize="sm" fontFamily="mono" color="gray.400">
              <Text>USER: {user.id}</Text>
              <Text>PASSWORD: {user.mqtt_secret}</Text>
            </VStack>
          </Box>
        </VStack>
      </Box>
    </>
  );
}
