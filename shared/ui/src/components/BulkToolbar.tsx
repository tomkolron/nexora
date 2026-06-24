'use client';
import { HStack, Text, Button, Box, Checkbox, Flex, useBreakpointValue } from '@chakra-ui/react';
import React, { useRef, useEffect } from 'react';

interface BulkToolbarProps {
  allSelected: boolean;
  someSelected: boolean;
  selectedCount: number;
  onToggleAll: () => void;
  onDelete: () => void;
  label?: string;
  children?: React.ReactNode; // For additional actions (e.g. dropdown)
}

const BulkToolbar: React.FC<BulkToolbarProps> = ({
  allSelected,
  someSelected,
  selectedCount,
  onToggleAll,
  onDelete,
  label = 'Select All',
  children,
}) => {
  const checkboxRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (checkboxRef.current) {
      checkboxRef.current.indeterminate = someSelected;
    }
  }, [someSelected]);

  const deleteLabel = useBreakpointValue({ base: 'Delete', md: 'Delete Selected' });

  return (
    <Flex w="100%" px={{ base: 2, md: 4 }} py={2} borderBottomWidth="1px" borderColor="gray.600" alignItems="center" justifyContent="space-between" flexWrap="wrap" gap={2}>
      <HStack minW={0} flexShrink={1}>
        <Checkbox isChecked={allSelected} ref={checkboxRef as any} onChange={onToggleAll} mr={2} />
        <Text 
          fontWeight="medium" 
          isTruncated
          fontFamily="body"
        >
          {label}
        </Text>
        <Text 
          color="gray.500" 
          ml={2} 
          whiteSpace="nowrap"
          fontFamily="body"
          fontSize="sm"
        >
          {selectedCount} selected
        </Text>
      </HStack>
      <Flex gap={2} minW={0} flexShrink={1} flexGrow={1} justifyContent={{ base: 'flex-start', md: 'flex-end' }} flexWrap="wrap">
        <Box overflow="hidden" whiteSpace="nowrap" textOverflow="ellipsis">{children}</Box>
        <Button colorScheme="red" size="sm" onClick={onDelete} flexShrink={0}>
          {deleteLabel}
        </Button>
      </Flex>
    </Flex>
  );
};

export default BulkToolbar; 