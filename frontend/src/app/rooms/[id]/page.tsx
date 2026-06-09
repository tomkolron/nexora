'use client';
import { useEffect, useRef, useState } from 'react';
import {
  Badge, Box, Button, Code, FormControl, FormLabel, Heading, HStack,
  Input, Modal, ModalBody, ModalCloseButton, ModalContent, ModalFooter,
  ModalHeader, ModalOverlay, NumberInput, NumberInputField, Radio, RadioGroup,
  Select, SimpleGrid, Stack, Tab, TabList, TabPanel, TabPanels, Tabs,
  Text, VStack, useDisclosure,
} from '@chakra-ui/react';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import { GridLayout, Layout } from 'react-grid-layout';
import 'react-grid-layout/css/styles.css';
import 'react-resizable/css/styles.css';
import NavBar from '@/components/NavBar';
import DeviceWidget from '@/components/DeviceWidget';
import {
  ComponentType, ManagedDevice, TemplateComponent, TemplateWithComponents,
  User, createComponent, createDevice, deleteComponent,
  getTemplate, listDevices, updateComponent, updateTemplate, useGetUser,
} from '@/lib/api';
import { useMqtt } from '@/hooks/useMqtt';

function slugify(s: string) {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || 'component';
}

const COLS = 6;
const ROW_H = 180;
type GaugePreset = 'percentage' | 'temperature' | 'range';

const defaultForm = {
  component_type: 'toggle' as ComponentType,
  label: '',
  gaugePreset: 'percentage' as GaugePreset,
  tempScale: 'C' as 'C' | 'F',
  rangeMin: '0', rangeMax: '100', rangeUnit: '',
};

function buildConfig(form: typeof defaultForm) {
  if (form.component_type !== 'gauge') return '{}';
  if (form.gaugePreset === 'percentage') return JSON.stringify({ preset: 'percentage' });
  if (form.gaugePreset === 'temperature') return JSON.stringify({ preset: 'temperature', scale: form.tempScale });
  return JSON.stringify({ preset: 'range', min: Number(form.rangeMin), max: Number(form.rangeMax), unit: form.rangeUnit });
}

