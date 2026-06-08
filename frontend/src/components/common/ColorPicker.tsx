import { Box, SimpleGrid, useColorModeValue } from '@chakra-ui/react';
import { useState } from 'react';
import { Modal, ModalOverlay, ModalContent, ModalHeader, ModalBody, ModalFooter, Button, Input, useDisclosure, Text } from '@chakra-ui/react';

const COLORS = [
  '#E74C3C', // Red
  '#FF6B6B', // Coral
  '#E67E22', // Orange
  '#F1C40F', // Yellow
  '#FFEEAD', // Cream
  '#2ECC71', // Green
  '#96CEB4', // Sage
  '#4ECDC4', // Turquoise
  '#45B7D1', // Sky Blue
  '#3498DB', // Blue
  '#9B59B6', // Purple
  '#D4A5A5', // Dusty Rose
  '#C0392B', // Magenta (new, for better alignment and spectrum)
];

type ColorPickerProps = {
  selectedColor: string;
  onChange: (color: string) => void;
};

export default function ColorPicker({ selectedColor, onChange }: ColorPickerProps) {
  const borderColor = useColorModeValue('gray.200', 'gray.600');
  const { isOpen, onOpen, onClose } = useDisclosure();
  const [customColor, setCustomColor] = useState(selectedColor.startsWith('#') ? selectedColor : '#000000');
  const [customColors, setCustomColors] = useState<string[]>(() => selectedColor && !COLORS.includes(selectedColor) ? [selectedColor] : []);

  const handleCustomColorPick = () => {
    if (!customColors.includes(customColor)) {
      setCustomColors([...customColors, customColor]);
    }
    onChange(customColor);
    onClose();
  };

  return (
    <>
      <SimpleGrid columns={7} spacing={2} maxWidth="220px" alignSelf="flex-start">
        {/* Default palette */}
        {COLORS.map((color) => (
          <Box
            key={color}
            w="24px"
            h="24px"
            borderRadius="full"
            bg={color}
            cursor="pointer"
            border="2px solid"
            borderColor={selectedColor === color ? color : borderColor}
            onClick={() => onChange(color)}
          />
        ))}
        {/* Custom color swatches */}
        {customColors.map((color) => (
          <Box
            key={color}
            w="24px"
            h="24px"
            borderRadius="full"
            bg={color}
            cursor="pointer"
            border="2px solid"
            borderColor={selectedColor === color ? color : borderColor}
            onClick={() => onChange(color)}
          />
        ))}
        {/* Custom color add (+) swatch */}
        <Box
          w="24px"
          h="24px"
          borderRadius="full"
          bg={'gray.300'}
          cursor="pointer"
          border="2px solid"
          borderColor={borderColor}
          display="flex"
          alignItems="center"
          justifyContent="center"
          onClick={onOpen}
        >
          <Text fontSize="xs" color="gray.700">+</Text>
        </Box>
      </SimpleGrid>
      <Modal isOpen={isOpen} onClose={onClose} isCentered>
        <ModalOverlay />
        <ModalContent>
          <ModalHeader>Pick a Custom Color</ModalHeader>
          <ModalBody>
            <Input
              type="color"
              value={customColor}
              onChange={e => setCustomColor(e.target.value)}
              width="100%"
              height="48px"
              p={0}
              border="none"
              bg="none"
              style={{ cursor: 'pointer' }}
            />
          </ModalBody>
          <ModalFooter>
            <Button colorScheme="blue" mr={3} onClick={handleCustomColorPick}>
              Select
            </Button>
            <Button variant="ghost" onClick={onClose}>Cancel</Button>
          </ModalFooter>
        </ModalContent>
      </Modal>
    </>
  );
} 