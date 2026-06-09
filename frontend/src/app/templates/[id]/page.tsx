'use client';
import { useEffect, useRef, useState } from 'react';
import {
  Badge, Box, Button, Divider, FormControl, FormLabel, Heading, HStack,
  Input, Modal, ModalBody, ModalCloseButton, ModalContent, ModalFooter,
  ModalHeader, ModalOverlay, NumberInput, NumberInputField, Radio, RadioGroup,
  Select, Stack, Text, VStack, useDisclosure,
} from '@chakra-ui/react';
import { useParams, useRouter } from 'next/navigation';
import { GridLayout, Layout } from 'react-grid-layout';
import 'react-grid-layout/css/styles.css';
import 'react-resizable/css/styles.css';
import NavBar from '@/components/NavBar';
import DeviceWidget from '@/components/DeviceWidget';
import {
  ComponentType, createComponent, createDevice, deleteComponent,
  getTemplate, listDevices, ManagedDevice, TemplateComponent, TemplateWithComponents,
  updateComponent, updateTemplate, deleteDevice,
} from '@/lib/api';

const COLS = 6;
const ROW_H = 160;

type GaugePreset = 'percentage' | 'temperature' | 'range';

const defaultForm = {
  component_type: 'toggle' as ComponentType,
  label: '',
  gaugePreset: 'percentage' as GaugePreset,
  tempScale: 'C' as 'C' | 'F',
  rangeMin: '0',
  rangeMax: '100',
  rangeUnit: '',
};

function buildConfig(form: typeof defaultForm): string {
  if (form.component_type !== 'gauge') return '{}';
  if (form.gaugePreset === 'percentage') return JSON.stringify({ preset: 'percentage' });
  if (form.gaugePreset === 'temperature') return JSON.stringify({ preset: 'temperature', scale: form.tempScale });
  return JSON.stringify({ preset: 'range', min: Number(form.rangeMin), max: Number(form.rangeMax), unit: form.rangeUnit });
}