function generateCode(user: User, device: ManagedDevice, components: TemplateComponent[], roomName: string): string {
  const brokerIp = (process.env.NEXT_PUBLIC_MQTT_URL ?? '')
    .replace(/^wss?:\/\//, '').replace(/:.*$/, '') || 'YOUR_BROKER_IP';
  const base = `home/${user.id}/devices/${device.id}`;

  const topicLines = components.flatMap(c => {
    const lines = [`const char* TOPIC_${slugify(c.label).toUpperCase()} = "${base}/${c.topic_suffix}";`];
    if (c.cmd_suffix) lines.push(`const char* TOPIC_${slugify(c.label).toUpperCase()}_CMD = "${base}/${c.cmd_suffix}";`);
    return lines;
  }).join('\n');

  const toggles = components.filter(c => c.component_type === 'toggle');
  const readOnly = components.filter(c => c.component_type !== 'toggle');

  const callbackBody = toggles.length
    ? toggles.map(c => {
        const v = slugify(c.label).toUpperCase();
        return `  if (String(topic) == TOPIC_${v}_CMD) {\n    if (msg == "ON") { /* TODO: turn on */ }\n    else             { /* TODO: turn off */ }\n    client.publish(TOPIC_${v}, msg.c_str());\n  }`;
      }).join('\n')
    : '  // No command topics in this room';

  const subscribeLines = toggles.map(c =>
    `    client.subscribe(TOPIC_${slugify(c.label).toUpperCase()}_CMD);`
  ).join('\n') || '    // No subscriptions';

  const publishHelpers = readOnly.map(c =>
    `void publish${slugify(c.label).replace(/_./g, m => m[1].toUpperCase())}(float v) {\n  client.publish(TOPIC_${slugify(c.label).toUpperCase()}, String(v).c_str());\n}`
  ).join('\n\n');

  return `// Room: ${roomName}
#include <WiFi.h>
#include <PubSubClient.h>

// WiFi
const char* WIFI_SSID = "YOUR_WIFI_SSID";
const char* WIFI_PASS = "YOUR_WIFI_PASSWORD";

// Nexora credentials
const char* MQTT_BROKER = "${brokerIp}";
const int   MQTT_PORT   = 1883;
const char* MQTT_USER   = "${user.id}";
const char* MQTT_PASS   = "${user.mqtt_secret}";
const char* DEVICE_ID   = "${device.id}";

// Topics
${topicLines}

WiFiClient   espClient;
PubSubClient client(espClient);

void callback(char* topic, byte* payload, unsigned int length) {
  String msg = "";
  for (unsigned int i = 0; i < length; i++) msg += (char)payload[i];
${callbackBody}
}
${publishHelpers ? `\n// Sensor helpers\n${publishHelpers}\n` : ''}
void reconnect() {
  while (!client.connected()) {
    if (client.connect(DEVICE_ID, MQTT_USER, MQTT_PASS)) {
${subscribeLines}
    } else { delay(2000); }
  }
}

void setup() {
  Serial.begin(115200);
  WiFi.begin(WIFI_SSID, WIFI_PASS);
  while (WiFi.status() != WL_CONNECTED) delay(500);
  client.setServer(MQTT_BROKER, MQTT_PORT);
  client.setCallback(callback);
}

void loop() {
  if (!client.connected()) reconnect();
  client.loop();
  // TODO: read sensors and call publish helpers here
}`;
}

export default function RoomPage() {
  const { id } = useParams<{ id: string }>();
  const searchParams = useSearchParams();
  const router = useRouter();
  const { user } = useGetUser();
  const { connected, messages, publish } = useMqtt(user?.id);

  const tabParam = searchParams.get('tab');
  const tabIndex = tabParam === 'code' ? 1 : 0;

  const [data, setData] = useState<TemplateWithComponents | null>(null);
  const [device, setDevice] = useState<ManagedDevice | null>(null);
  const [optimisticStates, setOptimisticStates] = useState<Record<string, string>>({});
  const [form, setForm] = useState(defaultForm);
  const [roomName, setRoomName] = useState('');
  const [editingName, setEditingName] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(900);
  const { isOpen: isCompOpen, onOpen: onCompOpen, onClose: onCompClose } = useDisclosure();

  useEffect(() => {
    getTemplate(id).then(async d => {
      setData(d);
      setRoomName(d.template.name);
      const allDevices = await listDevices();
      const existing = allDevices.find(dev => dev.template_id === id);
      if (existing) {
        setDevice(existing);
      } else {
        const newDevice = await createDevice(d.template.name, id);
        setDevice(newDevice);
      }
    });
  }, [id]);

  useEffect(() => {
    if (!containerRef.current) return;
    const obs = new ResizeObserver(([e]) => setWidth(e.contentRect.width));
    obs.observe(containerRef.current);
    return () => obs.disconnect();
  }, []);

  const reload = () => getTemplate(id).then(setData);

  const getState = (topicSuffix: string) => {
    if (!device) return undefined;
    return messages[`home/${user?.id}/devices/${device.id}/${topicSuffix}`]
      ?? optimisticStates[topicSuffix];
  };

  const handleCommand = (cmdSuffix: string, value: string) => {
    if (!user || !device) return;
    publish(`home/${user.id}/devices/${device.id}/${cmdSuffix}`, value);
    const stateSuffix = cmdSuffix.endsWith('_cmd') ? cmdSuffix.slice(0, -4) : 'state';
    setOptimisticStates(prev => ({ ...prev, [stateSuffix]: value }));
  };

  const saveName = async () => { await updateTemplate(id, roomName); setEditingName(false); };

  const handleAddComponent = async () => {
    if (!data) return;
    const slug = slugify(form.label);
    await createComponent(id, {
      component_type: form.component_type,
      label: form.label,
      topic_suffix: slug,
      cmd_suffix: form.component_type === 'toggle' ? `${slug}_cmd` : undefined,
      config: buildConfig(form),
      grid_x: 0,
      grid_y: data.components.length * 2,
      grid_w: 2, grid_h: 2,
    });
    await reload();
    setForm(defaultForm);
    onCompClose();
  };

  const handleLayoutChange = async (layout: Layout) => {
    if (!data) return;
    await Promise.all(layout.map(async item => {
      const c = data.components.find(x => x.id === item.i);
      if (!c) return;
      if (c.grid_x !== item.x || c.grid_y !== item.y || c.grid_w !== item.w || c.grid_h !== item.h) {
        await updateComponent(c.id, {
          component_type: c.component_type, label: c.label,
          topic_suffix: c.topic_suffix, cmd_suffix: c.cmd_suffix ?? undefined,
          config: c.config, grid_x: item.x, grid_y: item.y, grid_w: item.w, grid_h: item.h,
        });
      }
    }));
    await reload();
  };

  const handleDeleteComponent = async (cid: string) => { await deleteComponent(cid); await reload(); };

  if (!data) return <><NavBar /><Box p={8}><Text>Loading…</Text></Box></>;

  const layout: Layout = data.components.map(c => ({
    i: c.id, x: c.grid_x, y: c.grid_y, w: c.grid_w, h: c.grid_h, minW: 1, minH: 1,
  }));

  const generatedCode = user && device ? generateCode(user, device, data.components, data.template.name) : '';

  return (
    <>
      <NavBar />
      <Box p={8}>
        <HStack mb={4} justify="space-between">
          <HStack>
            {editingName ? (
              <>
                <Input value={roomName} onChange={e => setRoomName(e.target.value)} w="280px"
                  onKeyDown={e => e.key === 'Enter' && saveName()} autoFocus />
                <Button size="sm" colorScheme="blue" onClick={saveName}>Save</Button>
                <Button size="sm" variant="ghost" onClick={() => setEditingName(false)}>Cancel</Button>
              </>
            ) : (
              <>
                <Heading size="lg">{data.template.name}</Heading>
                <Button size="sm" variant="ghost" onClick={() => setEditingName(true)}>Rename</Button>
              </>
            )}
            <Badge colorScheme={connected ? 'green' : 'red'} px={2} borderRadius="full">
              {connected ? 'Connected' : 'Disconnected'}
            </Badge>
          </HStack>
          <Button variant="ghost" onClick={() => router.push('/rooms')}>← Rooms</Button>
        </HStack>

        <Tabs index={tabIndex} onChange={i => {
          router.push(`/rooms/${id}?tab=${i === 0 ? 'edit' : 'code'}`, { scroll: false });
        }}>
          <TabList mb={4}>
            <Tab>Edit layout</Tab>
            <Tab>ESP32 code</Tab>
          </TabList>

          <TabPanels>
            {/* ── Edit layout ──────────────────────────────────────────────── */}
            <TabPanel p={0}>
              <HStack justify="flex-end" mb={4}>
                <Button colorScheme="blue" onClick={onCompOpen}>+ Add component</Button>
              </HStack>
              {data.components.length === 0 ? (
                <Box p={12} borderWidth={1} borderRadius="lg" borderStyle="dashed" textAlign="center">
                  <Text color="gray.500" mb={4}>No components yet.</Text>
                  <Button colorScheme="blue" onClick={onCompOpen}>Add first component</Button>
                </Box>
              ) : (
                <Box ref={containerRef}>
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
                        <HStack className="drag-handle" cursor="grab" px={3} py={1} bg="gray.800" justify="space-between" flexShrink={0}>
                          <HStack spacing={2}>
                            <Text fontSize="xs" color="gray.500" userSelect="none">⠿</Text>
                            <Text fontSize="sm" userSelect="none">{c.label}</Text>
                            <Badge fontSize="xs">{c.component_type}</Badge>
                          </HStack>
                          <Button size="xs" colorScheme="red" variant="ghost" onClick={() => handleDeleteComponent(c.id)}>✕</Button>
                        </HStack>
                        <Box flex={1} minH={0}>
                          <DeviceWidget
                            component={c}
                            state={getState(c.topic_suffix)}
                            connected={connected}
                            onCommand={handleCommand}
                          />
                        </Box>
                      </Box>
                    ))}
                  </GridLayout>
                </Box>
              )}
              <Box mt={6} p={4} borderWidth={1} borderRadius="lg">
                <Text fontSize="xs" color="gray.500" fontFamily="mono">
                  Topics: home/<em>user_id</em>/devices/<em>device_id</em>/<em>label_slug</em> · /<em>label_slug</em>_cmd
                </Text>
              </Box>
            </TabPanel>

            {/* ── ESP32 code ───────────────────────────────────────────────── */}
            <TabPanel p={0}>
              {!device ? (
                <Box p={10} borderWidth={1} borderRadius="lg" borderStyle="dashed" textAlign="center">
                  <Text color="gray.500">Setting up room…</Text>
                </Box>
              ) : (
                <VStack align="stretch" spacing={4}>
                  <HStack>
                    <Button size="sm" onClick={() => navigator.clipboard.writeText(generatedCode)}>Copy</Button>
                  </HStack>
                  <Box borderWidth={1} borderRadius="lg" overflow="hidden">
                    <Box px={4} py={2} bg="gray.800" borderBottomWidth={1}>
                      <Text fontSize="xs" color="gray.500">
                        nexora_device.ino — fill in WiFi SSID/pass, then add your hardware logic in the TODO sections
                      </Text>
                    </Box>
                    <Box bg="gray.900" p={4} overflowX="auto" maxH="60vh" overflowY="auto">
                      <Code display="block" whiteSpace="pre" fontSize="xs" bg="transparent" color="gray.100">
                        {generatedCode}
                      </Code>
                    </Box>
                  </Box>
                </VStack>
              )}
            </TabPanel>
          </TabPanels>
        </Tabs>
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
                  <option value="gauge">Gauge (numeric)</option>
                  <option value="sensor">Sensor (read-only text)</option>
                </Select>
              </FormControl>
              <FormControl>
                <FormLabel>Label</FormLabel>
                <Input placeholder="e.g. Main Light" value={form.label}
                  onChange={e => setForm(f => ({ ...f, label: e.target.value }))} autoFocus />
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
                      <FormControl><FormLabel>Min</FormLabel>
                        <NumberInput value={form.rangeMin} onChange={v => setForm(f => ({ ...f, rangeMin: v }))}><NumberInputField /></NumberInput>
                      </FormControl>
                      <FormControl><FormLabel>Max</FormLabel>
                        <NumberInput value={form.rangeMax} onChange={v => setForm(f => ({ ...f, rangeMax: v }))}><NumberInputField /></NumberInput>
                      </FormControl>
                      <FormControl><FormLabel>Unit</FormLabel>
                        <Input placeholder="ppm, V…" value={form.rangeUnit} onChange={e => setForm(f => ({ ...f, rangeUnit: e.target.value }))} />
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
    </>
  );
}
