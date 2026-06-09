'use client';
import { Badge, Box, Button, HStack, Text } from '@chakra-ui/react';
import { TemplateComponent } from '@/lib/api';

type GaugeConfig =
  | { preset: 'percentage' }
  | { preset: 'temperature'; scale: 'C' | 'F' }
  | { preset: 'range'; min: number; max: number; unit?: string };

function parseGaugeConfig(raw: string): GaugeConfig {
  try {
    const cfg = JSON.parse(raw);
    if (cfg.preset === 'temperature') return cfg as GaugeConfig;
    if (cfg.preset === 'range') return cfg as GaugeConfig;
    return { preset: 'percentage' };
  } catch {
    return { preset: 'percentage' };
  }
}

function gaugeDisplay(cfg: GaugeConfig, value: string | undefined): { label: string; pct: number | null; lo: string; hi: string } {
  const num = value !== undefined ? parseFloat(value) : NaN;
  if (cfg.preset === 'percentage') {
    return { label: value !== undefined ? `${value}%` : '—', pct: isNaN(num) ? null : Math.min(100, Math.max(0, num)), lo: '0', hi: '100' };
  }
  if (cfg.preset === 'temperature') {
    const unit = cfg.scale === 'F' ? '°F' : '°C';
    const [lo, hi] = cfg.scale === 'F' ? [32, 212] : [-40, 100];
    return { label: value !== undefined ? `${value}${unit}` : '—', pct: isNaN(num) ? null : Math.min(100, Math.max(0, ((num - lo) / (hi - lo)) * 100)), lo: `${lo}${unit}`, hi: `${hi}${unit}` };
  }
  // range
  const { min, max, unit = '' } = cfg;
  return { label: value !== undefined ? `${value}${unit ? ` ${unit}` : ''}` : '—', pct: isNaN(num) ? null : Math.min(100, Math.max(0, ((num - min) / (max - min)) * 100)), lo: `${min}`, hi: `${max}` };
}

type Props = {
  component: TemplateComponent;
  state: string | undefined;
  connected: boolean;
  onCommand: (cmdSuffix: string, value: string) => void;
};

export default function DeviceWidget({ component, state, connected, onCommand }: Props) {
  return (
    <Box h="full" p={4} display="flex" flexDirection="column">
      <Text fontSize="sm" fontWeight="medium" mb={3}>{component.label}</Text>

      {component.component_type === 'toggle' && (
        <Box flex={1} display="flex" flexDirection="column" justifyContent="space-between">
          <Badge
            alignSelf="start"
            colorScheme={state === 'ON' ? 'yellow' : 'gray'}
            px={3}
            py={1}
            fontSize="sm"
            borderRadius="full"
          >
            {state ?? '—'}
          </Badge>
          <HStack mt={3}>
            <Button
              size="sm"
              colorScheme="green"
              flex={1}
              isDisabled={!connected || state === 'ON'}
              onClick={() => onCommand(component.cmd_suffix ?? 'cmd', 'ON')}
            >
              ON
            </Button>
            <Button
              size="sm"
              colorScheme="red"
              flex={1}
              isDisabled={!connected || state === 'OFF'}
              onClick={() => onCommand(component.cmd_suffix ?? 'cmd', 'OFF')}
            >
              OFF
            </Button>
          </HStack>
        </Box>
      )}

      {component.component_type === 'gauge' && (() => {
        const cfg = parseGaugeConfig(component.config);
        const { label, pct, lo, hi } = gaugeDisplay(cfg, state);
        return (
          <Box flex={1}>
            <Text fontSize="2xl" fontWeight="bold" mb={2}>{label}</Text>
            <Box h={2} bg="gray.600" borderRadius="full" overflow="hidden">
              <Box h="full" bg="blue.400" borderRadius="full" w={`${pct ?? 0}%`} transition="width 0.3s" />
            </Box>
            <HStack justify="space-between" mt={1}>
              <Text fontSize="xs" color="gray.500">{lo}</Text>
              <Text fontSize="xs" color="gray.500">{hi}</Text>
            </HStack>
          </Box>
        );
      })()}

      {component.component_type === 'sensor' && (
        <Box flex={1} display="flex" alignItems="center">
          <Text fontSize="xl" fontWeight="semibold">{state ?? '—'}</Text>
        </Box>
      )}
    </Box>
  );
}
