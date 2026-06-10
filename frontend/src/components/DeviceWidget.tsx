'use client';
import { Box, HStack, Text } from '@chakra-ui/react';
import { TemplateComponent } from '@/lib/api';

export function parseComponentColor(config: string): string {
  try { return JSON.parse(config)?.color || '#63B3ED'; } catch { return '#63B3ED'; }
}

function parseConfig(raw: string): Record<string, unknown> {
  try { return JSON.parse(raw) ?? {}; } catch { return {}; }
}

function polarToCartesian(cx: number, cy: number, r: number, deg: number) {
  const rad = ((deg - 90) * Math.PI) / 180;
  return { x: cx + r * Math.cos(rad), y: cy + r * Math.sin(rad) };
}

function arcPath(cx: number, cy: number, r: number, startDeg: number, endDeg: number) {
  const s = polarToCartesian(cx, cy, r, startDeg);
  const e = polarToCartesian(cx, cy, r, endDeg);
  const large = (endDeg - startDeg) > 180 ? 1 : 0;
  return `M ${s.x.toFixed(2)} ${s.y.toFixed(2)} A ${r} ${r} 0 ${large} 1 ${e.x.toFixed(2)} ${e.y.toFixed(2)}`;
}

type Props = {
  component: TemplateComponent;
  state: string | undefined;
  connected: boolean;
  onCommand: (cmdSuffix: string, value: string) => void;
};

export default function DeviceWidget({ component, state, connected, onCommand }: Props) {
  const cfg = parseConfig(component.config);
  const color = (cfg.color as string) || '#63B3ED';

  if (component.component_type === 'toggle') {
    const isOn = state === 'ON';
    return (
      <Box h="full" px={3} pt={2} pb={3} display="flex" flexDirection="column">
        <Text fontSize="xs" color="gray.400" fontWeight="medium" noOfLines={1} mb={1}>
          {component.label}
        </Text>
        <Box flex={1} display="flex" flexDirection="column" justifyContent="center" alignItems="center" gap={3}>
          <Text fontSize="sm" fontWeight="semibold" color={isOn ? color : 'gray.500'}>
            {state ?? '—'}
          </Text>
          <Box
            as="button"
            onClick={() => connected && onCommand(component.cmd_suffix ?? 'cmd', isOn ? 'OFF' : 'ON')}
            w="90px" h="46px"
            borderRadius="full"
            bg={isOn ? color : 'gray.600'}
            position="relative"
            transition="background 0.2s"
            opacity={connected ? 1 : 0.45}
            cursor={connected ? 'pointer' : 'not-allowed'}
            border="none"
            p={0}
            flexShrink={0}
          >
            <Box
              position="absolute"
              top="5px"
              left={isOn ? '49px' : '5px'}
              w="36px" h="36px"
              borderRadius="full"
              bg="white"
              transition="left 0.2s"
              boxShadow="0 2px 4px rgba(0,0,0,0.4)"
            />
          </Box>
        </Box>
      </Box>
    );
  }

  if (component.component_type === 'gauge') {
    const preset = (cfg.preset as string) ?? 'percentage';
    const num = state !== undefined ? parseFloat(state) : NaN;
    let label = '—', pct: number | null = null, lo = '0', hi = '100';

    if (preset === 'temperature') {
      const scale = (cfg.scale as string) === 'F' ? 'F' : 'C';
      const unit = scale === 'F' ? '°F' : '°C';
      const [tlo, thi] = scale === 'F' ? [32, 212] : [-40, 100];
      label = state !== undefined ? `${state}${unit}` : '—';
      pct = isNaN(num) ? null : Math.min(100, Math.max(0, ((num - tlo) / (thi - tlo)) * 100));
      lo = `${tlo}${unit}`; hi = `${thi}${unit}`;
    } else if (preset === 'range') {
      const min = (cfg.min as number) ?? 0;
      const max = (cfg.max as number) ?? 100;
      const unit = (cfg.unit as string) ?? '';
      label = state !== undefined ? `${state}${unit ? ` ${unit}` : ''}` : '—';
      pct = isNaN(num) ? null : Math.min(100, Math.max(0, ((num - min) / (max - min)) * 100));
      lo = `${min}`; hi = `${max}`;
    } else {
      label = state !== undefined ? `${state}%` : '—';
      pct = isNaN(num) ? null : Math.min(100, Math.max(0, num));
    }

    const CX = 70, CY = 65, R = 50, SW = 8;
    const START = 225, SWEEP = 270;
    const fillEnd = pct !== null ? START + SWEEP * (pct / 100) : START;

    return (
      <Box h="full" px={3} pt={2} pb={2} display="flex" flexDirection="column">
        <Text fontSize="xs" color="gray.400" fontWeight="medium" noOfLines={1} mb={0}>
          {component.label}
        </Text>
        <Box flex={1} display="flex" flexDirection="column" alignItems="center" justifyContent="center">
          <svg viewBox="0 0 140 115" width="100%" style={{ maxWidth: 160 }}>
            <path
              d={arcPath(CX, CY, R, START, START + SWEEP)}
              fill="none" stroke="#4A5568" strokeWidth={SW} strokeLinecap="round"
            />
            {pct !== null && pct > 0 && (
              <path
                d={arcPath(CX, CY, R, START, fillEnd)}
                fill="none" stroke={color} strokeWidth={SW} strokeLinecap="round"
              />
            )}
            <text x={CX} y={CY + 7} textAnchor="middle" fill="white" fontSize="15" fontWeight="bold">
              {label}
            </text>
          </svg>
          <HStack justify="space-between" w="100%" maxW="160px" mt={-2} px={3}>
            <Text fontSize="xs" color="gray.500">{lo}</Text>
            <Text fontSize="xs" color="gray.500">{hi}</Text>
          </HStack>
        </Box>
      </Box>
    );
  }

  return (
    <Box h="full" px={3} pt={2} pb={3} display="flex" flexDirection="column">
      <Text fontSize="xs" color="gray.400" fontWeight="medium" noOfLines={1} mb={1}>
        {component.label}
      </Text>
      <Box flex={1} display="flex" alignItems="center">
        <Text fontSize="xl" fontWeight="semibold" color={color}>{state ?? '—'}</Text>
      </Box>
    </Box>
  );
}
