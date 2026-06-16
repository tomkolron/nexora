'use client';
import { useState, useEffect } from 'react';
import {
  Box, Button, FormControl, FormLabel, Heading, Input,
  Text, VStack, HStack, Alert, AlertIcon, AlertDescription,
  Spinner, Badge,
} from '@chakra-ui/react';
import { useRouter } from 'next/navigation';
import { bleConnect, loadProvWifi, saveProvWifi, isBleAvailable, BleSession, SSID_CHAR, PASS_CHAR, CMIT_CHAR, DID_CHAR, MUSR_CHAR, MPAS_CHAR, BRKR_CHAR, MPRT_CHAR } from '@/lib/ble';
import { isNative } from '@/lib/mobileSession';
import { useGetUser, buildFirmware } from '@/lib/api';

type Phase = 'idle' | 'scanning' | 'connected' | 'sending' | 'building' | 'done' | 'error';

export default function ProvisionPage() {
  const router = useRouter();
  const { user } = useGetUser();
  const [phase, setPhase] = useState<Phase>('idle');
  const [deviceName, setDeviceName] = useState('');
  const [ssid, setSsid] = useState('');
  const [pass, setPass] = useState('');
  const [deviceId, setDeviceId] = useState('');
  const [mqttUser, setMqttUser] = useState('');
  const [mqttPass, setMqttPass] = useState('');
  const [broker, setBroker] = useState(process.env.NEXT_PUBLIC_DEVICE_MQTT_BROKER ?? '');
  const [mqttPort, setMqttPort] = useState(process.env.NEXT_PUBLIC_DEVICE_MQTT_PORT ?? '8883');
  const [errorMsg, setErrorMsg] = useState('');
  const [session, setSession] = useState<BleSession | null>(null);

  useEffect(() => {
    if (!user) return;
    setBroker(b => b || user.mqtt_broker);
    setMqttPort(p => p || String(user.mqtt_port));
    setMqttUser(u => u || user.id);
    setMqttPass(p => p || user.mqtt_secret);
  }, [user]);

  async function doSend(s: BleSession, wifiSsid: string, wifiPass: string) {
    // Fall back to user API data if state fields haven't been populated yet
    // (race: user data may not have loaded before doSend is called on native).
    const effectiveBroker   = broker   || user?.mqtt_broker             || '';
    const effectivePort     = mqttPort || (user?.mqtt_port ? String(user.mqtt_port) : '');
    const effectiveMqttUser = mqttUser || user?.id                      || '';
    const effectiveMqttPass = mqttPass || user?.mqtt_secret             || '';
    try {
      await saveProvWifi(wifiSsid, wifiPass);
      await s.write(SSID_CHAR, wifiSsid,  true);
      await s.write(PASS_CHAR, wifiPass);
      if (deviceId)           await s.write(DID_CHAR,  deviceId);
      if (effectiveMqttUser)  await s.write(MUSR_CHAR, effectiveMqttUser);
      if (effectiveMqttPass)  await s.write(MPAS_CHAR, effectiveMqttPass);
      if (effectiveBroker)    await s.write(BRKR_CHAR, effectiveBroker, true);
      if (effectivePort)      await s.write(MPRT_CHAR, effectivePort,   true);
      await s.write(CMIT_CHAR, '1', true);
      // Kick off OTA build immediately — device is rebooting while this compiles.
      // The backend auto-triggers OTA the moment the device publishes status=online.
      if (deviceId) {
        setPhase('building');
        await buildFirmware(deviceId, { wifi_ssid: wifiSsid, wifi_pass: wifiPass });
      }
      setPhase('done');
    } catch (e) {
      setErrorMsg((e as Error).message ?? String(e));
      setPhase('error');
    }
  }

  async function scanAndConnect() {
    setPhase('scanning');
    setErrorMsg('');
    try {
      const s = await bleConnect();
      setDeviceName(s.deviceName);
      setSession(s);

      // On native: if WiFi creds are saved, send immediately without prompting.
      if (isNative()) {
        const { ssid: savedSsid, pass: savedPass } = await loadProvWifi();
        if (savedSsid) {
          setSsid(savedSsid); setPass(savedPass);
          setPhase('sending');
          await doSend(s, savedSsid, savedPass);
          return;
        }
      } else {
        // Web: pre-fill from localStorage
        const { ssid: savedSsid, pass: savedPass } = await loadProvWifi();
        if (savedSsid) { setSsid(savedSsid); setPass(savedPass); }
      }
      setPhase('connected');
    } catch (e) {
      const msg = (e as Error).message ?? String(e);
      if (msg.toLowerCase().includes('cancel') || msg.includes('No device') || msg.includes('User cancelled')) {
        setPhase('idle');
      } else {
        setErrorMsg(msg);
        setPhase('error');
      }
    }
  }

  async function sendCredentials() {
    if (!session) return;
    setPhase('sending');
    setErrorMsg('');
    await doSend(session, ssid, pass);
  }

  return (
    <Box minH="100dvh" bg="#0e0f13" color="white" p={6} display="flex" flexDirection="column">
      {/* Header */}
      <HStack mb={8} spacing={4} align="center">
        <Button variant="ghost" size="sm" color="#8a919d" onClick={() => router.push('/rooms')} px={2}>
          ← Rooms
        </Button>
        <Heading size="md" fontFamily="var(--font-space-grotesk)">Sync Device</Heading>
      </HStack>

      <Box maxW="480px" mx="auto" w="full">
        <VStack spacing={6} align="stretch">

          {/* Intro */}
          <Box bg="#16181f" borderRadius="lg" p={5} border="1px solid #2a2d36">
            <Text fontSize="sm" color="#8a919d" lineHeight="1.7" mb={3}>
              Push Wi-Fi credentials and device identity to a Nexora device via Bluetooth.
              Works with <Text as="span" color="purple.300">generic firmware</Text> (no credentials baked in)
              — credentials survive OTA reflashes and are never re-prompted.
              {isNative() && ' On mobile, saved Wi-Fi credentials are used automatically.'}
            </Text>
            <Box bg="#0e0f13" borderRadius="md" p={3} borderLeft="3px solid #6b46c1">
              <Text fontSize="xs" color="#8a919d" mb={1} fontWeight="bold" letterSpacing="0.05em">WHAT TO LOOK FOR IN THE PICKER</Text>
              <Text fontSize="sm" color="white" fontFamily="monospace">Nexora XXXXXX</Text>
              <Text fontSize="xs" color="#8a919d" mt={1}>
                Where <Text as="span" color="purple.300" fontFamily="monospace">XXXXXX</Text> is
                the last 6 digits of the device&apos;s MAC address (e.g.{' '}
                <Text as="span" fontFamily="monospace">Nexora A1B2C3</Text>).
                If you see nothing, check serial monitor — the device prints its BLE name on boot.
              </Text>
            </Box>
          </Box>

          {!isBleAvailable() && (
            <Alert status="warning" borderRadius="md" bg="#2a2518" border="1px solid #5a4a1a">
              <AlertIcon />
              <AlertDescription fontSize="sm">
                Web Bluetooth requires Chrome or Edge on desktop/Android. Safari and Firefox are not supported.
              </AlertDescription>
            </Alert>
          )}

          {/* Step 1: Scan */}
          {(phase === 'idle' || phase === 'scanning') && (
            <Box bg="#16181f" borderRadius="lg" p={5} border="1px solid #2a2d36">
              <VStack spacing={4} align="stretch">
                <HStack>
                  <Badge colorScheme="purple" borderRadius="full" px={2}>1</Badge>
                  <Text fontWeight="medium">Find nearby device</Text>
                </HStack>
                <Text fontSize="sm" color="#8a919d">
                  Power on the Nexora device. Its LED glows solid while waiting for BLE provisioning.
                  The browser will show a picker — select the entry starting with{' '}
                  <Text as="span" fontFamily="monospace" color="white">Nexora </Text>
                  followed by 6 hex digits.
                  Only devices in provisioning mode appear here.
                </Text>
                <Button
                  colorScheme="purple"
                  onClick={scanAndConnect}
                  isLoading={phase === 'scanning'}
                  loadingText="Scanning…"
                  isDisabled={!isBleAvailable()}
                >
                  Scan for Nexora devices
                </Button>
              </VStack>
            </Box>
          )}

          {/* Step 2: Enter credentials */}
          {(phase === 'connected' || phase === 'sending' || phase === 'building') && (
            <Box bg="#16181f" borderRadius="lg" p={5} border="1px solid #2a2d36">
              <VStack spacing={4} align="stretch">
                <HStack>
                  <Badge colorScheme="green" borderRadius="full" px={2}>✓</Badge>
                  <Text fontWeight="medium" color="green.300">Connected to {deviceName}</Text>
                </HStack>

                <Box borderTop="1px solid #2a2d36" pt={4}>
                  <HStack mb={4}>
                    <Badge colorScheme="purple" borderRadius="full" px={2}>2</Badge>
                    <Text fontWeight="medium">Enter Wi-Fi credentials</Text>
                  </HStack>

                  <VStack spacing={3}>
                    <FormControl isRequired>
                      <FormLabel fontSize="sm" color="#8a919d">Wi-Fi SSID</FormLabel>
                      <Input
                        value={ssid}
                        onChange={e => setSsid(e.target.value)}
                        placeholder="Your network name"
                        bg="#0e0f13"
                        autoFocus
                      />
                    </FormControl>
                    <FormControl>
                      <FormLabel fontSize="sm" color="#8a919d">Wi-Fi password</FormLabel>
                      <Input
                        type="password"
                        value={pass}
                        onChange={e => setPass(e.target.value)}
                        placeholder="Password"
                        bg="#0e0f13"
                      />
                    </FormControl>

                    <Box w="full" borderTop="1px solid #2a2d36" pt={3} mt={1}>
                      <Text fontSize="xs" color="#8a919d" mb={3} fontWeight="bold" letterSpacing="0.05em">
                        SERVER &amp; DEVICE IDENTITY — required for generic firmware
                      </Text>
                      <VStack spacing={3}>
                        <FormControl isRequired>
                          <FormLabel fontSize="sm" color="#8a919d">MQTT broker</FormLabel>
                          <Input
                            value={broker}
                            onChange={e => setBroker(e.target.value)}
                            placeholder="e.g. iot.trackbudget.app"
                            bg="#0e0f13"
                            fontFamily="monospace"
                            fontSize="sm"
                          />
                        </FormControl>
                        <FormControl>
                          <FormLabel fontSize="sm" color="#8a919d">MQTT port</FormLabel>
                          <Input
                            value={mqttPort}
                            onChange={e => setMqttPort(e.target.value)}
                            placeholder="8883"
                            bg="#0e0f13"
                            fontFamily="monospace"
                            fontSize="sm"
                            w="120px"
                          />
                        </FormControl>
                        <FormControl isRequired>
                          <FormLabel fontSize="sm" color="#8a919d">Device ID</FormLabel>
                          <Input
                            value={deviceId}
                            onChange={e => setDeviceId(e.target.value)}
                            placeholder="e.g. 558b9f07-b394-43cb-b599-e93849dfd466"
                            bg="#0e0f13"
                            fontFamily="monospace"
                            fontSize="sm"
                          />
                        </FormControl>
                        <FormControl>
                          <FormLabel fontSize="sm" color="#8a919d">MQTT username (user ID)</FormLabel>
                          <Input
                            value={mqttUser}
                            onChange={e => setMqttUser(e.target.value)}
                            placeholder="e.g. a9d7b5fc-bcf8-4b67-b492-7f729ea2c190"
                            bg="#0e0f13"
                            fontFamily="monospace"
                            fontSize="sm"
                          />
                        </FormControl>
                        <FormControl>
                          <FormLabel fontSize="sm" color="#8a919d">MQTT password</FormLabel>
                          <Input
                            type="password"
                            value={mqttPass}
                            onChange={e => setMqttPass(e.target.value)}
                            placeholder="MQTT secret"
                            bg="#0e0f13"
                          />
                        </FormControl>
                      </VStack>
                    </Box>
                  </VStack>
                </Box>

                <Button
                  colorScheme="purple"
                  onClick={sendCredentials}
                  isLoading={phase === 'sending' || phase === 'building'}
                  loadingText={phase === 'building' ? 'Building firmware…' : 'Sending…'}
                  isDisabled={!ssid.trim() || !deviceId.trim() || !broker.trim()}
                  leftIcon={phase === 'sending' ? <Spinner size="xs" /> : undefined}
                >
                  Sync device
                </Button>
              </VStack>
            </Box>
          )}

          {/* Step 3: Done */}
          {phase === 'done' && (
            <Box bg="#16181f" borderRadius="lg" p={5} border="1px solid #1a3a2a">
              <VStack spacing={4} align="stretch">
                <HStack>
                  <Badge colorScheme="green" borderRadius="full" px={2}>✓</Badge>
                  <Text fontWeight="medium" color="green.300">Synced!</Text>
                </HStack>
                <Text fontSize="sm" color="#8a919d">
                  Credentials sent to <Text as="span" color="white">{deviceName}</Text>.
                  The device will restart, connect to <Text as="span" color="white">{ssid}</Text>,
                  and flash its firmware automatically — it will appear online in the dashboard within a minute.
                </Text>
                <HStack spacing={3}>
                  <Button colorScheme="purple" size="sm" onClick={() => router.push('/rooms')}>
                    Go to Rooms
                  </Button>
                  <Button variant="ghost" size="sm" color="#8a919d"
                    onClick={() => { setPhase('idle'); setSsid(''); setPass(''); setDeviceId(''); setMqttUser(user?.id ?? ''); setMqttPass(user?.mqtt_secret ?? ''); setBroker(user?.mqtt_broker ?? process.env.NEXT_PUBLIC_DEVICE_MQTT_BROKER ?? ''); setMqttPort(user ? String(user.mqtt_port) : (process.env.NEXT_PUBLIC_DEVICE_MQTT_PORT ?? '8883')); setDeviceName(''); setSession(null); }}>
                    Sync another
                  </Button>
                </HStack>
              </VStack>
            </Box>
          )}

          {/* Error */}
          {phase === 'error' && (
            <Alert status="error" borderRadius="md" bg="#2a1818" border="1px solid #5a1a1a">
              <AlertIcon />
              <VStack align="start" spacing={1}>
                <AlertDescription fontSize="sm">{errorMsg}</AlertDescription>
                <Button size="xs" variant="ghost" color="#8a919d"
                  onClick={() => setPhase('idle')}>Try again</Button>
              </VStack>
            </Alert>
          )}

        </VStack>
      </Box>
    </Box>
  );
}
