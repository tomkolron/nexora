'use client';
import { useEffect, useRef, useState } from 'react';
import {
  Badge, Box, Button, FormControl, FormLabel, Heading, HStack,
  Input, Modal, ModalBody, ModalCloseButton, ModalContent, ModalFooter,
  ModalHeader, ModalOverlay, Select, Text, VStack, useDisclosure,
} from '@chakra-ui/react';
import { useParams, useRouter } from 'next/navigation';
import GridLayout, { Layout, LayoutItem } from 'react-grid-layout';
import 'react-grid-layout/css/styles.css';
import 'react-resizable/css/styles.css';
import NavBar from '@/components/NavBar';
import {
  ComponentType, createComponent, deleteComponent,
  getTemplate, TemplateComponent, TemplateWithComponents,
  updateComponent, updateTemplate,
} from '@/lib/api';

const COLS = 6;
const ROW_H = 120;

const defaultForm = { component_type: 'toggle' as ComponentType, label: '', topic_suffix: '', cmd_suffix: '', config: '{}' };

export default function TemplateEditorPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const [data, setData] = useState<TemplateWithComponents | null>(null);
  const [name, setName] = useState('');
  const [editingName, setEditingName] = useState(false);
  const [form, setForm] = useState(defaultForm);
  const { isOpen, onOpen, onClose } = useDisclosure();
  const containerRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(800);

  useEffect(() => {
    getTemplate(id).then(d => { setData(d); setName(d.template.name); });
  }, [id]);

  useEffect(() => {
    if (!containerRef.current) return;
    const obs = new ResizeObserver(([e]) => setWidth(e.contentRect.width));
    obs.observe(containerRef.current);
    return () => obs.disconnect();
  }, []);

  const reload = () => getTemplate(id).then(setData);

  const saveName = async () => {
    await updateTemplate(id, name);
    setEditingName(false);
  };

  const handleAdd = async () => {
    await createComponent(id, {
      ...form,
      cmd_suffix: form.cmd_suffix || undefined,
      grid_x: 0,
      grid_y: data ? data.components.length * 2 : 0,
      grid_w: form.component_type === 'toggle' ? 2 : form.component_type === 'gauge' ? 2 : 2,
      grid_h: 2,
    });
    await reload();
    setForm(defaultForm);
    onClose();
  };

  const handleLayoutChange = async (layout: LayoutItem[]) => {
    if (!data) return;
    for (const item of layout) {
      const comp = data.components.find(c => c.id === item.i);
      if (!comp) continue;
      if (comp.grid_x !== item.x || comp.grid_y !== item.y || comp.grid_w !== item.w || comp.grid_h !== item.h) {
        await updateComponent(comp.id, {
          component_type: comp.component_type,
          label: comp.label,
          topic_suffix: comp.topic_suffix,
          cmd_suffix: comp.cmd_suffix ?? undefined,
          config: comp.config,
          grid_x: item.x,
          grid_y: item.y,
          grid_w: item.w,
          grid_h: item.h,
        });
      }
    }
    await reload();
  };

  const handleDelete = async (compId: string) => {
    await deleteComponent(compId);
    await reload();
  };

  if (!data) return <><NavBar /><Box p={8}><Text>Loading…</Text></Box></>;

  const layout: LayoutItem[] = data.components.map(c => ({
    i: c.id, x: c.grid_x, y: c.grid_y, w: c.grid_w, h: c.grid_h, minW: 1, minH: 1,
  }));

  return (
    <>
      <NavBar />
      <Box p={8}>
        <HStack mb={6} justify="space-between">
          <HStack>
            {editingName ? (
              <>
                <Input value={name} onChange={e => setName(e.target.value)} w="300px" onKeyDown={e => e.key === 'Enter' && saveName()} />
                <Button size="sm" colorScheme="blue" onClick={saveName}>Save</Button>
                <Button size="sm" variant="ghost" onClick={() => setEditingName(false)}>Cancel</Button>
              </>
            ) : (
              <>
                <Heading size="lg">{data.template.name}</Heading>
                <Button size="sm" variant="ghost" onClick={() => setEditingName(true)}>Rename</Button>
              </>
            )}
          </HStack>
          <HStack>
            <Button colorScheme="blue" onClick={onOpen}>+ Add component</Button>
            <Button variant="ghost" onClick={() => router.back()}>← Back</Button>
          </HStack>
        </HStack>

        {data.components.length === 0 ? (
          <Box p={12} borderWidth={1} borderRadius="lg" borderStyle="dashed" textAlign="center">
            <Text color="gray.500">No components yet. Add one to get started.</Text>
          </Box>
        ) : (
          <Box ref={containerRef}>
            <GridLayout
              layout={layout}
              cols={COLS}
              rowHeight={ROW_H}
              width={width}
              onLayoutChange={handleLayoutChange}
              draggableHandle=".drag-handle"
            >
              {data.components.map(c => (
                <Box key={c.id} borderWidth={1} borderRadius="lg" overflow="hidden">
                  <HStack className="drag-handle" cursor="grab" px={3} py={2} borderBottomWidth={1} bg="gray.800" justify="space-between">
                    <HStack spacing={2}>
                      <Text fontSize="xs" color="gray.400" userSelect="none">⠿</Text>
                      <Text fontSize="sm" fontWeight="medium" userSelect="none">{c.label}</Text>
                      <Badge fontSize="xs">{c.component_type}</Badge>
                    </HStack>
                    <Button size="xs" colorScheme="red" variant="ghost" onClick={() => handleDelete(c.id)}>✕</Button>
                  </HStack>
                  <Box p={3}>
                    <Text fontSize="xs" color="gray.500">state: <code>{c.topic_suffix}</code></Text>
                    {c.cmd_suffix && <Text fontSize="xs" color="gray.500">cmd: <code>{c.cmd_suffix}</code></Text>}
                  </Box>
                </Box>
              ))}
            </GridLayout>
          </Box>
        )}

        <Box mt={8} p={4} borderWidth={1} borderRadius="lg">
          <Text fontSize="sm" fontWeight="semibold" mb={2}>ESP32 topic structure</Text>
          <Text fontSize="xs" color="gray.500" fontFamily="mono">
            home/<em>user_id</em>/devices/<em>device_id</em>/<em>topic_suffix</em>
          </Text>
          <Text fontSize="xs" color="gray.400" mt={1}>
            Devices using this template will pub/sub to the topic_suffix you define per component.
          </Text>
        </Box>
      </Box>

      <Modal isOpen={isOpen} onClose={onClose}>
        <ModalOverlay />
        <ModalContent>
          <ModalHeader>Add component</ModalHeader>
          <ModalCloseButton />
          <ModalBody>
            <VStack spacing={4}>
              <FormControl>
                <FormLabel>Type</FormLabel>
                <Select value={form.component_type} onChange={e => setForm(f => ({ ...f, component_type: e.target.value as ComponentType }))}>
                  <option value="toggle">Toggle (ON/OFF)</option>
                  <option value="gauge">Gauge (numeric)</option>
                  <option value="sensor">Sensor (read-only text)</option>
                </Select>
              </FormControl>
              <FormControl>
                <FormLabel>Label</FormLabel>
                <Input placeholder="e.g. Living Room LED" value={form.label} onChange={e => setForm(f => ({ ...f, label: e.target.value }))} />
              </FormControl>
              <FormControl>
                <FormLabel>State topic suffix</FormLabel>
                <Input placeholder="e.g. led/state or temperature" value={form.topic_suffix} onChange={e => setForm(f => ({ ...f, topic_suffix: e.target.value }))} />
              </FormControl>
              {form.component_type === 'toggle' && (
                <FormControl>
                  <FormLabel>Command topic suffix</FormLabel>
                  <Input placeholder="e.g. led/cmd" value={form.cmd_suffix} onChange={e => setForm(f => ({ ...f, cmd_suffix: e.target.value }))} />
                </FormControl>
              )}
              {form.component_type === 'gauge' && (
                <FormControl>
                  <FormLabel>Config JSON</FormLabel>
                  <Input placeholder='{"min":0,"max":100,"unit":"°C"}' value={form.config} onChange={e => setForm(f => ({ ...f, config: e.target.value }))} />
                </FormControl>
              )}
            </VStack>
          </ModalBody>
          <ModalFooter>
            <Button colorScheme="blue" mr={3} onClick={handleAdd} isDisabled={!form.label || !form.topic_suffix}>Add</Button>
            <Button variant="ghost" onClick={onClose}>Cancel</Button>
          </ModalFooter>
        </ModalContent>
      </Modal>
    </>
  );
}
