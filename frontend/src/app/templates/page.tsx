'use client';
import { useEffect, useState } from 'react';
import { Box, Button, Heading, HStack, IconButton, Input, Text, VStack } from '@chakra-ui/react';
import NextLink from 'next/link';
import NavBar from '@/components/NavBar';
import { createTemplate, deleteTemplate, listTemplates, Template } from '@/lib/api';

export default function TemplatesPage() {
  const [templates, setTemplates] = useState<Template[]>([]);
  const [newName, setNewName] = useState('');
  const [loading, setLoading] = useState(true);

  useEffect(() => { listTemplates().then(setTemplates).finally(() => setLoading(false)); }, []);

  const handleCreate = async () => {
    if (!newName.trim()) return;
    const t = await createTemplate(newName.trim());
    setTemplates(prev => [t, ...prev]);
    setNewName('');
  };

  const handleDelete = async (id: string) => {
    await deleteTemplate(id);
    setTemplates(prev => prev.filter(t => t.id !== id));
  };

  return (
    <>
      <NavBar />
      <Box p={8} maxW="700px" mx="auto">
        <Heading size="lg" mb={6}>Templates</Heading>

        <HStack mb={8}>
          <Input
            placeholder="New template name…"
            value={newName}
            onChange={e => setNewName(e.target.value)}
            onKeyDown={e => e.key === 'Enter' && handleCreate()}
          />
          <Button colorScheme="blue" onClick={handleCreate} flexShrink={0}>Create</Button>
        </HStack>

        {loading ? <Text color="gray.500">Loading…</Text> : (
          <VStack align="stretch" spacing={3}>
            {templates.length === 0 && <Text color="gray.500">No templates yet. Create one above.</Text>}
            {templates.map(t => (
              <HStack key={t.id} p={4} borderWidth={1} borderRadius="lg" justify="space-between">
                <Box>
                  <Text fontWeight="semibold">{t.name}</Text>
                  <Text fontSize="xs" color="gray.500" fontFamily="mono">{t.id}</Text>
                </Box>
                <HStack>
                  <Button size="sm" as={NextLink} href={`/templates/${t.id}`}>Edit</Button>
                  <Button size="sm" colorScheme="red" variant="ghost" onClick={() => handleDelete(t.id)}>Delete</Button>
                </HStack>
              </HStack>
            ))}
          </VStack>
        )}
      </Box>
    </>
  );
}
