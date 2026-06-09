'use client';
import { useEffect, useState } from 'react';
import {
  Box, Button, FormControl, FormLabel, Heading, HStack, Input,
  Modal, ModalBody, ModalCloseButton, ModalContent, ModalFooter,
  ModalHeader, ModalOverlay, Text, VStack, useDisclosure,
} from '@chakra-ui/react';
import NextLink from 'next/link';
import NavBar from '@/components/NavBar';
import { createTemplate, deleteTemplate, listTemplates, Template } from '@/lib/api';

export default function TemplatesPage() {
  const [templates, setTemplates] = useState<Template[]>([]);
  const [loading, setLoading] = useState(true);
  const [name, setName] = useState('');
  const { isOpen, onOpen, onClose } = useDisclosure();

  useEffect(() => { listTemplates().then(setTemplates).finally(() => setLoading(false)); }, []);

  const handleCreate = async () => {
    if (!name.trim()) return;
    const t = await createTemplate(name.trim());
    setTemplates(prev => [t, ...prev]);
    setName('');
    onClose();
  };

  const handleDelete = async (id: string) => {
    await deleteTemplate(id);
    setTemplates(prev => prev.filter(t => t.id !== id));
  };

  return (
    <>
      <NavBar />
      <Box p={8} maxW="700px" mx="auto">
        <HStack justify="space-between" mb={6}>
          <Heading size="lg">Templates</Heading>
          <Button colorScheme="blue" onClick={onOpen}>+ New template</Button>
        </HStack>

        {loading ? <Text color="gray.500">Loading…</Text> : (
          <VStack align="stretch" spacing={3}>
            {templates.length === 0 && (
              <Box p={10} borderWidth={1} borderRadius="lg" borderStyle="dashed" textAlign="center">
                <Text color="gray.500">No templates yet.</Text>
                <Button mt={4} colorScheme="blue" onClick={onOpen}>Create your first template</Button>
              </Box>
            )}
            {templates.map(t => (
              <HStack key={t.id} p={4} borderWidth={1} borderRadius="lg" justify="space-between">
                <Box>
                  <Text fontWeight="semibold">{t.name}</Text>
                  <Text fontSize="xs" color="gray.500" fontFamily="mono">{t.id}</Text>
                </Box>
                <HStack>
                  <Button size="sm" as={NextLink} href={`/templates/${t.id}`}>Open</Button>
                  <Button size="sm" colorScheme="red" variant="ghost" onClick={() => handleDelete(t.id)}>Delete</Button>
                </HStack>
              </HStack>
            ))}
          </VStack>
        )}
      </Box>

      <Modal isOpen={isOpen} onClose={onClose} initialFocusRef={undefined}>
        <ModalOverlay />
        <ModalContent>
          <ModalHeader>New template</ModalHeader>
          <ModalCloseButton />
          <ModalBody>
            <FormControl>
              <FormLabel>Name</FormLabel>
              <Input
                placeholder="e.g. 3-Channel LED Controller"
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
