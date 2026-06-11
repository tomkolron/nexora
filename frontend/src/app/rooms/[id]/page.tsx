'use client';
import { useEffect, useRef, useState } from 'react';
import {
  Badge, Box, Button, Code, FormControl, FormLabel, Heading, HStack,
  Input, Modal, ModalBody, ModalCloseButton, ModalContent, ModalFooter,
  ModalHeader, ModalOverlay, NumberInput, NumberInputField,
  Popover, PopoverBody, PopoverContent, PopoverTrigger,
  Radio, RadioGroup, Select, Stack, Tab, TabList, TabPanel, TabPanels, Tabs,
  Text, VStack, useDisclosure,
} from '@chakra-ui/react';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import { GridLayout, Layout } from 'react-grid-layout';
import 'react-grid-layout/css/styles.css';
import 'react-resizable/css/styles.css';
import NavBar from '@/components/NavBar';
import DeviceWidget, { parseComponentColor } from '@/components/DeviceWidget';
import {
  ComponentType, ManagedDevice, TemplateComponent, TemplateWithComponents,
  User, createComponent, createDevice, deleteComponent,
  getDeviceDashboard, getTemplate, listDevices, updateComponent, updateTemplate, useGetUser,
} from '@/lib/api';
import { useMqtt } from '@/hooks/useMqtt';

function slugify(s: string) {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || 'component';
}

const COLS = 6;
const ROW_H = 180;
type GaugePreset = 'percentage' | 'temperature' | 'range';

const PRESET_COLORS = ['#68D391', '#63B3ED', '#FC8181', '#F6AD55', '#B794F4', '#76E4F7', '#F687B3', '#FBD38D'];

const defaultForm = {
  component_type: 'toggle' as ComponentType,
  label: '',
  gaugePreset: 'percentage' as GaugePreset,
  tempScale: 'C' as 'C' | 'F',
  rangeMin: '0', rangeMax: '100', rangeUnit: '',
  color: '#68D391',
};

function buildConfig(form: typeof defaultForm) {
  const base = { color: form.color };
  if (form.component_type !== 'gauge') return JSON.stringify(base);
  if (form.gaugePreset === 'percentage') return JSON.stringify({ ...base, preset: 'percentage' });
  if (form.gaugePreset === 'temperature') return JSON.stringify({ ...base, preset: 'temperature', scale: form.tempScale });
  return JSON.stringify({ ...base, preset: 'range', min: Number(form.rangeMin), max: Number(form.rangeMax), unit: form.rangeUnit });
}

