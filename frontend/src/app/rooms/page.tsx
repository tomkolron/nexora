'use client';
import { useEffect, useState } from 'react';
import {
  Box, Button, FormControl, FormLabel, Heading, HStack, Input,
  Modal, ModalBody, ModalCloseButton, ModalContent, ModalFooter,
  ModalHeader, ModalOverlay, SimpleGrid, Text, useDisclosure,
} from '@chakra-ui/react';
import { useRouter } from 'next/navigation';
import NextLink from 'next/link';
import NavBar from '@/components/NavBar';
import {
  createDevice, createTemplate, deleteDevice, deleteTemplate,
  listDevices, listTemplates, Template,
} from '@/lib/api';

export default function RoomsPage() {
  const [rooms, setRooms] = useState<Template[]>([]);
  const [loading, setLoading] = useState(true);
  const [name, setName] = useState('');
  const router = useRouter();
  const { isOpen, onOpen, onClose } = useDisclosure();

  useEffect(() => {
    listTemplates().then(setRooms).finally(() => setLoading(false));
  }, []);

  const handleCreate = async () => {
    if (!name.trim()) return;
    const template = await createTemplate(name.trim());
    await createDevice(name.trim(), template.id);
    setName('');
    onClose();
    router.push(`/rooms/view?id=${template.id}`);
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
                {rooms.map(r => (
                    <Box
                      key={r.id}
                      borderWidth={1} borderRadius="xl" overflow="hidden"
                      display="flex" flexDirection="column"
                    >
                      <Box px={4} pt={4} pb={3} flex={1}>
                        <Text fontWeight="semibold" fontSize="md" noOfLines={1} mb={1}>{r.name}</Text>
                        <Text fontSize="xs" color="gray.600" fontFamily="mono" noOfLines={1}>{r.id}</Text>
                      </Box>
                      <HStack px={4} pb={4} spacing={2}>
                        <Button size="sm" colorScheme="blue" as={NextLink} href={`/rooms/view?id=${r.id}`} flex={1}>
                          Open
                        </Button>
                        <Button size="sm" colorScheme="red" variant="ghost" onClick={() => handleDelete(r.id)}>
                          Delete
                        </Button>
                      </HStack>
                    </Box>
                ))}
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
