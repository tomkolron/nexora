'use client';
import React, { ReactNode, useState } from 'react';
import {
  Box,
  Divider,
  Heading,
  useColorModeValue,
  VStack,
  IconButton,
  Collapse,
} from '@chakra-ui/react';
import { ChevronDownIcon, ChevronUpIcon } from '@chakra-ui/icons';

interface SectionProps {
  label: string;
  children: ReactNode;
  defaultCollapsed?: boolean;
  collapsible?: boolean;
  /** Minimal chrome: heading + divider instead of heavy card header */
  plain?: boolean;
}

export default function Section({
  label,
  children,
  defaultCollapsed = false,
  collapsible = true,
  plain = false,
}: SectionProps) {
  const [open, setOpen] = useState(!defaultCollapsed);

  if (plain) {
    const borderColor = useColorModeValue('gray.200', 'gray.600');
    const headingColor = useColorModeValue('gray.800', 'gray.100');
    return (
      <Box w="100%" maxW="100%" borderWidth="1px" borderColor={borderColor} borderRadius="md" p={4}>
        <Box display="flex" alignItems="center" justifyContent="space-between" mb={open ? 3 : 0}>
          <Heading size="sm" color={headingColor} fontWeight="semibold">
            {label}
          </Heading>
          {collapsible && (
            <IconButton
              aria-label={open ? 'Collapse section' : 'Expand section'}
              icon={open ? <ChevronUpIcon /> : <ChevronDownIcon />}
              size="xs"
              variant="ghost"
              onClick={() => setOpen((v) => !v)}
            />
          )}
        </Box>
        <Collapse in={open} animateOpacity>
          {open && <Divider mb={3} />}
          <VStack spacing={3} align="stretch" w="100%">
            {children}
          </VStack>
        </Collapse>
      </Box>
    );
  }

  const bg = useColorModeValue('gray.50', 'gray.750');
  const contentBg = useColorModeValue('white', 'gray.800');
  const headerBg = useColorModeValue('gray.700', 'gray.700');
  const headerColor = useColorModeValue('white', 'white');
  const borderColor = useColorModeValue('gray.200', 'gray.600');

  return (
    <Box
      bg={bg}
      borderRadius="lg"
      boxShadow="sm"
      border="1px solid"
      borderColor={borderColor}
      overflow="hidden"
      w="100%"
      maxW="100%"
      display="flex"
      flexDirection="column"
      h={open ? '100%' : 'auto'}
    >
      <Box
        px={4}
        py={2.5}
        borderBottom={open ? '1px solid' : 'none'}
        borderColor={borderColor}
        bg={headerBg}
        display="flex"
        alignItems="center"
        justifyContent="space-between"
        cursor={collapsible ? 'pointer' : 'default'}
        onClick={() => collapsible && setOpen((v) => !v)}
        transition="background 0.15s ease"
        _hover={collapsible ? { bg: useColorModeValue('gray.600', 'gray.600') } : undefined}
        flexShrink={0}
      >
        <Heading size="sm" color={headerColor} fontFamily="heading" fontWeight="semibold" letterSpacing="-0.025em">
          {label}
        </Heading>
        {collapsible && (
          <IconButton
            aria-label={open ? 'Collapse section' : 'Expand section'}
            icon={open ? <ChevronUpIcon /> : <ChevronDownIcon />}
            size="xs"
            variant="ghost"
            color={headerColor}
            _hover={{ bg: 'whiteAlpha.200' }}
            _focus={{ boxShadow: 'none' }}
            onClick={(e) => {
              e.stopPropagation();
              setOpen((v) => !v);
            }}
          />
        )}
      </Box>
      {open && (
        <Box bg={contentBg} p={3} w="100%" overflow="hidden" flex={1} display="flex" flexDirection="column" minH={0}>
          <VStack spacing={3} align="stretch" w="100%" flex={1} minH={0}>
            {children}
          </VStack>
        </Box>
      )}
    </Box>
  );
}
