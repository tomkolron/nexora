'use client';
import { useEffect, useState } from 'react';
import {
  Box, Button, FormControl, FormLabel, Heading, HStack, Input,
  Modal, ModalBody, ModalCloseButton, ModalContent, ModalFooter,
  ModalHeader, ModalOverlay, Text, Tooltip, VStack, useDisclosure,
} from '@chakra-ui/react';
import { useRouter } from 'next/navigation';
import NextLink from 'next/link';
import NavBar from '@/components/NavBar';
import {
  createDevice, createTemplate, deleteDevice, deleteTemplate,
  getDeviceDashboard, listDevices, listTemplates, Template,
} from '@/lib/api';

export default function RoomsPage() {
  const [rooms, setRooms] = useState<Template[]>([]);
  const [statuses, setStatuses] = useState<Record<string, 'online' | 'offline' | undefined>>({});
  const [loading, setLoading] = useState(true);
  const [name, setName] = useState('');
  const router = useRouter();
  const { isOpen, onOpen, onClose } = useDisclosure();

  useEffect(() => {
    Promise.all([listTemplates(), listDevices()])
      .then(async ([tmpls, devices]) => {
        setRooms(tmpls);
        const entries = await Promise.allSettled(devices.map(d => getDeviceDashboard(d.id)));
        const map: Record<string, 'online' | 'offline' | undefined> = {};
        entries.forEach((r, i) => {
          if (r.status === 'fulfilled') {
            const s = r.value.states['status'];
            map[devices[i].template_id] = s === 'online' ? 'online' : s === 'offline' ? 'offline' : undefined;
          }
        });
        setStatuses(map);
      })
      .finally(() => setLoading(false));
  }, []);

  const handleCreate = async () => {
    if (!name.trim()) return;
    const template = await createTemplate(name.trim());
    await createDevice(name.trim(), template.id);
    setName('');
    onClose();
    router.push(`/rooms/${template.id}`);
  };

  const handleDelete = async (id: string) => {
    const allDevices = await listDevices();
    const device = allDevices.find(d => d.template_id === id);
    if (device) await deleteDevice(device.id);
    await deleteTemplate(id);
    setRooms(prev => prev.filter(r => r.id !== id));
  };

  return (
    <>
      <NavBar />
      <Box p={8} maxW="700px" mx="auto">
        <HStack justify="space-between" mb={6}>
          <Heading size="lg">Rooms</Heading>
          <Button colorScheme="blue" onClick={onOpen}>+ New room</Button>
        </HStack>

        {loading ? <Text color="gray.500">Loading…</Text> : (
          <VStack align="stretch" spacing={3}>
            {rooms.length === 0 && (
              <Box p={10} borderWidth={1} borderRadius="lg" borderStyle="dashed" textAlign="center">
                <Text color="gray.500">No rooms yet.</Text>
                <Button mt={4} colorScheme="blue" onClick={onOpen}>Create your first room</Button>
              </Box>
            )}
            {rooms.map(r => (
              <HStack key={r.id} p={4} borderWidth={1} borderRadius="lg" justify="space-between">
                <Box>
                  <HStack spacing={2} align="center">
                    <Text fontWeight="semibold">{r.name}</Text>
                    <Tooltip
                      label={statuses[r.id] === 'online' ? 'Device online' : statuses[r.id] === 'offline' ? 'Device offline' : 'Device unknown'}
                      placement="top"
                    >
                      <Box
                        w={2} h={2} borderRadius="full" flexShrink={0}
                        bg={statuses[r.id] === 'online' ? 'green.400' : statuses[r.id] === 'offline' ? 'orange.400' : 'gray.600'}
                      />
                    </Tooltip>
                  </HStack>
                  <Text fontSize="xs" color="gray.500" fontFamily="mono">{r.id}</Text>
                </Box>
                <HStack>
                  <Button size="sm" as={NextLink} href={`/rooms/${r.id}`}>Open</Button>
                  <Button size="sm" colorScheme="red" variant="ghost" onClick={() => handleDelete(r.id)}>Delete</Button>
                </HStack>
              </HStack>
            ))}
          </VStack>
        )}
      </Box>

      <Modal isOpen={isOpen} onClose={onClose}>
        <ModalOverlay />
        <ModalContent>
          <ModalHeader>New room</ModalHeader>
          <ModalCloseButton />
          <ModalBody>
            <FormControl>
              <FormLabel>Name</FormLabel>
              <Input
                placeholder="e.g. Living Room"
                value={name}
                onChange={e => setName(e.target.value)}
                onKeyDown={e => e.key === 'Enter' && handleCreate()}
                autoFocus
              />
            </FormControl>
          </ModalBody>
          <ModalFooter>
            <Button colorScheme="blue" mr={3} onClick={handleCreate} isDisabled={!name.trim()}>Create</Button>
            <Button variant="ghost" onClick={onClose}>Cancel</Button>
          </ModalFooter>
        </ModalContent>
      </Modal>
    </>
  );
}