export default function TemplateEditorPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const [data, setData] = useState<TemplateWithComponents | null>(null);
  const [devices, setDevices] = useState<ManagedDevice[]>([]);
  const [name, setName] = useState('');
  const [editingName, setEditingName] = useState(false);
  const [form, setForm] = useState(defaultForm);
  const [deviceName, setDeviceName] = useState('');
  const { isOpen: isCompOpen, onOpen: onCompOpen, onClose: onCompClose } = useDisclosure();
  const { isOpen: isDevOpen, onOpen: onDevOpen, onClose: onDevClose } = useDisclosure();
  const containerRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(800);

  const reload = () => getTemplate(id).then(setData);
  const reloadDevices = () => listDevices().then(ds => setDevices(ds.filter(d => d.template_id === id)));

  useEffect(() => {
    reload().then(d => { if (d) { setName((d as TemplateWithComponents).template.name); } });
    reloadDevices();
  }, [id]);

  useEffect(() => {
    if (!containerRef.current) return;
    const obs = new ResizeObserver(([e]) => setWidth(e.contentRect.width));
    obs.observe(containerRef.current);
    return () => obs.disconnect();
  }, []);

  const saveName = async () => { await updateTemplate(id, name); setEditingName(false); };

  const handleAddComponent = async () => {
    await createComponent(id, {
      component_type: form.component_type,
      label: form.label,
      topic_suffix: 'state',
      cmd_suffix: form.component_type === 'toggle' ? 'cmd' : undefined,
      config: buildConfig(form),
      grid_x: 0,
      grid_y: data ? data.components.length * 2 : 0,
      grid_w: 2,
      grid_h: 2,
    });
    await reload();
    setForm(defaultForm);
    onCompClose();
  };

  const handleLayoutChange = async (layout: Layout) => {
    if (!data) return;
    await Promise.all(layout.map(async item => {
      const comp = data.components.find(c => c.id === item.i);
      if (!comp) return;
      if (comp.grid_x !== item.x || comp.grid_y !== item.y || comp.grid_w !== item.w || comp.grid_h !== item.h) {
        await updateComponent(comp.id, {
          component_type: comp.component_type,
          label: comp.label,
          topic_suffix: comp.topic_suffix,
          cmd_suffix: comp.cmd_suffix ?? undefined,
          config: comp.config,
          grid_x: item.x, grid_y: item.y, grid_w: item.w, grid_h: item.h,
        });
      }
    }));
    await reload();
  };

  const handleDeleteComponent = async (compId: string) => {
    await deleteComponent(compId);
    await reload();
  };

  const handleAddDevice = async () => {
    if (!deviceName.trim()) return;
    await createDevice(deviceName.trim(), id);
    setDeviceName('');
    onDevClose();
    await reloadDevices();
  };

  const handleDeleteDevice = async (devId: string) => {
    await deleteDevice(devId);
    await reloadDevices();
  };

  if (!data) return <><NavBar /><Box p={8}><Text>Loading…</Text></Box></>;

  const layout: Layout = data.components.map(c => ({
    i: c.id, x: c.grid_x, y: c.grid_y, w: c.grid_w, h: c.grid_h, minW: 1, minH: 1,
  }));

  return (
    <>
      <NavBar />
      <Box p={8}>
        {/* Header */}
        <HStack mb={6} justify="space-between">
          <HStack>
            {editingName ? (
              <>
                <Input value={name} onChange={e => setName(e.target.value)} w="300px" onKeyDown={e => e.key === 'Enter' && saveName()} autoFocus />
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
            <Button colorScheme="blue" onClick={onCompOpen}>+ Add component</Button>
            <Button variant="ghost" onClick={() => router.back()}>← Back</Button>
          </HStack>
        </HStack>

        {/* Component grid */}
        {data.components.length === 0 ? (
          <Box p={12} borderWidth={1} borderRadius="lg" borderStyle="dashed" textAlign="center" mb={8}>
            <Text color="gray.500" mb={4}>No components yet.</Text>
            <Button colorScheme="blue" onClick={onCompOpen}>+ Add component</Button>
          </Box>
        ) : (
          <Box ref={containerRef} mb={8}>
            <GridLayout
              width={width}
              layout={layout}
              gridConfig={{ cols: COLS, rowHeight: ROW_H, margin: [8, 8], containerPadding: null, maxRows: Infinity }}
              dragConfig={{ enabled: true, handle: '.drag-handle' }}
              resizeConfig={{ enabled: true }}
              onLayoutChange={handleLayoutChange}
            >
              {data.components.map(c => (
                <Box key={c.id} display="flex" flexDirection="column" borderWidth={1} borderRadius="lg" overflow="hidden">
                  {/* Drag handle bar */}
                  <HStack className="drag-handle" cursor="grab" px={3} py={1} bg="gray.800" justify="space-between" flexShrink={0}>
                    <HStack spacing={2}>
                      <Text fontSize="xs" color="gray.500" userSelect="none">⠿</Text>
                      <Badge fontSize="xs" colorScheme={c.component_type === 'toggle' ? 'blue' : c.component_type === 'gauge' ? 'purple' : 'gray'}>
                        {c.component_type}
                      </Badge>
                    </HStack>
                    <Button size="xs" colorScheme="red" variant="ghost" onClick={() => handleDeleteComponent(c.id)}>✕</Button>
                  </HStack>
                  {/* Widget preview */}
                  <Box flex={1} minH={0}>
                    <DeviceWidget component={c} state={undefined} connected={false} onCommand={() => {}} />
                  </Box>
                </Box>
              ))}
            </GridLayout>
          </Box>
        )}

        <Divider mb={8} />

        {/* Devices section */}
        <HStack justify="space-between" mb={4}>
          <Heading size="md">Devices using this template</Heading>
          <Button colorScheme="teal" size="sm" onClick={onDevOpen}>+ Add device</Button>
        </HStack>
        {devices.length === 0 ? (
          <Box p={6} borderWidth={1} borderRadius="lg" borderStyle="dashed" textAlign="center">
            <Text color="gray.500" fontSize="sm">No devices yet. Add one to start controlling hardware.</Text>
          </Box>
        ) : (
          <VStack align="stretch" spacing={2}>
            {devices.map(d => (
              <HStack key={d.id} p={3} borderWidth={1} borderRadius="lg" justify="space-between">
                <Box>
                  <Text fontWeight="medium">{d.name}</Text>
                  <Text fontSize="xs" color="gray.500" fontFamily="mono">{d.id}</Text>
                </Box>
                <HStack>
                  <Button size="sm" as="a" href={`/devices/${d.id}`}>Dashboard</Button>
                  <Button size="sm" colorScheme="red" variant="ghost" onClick={() => handleDeleteDevice(d.id)}>Delete</Button>
                </HStack>
              </HStack>
            ))}
          </VStack>
        )}

        <Box mt={8} p={4} borderWidth={1} borderRadius="lg">
          <Text fontSize="sm" fontWeight="semibold" mb={1}>MQTT topic structure</Text>
          <Text fontSize="xs" color="gray.500" fontFamily="mono">home/<em>user_id</em>/devices/<em>device_id</em>/state</Text>
          <Text fontSize="xs" color="gray.500" fontFamily="mono">home/<em>user_id</em>/devices/<em>device_id</em>/cmd</Text>
        </Box>
      </Box>

      {/* Add component modal */}
      <Modal isOpen={isCompOpen} onClose={onCompClose}>
        <ModalOverlay />
        <ModalContent>
          <ModalHeader>Add component</ModalHeader>
          <ModalCloseButton />
          <ModalBody>
            <VStack spacing={4}>
              <FormControl>
                <FormLabel>Type</FormLabel>
                <Select value={form.component_type} onChange={e => setForm(f => ({ ...f, component_type: e.target.value as ComponentType }))}>
                  <option value="toggle">Toggle (ON / OFF)</option>
                  <option value="gauge">Gauge (numeric value)</option>
                  <option value="sensor">Sensor (read-only text)</option>
                </Select>
              </FormControl>
              <FormControl>
                <FormLabel>Label</FormLabel>
                <Input placeholder="e.g. Main Light" value={form.label} onChange={e => setForm(f => ({ ...f, label: e.target.value }))} autoFocus />
              </FormControl>

              {form.component_type === 'gauge' && (
                <>
                  <FormControl>
                    <FormLabel>Display type</FormLabel>
                    <RadioGroup value={form.gaugePreset} onChange={v => setForm(f => ({ ...f, gaugePreset: v as GaugePreset }))}>
                      <Stack spacing={2}>
                        <Radio value="percentage">Percentage (0 – 100%)</Radio>
                        <Radio value="temperature">Temperature</Radio>
                        <Radio value="range">Custom range</Radio>
                      </Stack>
                    </RadioGroup>
                  </FormControl>

                  {form.gaugePreset === 'temperature' && (
                    <FormControl>
                      <FormLabel>Scale</FormLabel>
                      <RadioGroup value={form.tempScale} onChange={v => setForm(f => ({ ...f, tempScale: v as 'C' | 'F' }))}>
                        <HStack spacing={6}><Radio value="C">Celsius (°C)</Radio><Radio value="F">Fahrenheit (°F)</Radio></HStack>
                      </RadioGroup>
                    </FormControl>
                  )}

                  {form.gaugePreset === 'range' && (
                    <HStack align="end">
                      <FormControl>
                        <FormLabel>Min</FormLabel>
                        <NumberInput value={form.rangeMin} onChange={v => setForm(f => ({ ...f, rangeMin: v }))}>
                          <NumberInputField />
                        </NumberInput>
                      </FormControl>
                      <FormControl>
                        <FormLabel>Max</FormLabel>
                        <NumberInput value={form.rangeMax} onChange={v => setForm(f => ({ ...f, rangeMax: v }))}>
                          <NumberInputField />
                        </NumberInput>
                      </FormControl>
                      <FormControl>
                        <FormLabel>Unit</FormLabel>
                        <Input placeholder="ppm, V, lux…" value={form.rangeUnit} onChange={e => setForm(f => ({ ...f, rangeUnit: e.target.value }))} />
                      </FormControl>
                    </HStack>
                  )}
                </>
              )}
            </VStack>
          </ModalBody>
          <ModalFooter>
            <Button colorScheme="blue" mr={3} onClick={handleAddComponent} isDisabled={!form.label.trim()}>Add</Button>
            <Button variant="ghost" onClick={onCompClose}>Cancel</Button>
          </ModalFooter>
        </ModalContent>
      </Modal>

      {/* Add device modal */}
      <Modal isOpen={isDevOpen} onClose={onDevClose}>
        <ModalOverlay />
        <ModalContent>
          <ModalHeader>Add device</ModalHeader>
          <ModalCloseButton />
          <ModalBody>
            <FormControl>
              <FormLabel>Device name</FormLabel>
              <Input placeholder="e.g. Bedroom ESP32" value={deviceName} onChange={e => setDeviceName(e.target.value)} onKeyDown={e => e.key === 'Enter' && handleAddDevice()} autoFocus />
            </FormControl>
          </ModalBody>
          <ModalFooter>
            <Button colorScheme="teal" mr={3} onClick={handleAddDevice} isDisabled={!deviceName.trim()}>Create</Button>
            <Button variant="ghost" onClick={onDevClose}>Cancel</Button>
          </ModalFooter>
        </ModalContent>
      </Modal>
    </>
  );
}
