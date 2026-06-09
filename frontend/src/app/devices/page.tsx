'use client';
import { useEffect, useState } from 'react';
import {
  Box, Button, FormControl, FormLabel, Heading, HStack, Input,
  Modal, ModalBody, ModalCloseButton, ModalContent, ModalFooter,
  ModalHeader, ModalOverlay, Select, Text, VStack, useDisclosure,
} from '@chakra-ui/react';
import NextLink from 'next/link';
import NavBar from '@/components/NavBar';
import { createDevice, deleteDevice, listDevices, listTemplates, ManagedDevice, Template } from '@/lib/api';

export default function DevicesPage() {
  const [devices, setDevices] = useState<ManagedDevice[]>([]);
  const [templates, setTemplates] = useState<Template[]>([]);
  const [loading, setLoading] = useState(true);
  const [form, setForm] = useState({ name: '', template_id: '' });
  const { isOpen, onOpen, onClose } = useDisclosure();

  useEffect(() => {
    Promise.all([listDevices(), listTemplates()])
      .then(([ds, ts]) => { setDevices(ds); setTemplates(ts); })
      .finally(() => setLoading(false));
  }, []);

  const handleCreate = async () => {
    if (!form.name.trim() || !form.template_id) return;
    const d = await createDevice(form.name.trim(), form.template_id);
    setDevices(prev => [d, ...prev]);
    setForm({ name: '', template_id: '' });
    onClose();
  };

  const handleDelete = async (id: string) => {
    await deleteDevice(id);
    setDevices(prev => prev.filter(d => d.id !== id));
  };

  const templateName = (id: string) => templates.find(t => t.id === id)?.name ?? id;

  return (
    <>
      <NavBar />
      <Box p={8} maxW="700px" mx="auto">
        <HStack justify="space-between" mb={6}>
          <Heading size="lg">Devices</Heading>
          <Button colorScheme="blue" onClick={onOpen}>+ Add device</Button>
        </HStack>

        {loading ? <Text color="gray.500">Loading…</Text> : (
          <VStack align="stretch" spacing={3}>
            {devices.length === 0 && <Text color="gray.500">No devices yet.</Text>}
            {devices.map(d => (
              <HStack key={d.id} p={4} borderWidth={1} borderRadius="lg" justify="space-between">
                <Box>
                  <Text fontWeight="semibold">{d.name}</Text>
                  <Text fontSize="xs" color="gray.400">Template: {templateName(d.template_id)}</Text>
                  <Text fontSize="xs" color="gray.500" fontFamily="mono">{d.id}</Text>
                </Box>
                <HStack>
                  <Button size="sm" as={NextLink} href={`/devices/${d.id}`}>Dashboard</Button>
                  <Button size="sm" colorScheme="red" variant="ghost" onClick={() => handleDelete(d.id)}>Delete</Button>
                </HStack>
              </HStack>
            ))}
          </VStack>
        )}
      </Box>

      <Modal isOpen={isOpen} onClose={onClose}>
        <ModalOverlay />
        <ModalContent>
          <ModalHeader>Add device</ModalHeader>
          <ModalCloseButton />
          <ModalBody>
            <VStack spacing={4}>
              <FormControl>
                <FormLabel>Device name</FormLabel>
                <Input placeholder="e.g. Bedroom ESP32" value={form.name} onChange={e => setForm(f => ({ ...f, name: e.target.value }))} />
              </FormControl>
              <FormControl>
                <FormLabel>Template</FormLabel>
                <Select placeholder="Select template" value={form.template_id} onChange={e => setForm(f => ({ ...f, template_id: e.target.value }))}>
                  {templates.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
                </Select>
              </FormControl>
            </VStack>
          </ModalBody>
          <ModalFooter>
            <Button colorScheme="blue" mr={3} onClick={handleCreate} isDisabled={!form.name || !form.template_id}>Create</Button>
            <Button variant="ghost" onClick={onClose}>Cancel</Button>
          </ModalFooter>
        </ModalContent>
      </Modal>
    </>
  );
}
