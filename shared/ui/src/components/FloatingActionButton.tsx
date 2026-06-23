'use client';

import { IconButton, Tooltip, Box } from '@chakra-ui/react';
import { AddIcon } from '@chakra-ui/icons';
import { useColorModeValue } from '@chakra-ui/react';

type FloatingActionButtonProps = {
  onAddCategory: () => void;
};

export default function FloatingActionButton({ onAddCategory }: FloatingActionButtonProps) {
  const bgColor = useColorModeValue('purple.500', 'purple.400');
  const hoverBgColor = useColorModeValue('purple.600', 'purple.500');

  return (
    <Box
      position="fixed"
      bottom={{ base: '80px', md: '24px' }}
      right={{ base: '16px', md: '24px' }}
      zIndex={100}
    >
      <Tooltip label="Add category (C)" placement="left" hasArrow>
        <IconButton
          aria-label="Add category"
          icon={<AddIcon />}
          size="lg"
          bg={bgColor}
          color="white"
          borderRadius="full"
          boxShadow="lg"
          w="56px"
          h="56px"
          _hover={{ bg: hoverBgColor, transform: 'scale(1.05)' }}
          _active={{ bg: hoverBgColor, transform: 'scale(0.95)' }}
          onClick={onAddCategory}
          transition="all 0.2s ease"
        />
      </Tooltip>
    </Box>
  );
}
