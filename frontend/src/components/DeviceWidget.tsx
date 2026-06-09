'use client';
import { Badge, Box, Button, HStack, Text } from '@chakra-ui/react';
import { TemplateComponent } from '@/lib/api';

type Props = {
  component: TemplateComponent;
  state: string | undefined;
  connected: boolean;
  onCommand: (cmdSuffix: string, value: string) => void;
};

export default function DeviceWidget({ component, state, connected, onCommand }: Props) {
  const cfg = (() => { try { return JSON.parse(component.config); } catch { return {}; } })();

  return (
    <Box h="full" p={4} borderWidth={1} borderRadius="lg" display="flex" flexDirection="column" justifyContent="space-between">
      <Text fontSize="sm" color="gray.400" mb={2}>{component.label}</Text>

      {component.component_type === 'toggle' && (
        <>
          <Badge colorScheme={state === 'ON' ? 'yellow' : 'gray'} alignSelf="start" mb={3}>
            {state ?? '—'}
          </Badge>
          {component.cmd_suffix && (
            <HStack>
              <Button size="sm" colorScheme="green" isDisabled={!connected || state === 'ON'} onClick={() => onCommand(component.cmd_suffix!, 'ON')}>ON</Button>
              <Button size="sm" colorScheme="red"   isDisabled={!connected || state === 'OFF'} onClick={() => onCommand(component.cmd_suffix!, 'OFF')}>OFF</Button>
            </HStack>
          )}
        </>
      )}

      {component.component_type === 'gauge' && (
        <Box>
          <Text fontSize="2xl" fontWeight="bold">
            {state ?? '—'}{cfg.unit ? ` ${cfg.unit}` : ''}
          </Text>
          {cfg.min !== undefined && cfg.max !== undefined && state && (
            <Box mt={2} h={2} bg="gray.600" borderRadius="full" overflow="hidden">
              <Box
                h="full"
                bg="blue.400"
                borderRadius="full"
                w={`${Math.min(100, Math.max(0, ((parseFloat(state) - cfg.min) / (cfg.max - cfg.min)) * 100))}%`}
              />
            </Box>
          )}
          {cfg.min !== undefined && cfg.max !== undefined && (
            <HStack justify="space-between" mt={1}>
              <Text fontSize="xs" color="gray.500">{cfg.min}</Text>
              <Text fontSize="xs" color="gray.500">{cfg.max}</Text>
            </HStack>
          )}
        </Box>
      )}

      {component.component_type === 'sensor' && (
        <Text fontSize="xl" fontWeight="semibold">{state ?? '—'}</Text>
      )}
    </Box>
  );
}
