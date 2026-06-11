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
  const mqttUrl    = process.env.NEXT_PUBLIC_MQTT_URL ?? '';
  const brokerHost = mqttUrl.replace(/^wss?:\/\//, '').split('/')[0].split(':')[0] || 'YOUR_BROKER_HOST';
  const wsPath     = '/' + (mqttUrl.replace(/^wss?:\/\//, '').split('/').slice(1).join('/') || 'mqtt');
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

// Nexora credentials
const char* MQTT_BROKER = "${brokerHost}";
const char* MQTT_PATH   = "${wsPath}";
const int   MQTT_PORT   = 443;
const char* MQTT_USER   = "${user.id}";
const char* MQTT_PASS   = "${user.mqtt_secret}";
const char* DEVICE_ID   = "${device.id}";

// Topics
${topicLines}

// ── MQTT-over-WebSocket-Secure client ────────────────────────────────────────
class WSSClient : public WiFiClientSecure {
  const char* _path;
  uint8_t _buf[1024]; size_t _bLen=0, _bPos=0;
  void _readFrame() {
    if (WiFiClientSecure::available()<2) return;
    uint8_t b0=WiFiClientSecure::read(), b1=WiFiClientSecure::read();
    uint8_t op=b0&0x0F; size_t len=b1&0x7F;
    if (len==126){while(WiFiClientSecure::available()<2)delay(1);len=((uint16_t)WiFiClientSecure::read()<<8)|WiFiClientSecure::read();}
    if (op==0x8){stop();return;}
    if (op==0x9){uint8_t p[6]={0x8A,0x80,0,0,0,0};WiFiClientSecure::write(p,6);return;}
    size_t n=min(len,sizeof(_buf)); unsigned long t=millis()+3000; size_t i=0;
    while(i<n&&millis()<t) if(WiFiClientSecure::available()) _buf[i++]=WiFiClientSecure::read();
    _bLen=i; _bPos=0;
  }
public:
  WSSClient(const char* path):_path(path){setInsecure();}
  int connect(const char* host, uint16_t port) override {
    if(!WiFiClientSecure::connect(host,port)) return 0;
    String hs=String("GET ")+_path+" HTTP/1.1\\r\\nHost: "+host+"\\r\\n"
      +"Upgrade: websocket\\r\\nConnection: Upgrade\\r\\n"
      +"Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\\r\\n"
      +"Sec-WebSocket-Protocol: mqtt\\r\\nSec-WebSocket-Version: 13\\r\\n\\r\\n";
    WiFiClientSecure::print(hs);
    String resp=""; unsigned long t=millis()+5000;
    while(millis()<t){while(WiFiClientSecure::available())resp+=(char)WiFiClientSecure::read();if(resp.indexOf("\\r\\n\\r\\n")>=0)break;delay(10);}
    return resp.indexOf("101")>=0?1:0;
  }
  size_t write(const uint8_t* buf, size_t size) override {
    static const uint8_t mk[4]={0xAB,0xCD,0xEF,0x12};
    uint8_t hdr[10]; size_t hl;
    hdr[0]=0x82;
    if(size<=125){hdr[1]=0x80|size;hl=2;}else{hdr[1]=0x80|126;hdr[2]=size>>8;hdr[3]=size&0xFF;hl=4;}
    memcpy(hdr+hl,mk,4);hl+=4; WiFiClientSecure::write(hdr,hl);
    uint8_t tmp[64]; size_t sent=0;
    while(sent<size){size_t c=min(size-sent,sizeof(tmp));for(size_t i=0;i<c;i++)tmp[i]=buf[sent+i]^mk[(sent+i)%4];WiFiClientSecure::write(tmp,c);sent+=c;}
    return sent;
  }
  size_t write(uint8_t b) override {return write(&b,1);}
  int available() override {
    if(_bPos<_bLen) return _bLen-_bPos;
    if(WiFiClientSecure::available()>=2) _readFrame();
    return _bLen-_bPos;
  }
  int read() override {
    if(_bPos>=_bLen){unsigned long t=millis()+3000;while(millis()<t){if(WiFiClientSecure::available()>=2){_readFrame();break;}delay(1);}}
    return _bPos<_bLen?_buf[_bPos++]:-1;
  }
  int read(uint8_t* buf, size_t size) override {size_t n=0;while(n<size){int b=read();if(b<0)break;buf[n++]=b;}return n;}
};
// ─────────────────────────────────────────────────────────────────────────────

WSSClient    net(MQTT_PATH);
PubSubClient client(net);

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
  client.setServer(MQTT_BROKER, MQTT_PORT);
  client.setCallback(callback);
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