function generateCode(user: User, device: ManagedDevice, components: TemplateComponent[], roomName: string): string {
  const brokerHost = 'iot.trackbudget.app';
  const base = `home/${user.id}/devices/${device.id}`;

  const topicLines = [
    `const char* TOPIC_STATUS = "${base}/status";`,
    `const char* TOPIC_PING   = "${base}/ping";`,
    `const char* TOPIC_PONG   = "${base}/pong";`,
    ...components.flatMap(c => {
      const lines = [`const char* TOPIC_${slugify(c.label).toUpperCase()} = "${base}/${c.topic_suffix}";`];
      if (c.cmd_suffix) lines.push(`const char* TOPIC_${slugify(c.label).toUpperCase()}_CMD = "${base}/${c.cmd_suffix}";`);
      return lines;
    }),
  ].join('\n');

  const toggles  = components.filter(c => c.component_type === 'toggle');
  const readOnly = components.filter(c => c.component_type !== 'toggle');

  const callbackBody = [
    `  if (String(topic) == TOPIC_PING) { client.publish(TOPIC_PONG, "1", false); return; }`,
    ...(toggles.length
      ? toggles.map(c => {
          const v = slugify(c.label).toUpperCase();
          return `  if (String(topic) == TOPIC_${v}_CMD) {\n    if (msg == "ON") { /* TODO: turn on */ }\n    else             { /* TODO: turn off */ }\n    client.publish(TOPIC_${v}, msg.c_str());\n  }`;
        })
      : ['  // No command topics in this room']),
  ].join('\n');

  const subscribeLines = toggles.map(c =>
    `    client.subscribe(TOPIC_${slugify(c.label).toUpperCase()}_CMD);`
  ).join('\n') || '    // No subscriptions';

  const publishHelpers = readOnly.map(c =>
    `void publish${slugify(c.label).replace(/_./g, m => m[1].toUpperCase())}(float v) {\n  client.publish(TOPIC_${slugify(c.label).toUpperCase()}, String(v).c_str());\n}`
  ).join('\n\n');

  return `// Room: ${roomName}
// Requires: "PubSubClient" by Nick O'Leary (Library Manager). WiFiClientSecure is built-in.
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <PubSubClient.h>

// WiFi
const char* WIFI_SSID = "YOUR_WIFI_SSID";
const char* WIFI_PASS = "YOUR_WIFI_PASSWORD";

// Nexora credentials — MQTTS on port 8883 (TLS, direct)
const char* MQTT_BROKER = "${brokerHost}";
const int   MQTT_PORT   = 8883;
const char* MQTT_USER   = "${user.id}";
const char* MQTT_PASS   = "${user.mqtt_secret}";
const char* DEVICE_ID   = "${device.id}";

// Topics
${topicLines}

WiFiClientSecure net;
PubSubClient     client(net);

void callback(char* topic, byte* payload, unsigned int length) {
  String msg = "";
  for (unsigned int i = 0; i < length; i++) msg += (char)payload[i];
${callbackBody}
}
${publishHelpers ? `\n// Sensor helpers\n${publishHelpers}\n` : ''}
void reconnect() {
  while (!client.connected()) {
    if (client.connect(DEVICE_ID, MQTT_USER, MQTT_PASS, TOPIC_STATUS, 0, true, "offline")) {
      client.subscribe(TOPIC_PING);
${subscribeLines}
    } else { delay(2000); }
  }
}

void setup() {
  Serial.begin(115200);
  WiFi.begin(WIFI_SSID, WIFI_PASS);
  while (WiFi.status() != WL_CONNECTED) delay(500);
  // ISRG Root X1 — root CA for all Let's Encrypt certificates
  static const char* root_ca =
    "-----BEGIN CERTIFICATE-----\\n"
    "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\\n"
    "-----END CERTIFICATE-----\\n";
  net.setCACert(root_ca);
  client.setServer(MQTT_BROKER, MQTT_PORT);
  client.setCallback(callback);
  client.setBufferSize(512);
}

void loop() {
  if (!client.connected()) reconnect();
  client.loop();

  // TODO: read sensors and publish here
}`;
}

export default function RoomPage() {
  const { id } = useParams<{ id: string }>();
  const searchParams = useSearchParams();
  const router = useRouter();
  const { user } = useGetUser();
  const { connected, messages, timestamps, publish } = useMqtt(user?.id);
  const [, setTick] = useState(0);
  // Re-render every 10 s so stale-status checks update without needing an MQTT message
  useEffect(() => {
    const id = setInterval(() => setTick(t => t + 1), 10_000);
    return () => clearInterval(id);
  }, []);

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
      const dev = existing ?? await createDevice(d.template.name, id);
      setDevice(dev);
      const dashboard = await getDeviceDashboard(dev.id);
      // The backend stores commands under cmd_suffix keys (e.g. "light_cmd").
      // Map each component's cmd key → state key so getState("light") finds the value.
      const seeded: Record<string, string> = { ...dashboard.states };
      for (const comp of d.components) {
        if (comp.cmd_suffix) {
          const cmdVal = dashboard.states[comp.cmd_suffix];
          if (cmdVal !== undefined && seeded[comp.topic_suffix] === undefined) {
            seeded[comp.topic_suffix] = cmdVal;
          }
        }
      }
      setOptimisticStates(seeded);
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

  // pong is a separate topic that is NEVER retained, so its timestamp is always
  // from a live device response — no retained-message confusion possible.
  // Timeout is 35 s (slightly over the 30 s ping interval).
  const PONG_TIMEOUT_MS = 35_000;
  const deviceStatus: 'online' | 'offline' = (() => {
    if (!device || !user) return 'offline';
    const pongTopic   = `home/${user.id}/devices/${device.id}/pong`;
    const statusTopic = `home/${user.id}/devices/${device.id}/status`;
    if (messages[statusTopic] === 'offline') return 'offline';
    const pongTs = timestamps[pongTopic];
    if (pongTs) return (Date.now() - pongTs < PONG_TIMEOUT_MS) ? 'online' : 'offline';
    if (optimisticStates['status'] === 'offline') return 'offline';
    return 'offline';
  })();
  const deviceOnline = deviceStatus === 'online';

  // Ping the device on connect and every 30 s to detect live presence
  useEffect(() => {
    if (!device || !user || !connected) return;
    publish(`home/${user.id}/devices/${device.id}/ping`, '1');
  }, [device?.id, connected]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!device || !user) return;
    const id = setInterval(() => {
      if (connected) publish(`home/${user.id}/devices/${device.id}/ping`, '1');
    }, 30_000);
    return () => clearInterval(id);
  }, [device?.id, user?.id, connected]); // eslint-disable-line react-hooks/exhaustive-deps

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

  const handleColorChange = async (c: TemplateComponent, color: string) => {
    let currentCfg: Record<string, unknown> = {};
    try { currentCfg = JSON.parse(c.config) ?? {}; } catch { /* ignore */ }
    await updateComponent(c.id, {
      component_type: c.component_type, label: c.label,
      topic_suffix: c.topic_suffix, cmd_suffix: c.cmd_suffix ?? undefined,
      config: JSON.stringify({ ...currentCfg, color }),
      grid_x: c.grid_x, grid_y: c.grid_y, grid_w: c.grid_w, grid_h: c.grid_h,
    });
    await reload();
  };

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
            <Badge
              colorScheme={deviceStatus === 'online' ? 'green' : 'orange'}
              px={2} borderRadius="full" variant="subtle"
            >
              {deviceStatus === 'online' ? '● Device online' : '○ Device offline'}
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
                      <Box key={c.id} display="flex" flexDirection="column" borderWidth={1} borderRadius="lg" overflow="hidden" opacity={deviceOnline ? 1 : 0.45} transition="opacity 0.3s">
                        <HStack className="drag-handle" cursor="grab" px={3} py={1} bg="gray.800" justify="space-between" flexShrink={0}>
                          <HStack spacing={2}>
                            <Text fontSize="xs" color="gray.500" userSelect="none">⠿</Text>
                            <Text fontSize="sm" userSelect="none">{c.label}</Text>
                            <Badge fontSize="xs">{c.component_type}</Badge>
                          </HStack>
                          <HStack spacing={1}>
                            <Popover placement="bottom-end">
                              <PopoverTrigger>
                                <Box
                                  as="button"
                                  w="14px" h="14px"
                                  borderRadius="full"
                                  bg={parseComponentColor(c.config)}
                                  border="1.5px solid"
                                  borderColor="whiteAlpha.400"
                                  cursor="pointer"
                                  className="nodrag"
                                  flexShrink={0}
                                />
                              </PopoverTrigger>
                              <PopoverContent w="auto" minW={0} p={0} className="nodrag">
                                <PopoverBody p={2}>
                                  <HStack spacing={1}>
                                    {PRESET_COLORS.map(clr => (
                                      <Box
                                        key={clr}
                                        as="button"
                                        w="20px" h="20px"
                                        borderRadius="full"
                                        bg={clr}
                                        border="2px solid"
                                        borderColor={parseComponentColor(c.config) === clr ? 'white' : 'transparent'}
                                        cursor="pointer"
                                        onClick={() => handleColorChange(c, clr)}
                                        flexShrink={0}
                                      />
                                    ))}
                                    <Box
                                      as="input"
                                      type="color"
                                      value={parseComponentColor(c.config)}
                                      onChange={(e: React.ChangeEvent<HTMLInputElement>) => handleColorChange(c, e.target.value)}
                                      w="20px" h="20px"
                                      borderRadius="full"
                                      cursor="pointer"
                                      border="none"
                                      p={0}
                                      title="Custom color"
                                    />
                                  </HStack>
                                </PopoverBody>
                              </PopoverContent>
                            </Popover>
                            <Button size="xs" colorScheme="red" variant="ghost" className="nodrag" onClick={() => handleDeleteComponent(c.id)}>✕</Button>
                          </HStack>
                        </HStack>
                        <Box flex={1} minH={0}>
                          <DeviceWidget
                            component={c}
                            state={getState(c.topic_suffix)}
                            connected={connected && deviceOnline}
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
              <FormControl>
                <FormLabel>Color</FormLabel>
                <HStack spacing={2} flexWrap="wrap">
                  {PRESET_COLORS.map(c => (
                    <Box
                      key={c}
                      w={6} h={6}
                      bg={c}
                      borderRadius="full"
                      cursor="pointer"
                      border="2px solid"
                      borderColor={form.color === c ? 'white' : 'transparent'}
                      onClick={() => setForm(f => ({ ...f, color: c }))}
                    />
                  ))}
                  <Box
                    as="input"
                    type="color"
                    value={form.color}
                    onChange={(e: React.ChangeEvent<HTMLInputElement>) => setForm(f => ({ ...f, color: e.target.value }))}
                    w={6} h={6}
                    borderRadius="full"
                    cursor="pointer"
                    border="none"
                    p={0}
                    title="Custom color"
                  />
                </HStack>
              </FormControl>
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
