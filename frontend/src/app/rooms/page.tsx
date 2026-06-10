'use client';
import { useEffect, useState } from 'react';
import {
  Box, Button, FormControl, FormLabel, Heading, HStack, Input,
  Modal, ModalBody, ModalCloseButton, ModalContent, ModalFooter,
  ModalHeader, ModalOverlay, SimpleGrid, Text, Tooltip, useDisclosure,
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
      <Box px={{ base: 4, md: 6, lg: 8 }} py={{ base: 4, md: 6 }} maxW="1600px" mx="auto">
        <HStack justify="space-between" mb={5}>
          <Heading size="lg">Rooms</Heading>
          <Button colorScheme="blue" size="sm" onClick={onOpen}>+ New room</Button>
        </HStack>

        {loading ? <Text color="gray.500">Loading…</Text> : (
          <>
            {rooms.length === 0 ? (
              <Box p={10} borderWidth={1} borderRadius="xl" borderStyle="dashed" textAlign="center">
                <Text color="gray.500" mb={4}>No rooms yet.</Text>
                <Button colorScheme="blue" onClick={onOpen}>Create your first room</Button>
              </Box>
            ) : (
              <SimpleGrid columns={{ base: 1, sm: 2, lg: 3, '2xl': 4 }} spacing={4}>
                {rooms.map(r => {
                  const status = statuses[r.id];
                  return (
                    <Box
                      key={r.id}
                      borderWidth={1} borderRadius="xl" overflow="hidden"
                      display="flex" flexDirection="column"
                    >
                      <Box px={4} pt={4} pb={3} flex={1}>
                        <HStack spacing={2} mb={1} align="center">
                          <Text fontWeight="semibold" fontSize="md" noOfLines={1}>{r.name}</Text>
                          <Tooltip
                            label={status === 'online' ? 'Device online' : status === 'offline' ? 'Device offline' : 'Device unknown'}
                            placement="top"
                          >
                            <Box
                              w={2} h={2} borderRadius="full" flexShrink={0}
                              bg={status === 'online' ? 'green.400' : status === 'offline' ? 'orange.400' : 'gray.600'}
                            />
                          </Tooltip>
                        </HStack>
                        <Text fontSize="xs" color="gray.600" fontFamily="mono" noOfLines={1}>{r.id}</Text>
                      </Box>
                      <HStack px={4} pb={4} spacing={2}>
                        <Button size="sm" colorScheme="blue" as={NextLink} href={`/rooms/${r.id}`} flex={1}>
                          Open
                        </Button>
                        <Button size="sm" colorScheme="red" variant="ghost" onClick={() => handleDelete(r.id)}>
                          Delete
                        </Button>
                      </HStack>
                    </Box>
                  );
                })}
              </SimpleGrid>
            )}
          </>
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
