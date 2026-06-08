'use client';

import { useCategories, useDeleteCategories } from '@/lib/api';
import {
  Skeleton,
  Stack,
  Box,
  Text,
  Spinner,
  Center,
  VStack,
  useToast,
  Modal,
  ModalOverlay,
  ModalContent,
  ModalHeader,
  ModalFooter,
  ModalBody,
  ModalCloseButton,
  useDisclosure,
  Button,
  useColorModeValue,
  Collapse,
  useBreakpointValue,
} from '@chakra-ui/react';
import { useState, useRef, useEffect } from 'react';
import Category from './Category';
import BulkToolbar from '../BulkToolbar';
import { Category as CategoryType } from '@/types';
import SearchBar from '../SearchBar';
import { useModal } from '@/contexts/ModalContext';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faTag } from '@fortawesome/free-solid-svg-icons';

interface CategoryListProps {
  refreshAll: () => void;
  currency: string;
  categories?: CategoryType[];
}

export default function CategoryList({refreshAll, currency, categories: categoriesProp}: CategoryListProps) {
  const [searchTerm, setSearchTerm] = useState('');
  const { categories: fetchedCategories, isLoading, isError } = useCategories(searchTerm);
  const { deleteCategories } = useDeleteCategories();
  const toast = useToast();
  const { isOpen: isModalOpen, onOpen: onModalOpen, onClose: onModalClose } = useDisclosure();
  const [categoryToDelete, setCategoryToDelete] = useState<string | null>(null);
  const [selectedCategories, setSelectedCategories] = useState<Set<string>>(new Set());
  const [isBulkDeleteModalOpen, setIsBulkDeleteModalOpen] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const isMobile = useBreakpointValue({ base: true, md: false });
  const { openModal, closeModal } = useModal();

  // Track modal state for bottom bar hiding
  useEffect(() => {
    if (openModal && closeModal && isMobile) {
      if (isModalOpen || isBulkDeleteModalOpen) {
        openModal();
      } else {
        closeModal();
      }
    }
  }, [isModalOpen, isBulkDeleteModalOpen, isMobile, openModal, closeModal]);

  const borderColor = useColorModeValue('gray.300', 'gray.700');
  const dividerColor = useColorModeValue('gray.200', 'gray.200');

  const cats = categoriesProp || fetchedCategories || [];

  const allSelected = selectedCategories.size === cats.length && cats.length > 0;
  const someSelected = selectedCategories.size > 0 && selectedCategories.size < cats.length;

  const handleDeleteClick = (e: React.MouseEvent | null, id: string) => {
    e?.stopPropagation();
    setCategoryToDelete(id);
    onModalOpen();
  };

  const handleDeleteConfirm = async () => {
    if (categoryToDelete === null) return;
    try {
      await deleteCategories([categoryToDelete]);
      refreshAll();
      toast({
        title: "Category deleted",
        status: "success",
        duration: 3000,
        isClosable: true,
      });
      onModalClose();
    } catch (error) {
      console.error('Error deleting category:', error);
      toast({
        title: "Error deleting category",
        description: error instanceof Error ? error.message : 'An error occurred',
        status: "error",
        duration: 3000,
        isClosable: true,
      });
    }
  };

  const handleBulkDelete = () => {
    setIsBulkDeleteModalOpen(true);
  };

  const confirmBulkDelete = async () => {
    try {
      await deleteCategories(Array.from(selectedCategories));
      setSelectedCategories(new Set());
      refreshAll();
      toast({
        title: "Categories deleted",
        status: "success",
        duration: 3000,
        isClosable: true,
      });
    } catch (error) {
      console.error('Error deleting categories:', error);
      toast({
        title: "Error deleting categories",
        description: error instanceof Error ? error.message : 'An error occurred',
        status: "error",
        duration: 3000,
        isClosable: true,
      });
    } finally {
      setIsBulkDeleteModalOpen(false);
    }
  };

  const toggleCategorySelection = (id: string) => {
    setSelectedCategories(prev => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  };

  if (isError) {
    return (
      <Center p={4}>
        <Text color="red.500">Failed to load categories. Please try again.</Text>
      </Center>
    );
  }

  return (
    <>
      <Box>
        <SearchBar
          value={searchTerm}
          onChange={setSearchTerm}
          placeholder="Search categories..."
        />
      </Box>
      <Box 
        w="100%"
        borderRadius="lg" 
        boxShadow="sm" 
        overflow="hidden"
        borderWidth="2px"
        borderColor={borderColor}
        position="relative"
        display="flex"
        flexDirection="column"
      >
        <Collapse in={selectedCategories.size > 0} animateOpacity>
          <BulkToolbar
            allSelected={allSelected}
            someSelected={someSelected}
            selectedCount={selectedCategories.size}
            onToggleAll={() => {
              if (allSelected) setSelectedCategories(new Set());
              else setSelectedCategories(new Set(cats.map((cat: CategoryType) => cat.id)));
            }}
            onDelete={handleBulkDelete}
            label="Select All"
          />
        </Collapse>
        <Box flex="1" overflowY="auto" overflowX="hidden" position="relative" id="category-scrollable-list" ref={scrollRef} maxH="300px" w="100%">
          <VStack spacing={0} divider={<Box borderBottomWidth="1px" borderColor={dividerColor} />} w="100%"> 
            {cats.map((category: CategoryType) => (
              <Box key={category.id} w="100%" minW="0" display="flex" alignItems="center" overflow="hidden">
                <Category
                  category={category}
                  onDelete={handleDeleteClick}
                  currency={currency}
                  isSelected={selectedCategories.has(category.id)}
                  onSelectToggle={() => toggleCategorySelection(category.id)}
                />
              </Box>
            ))}
          </VStack>
          {cats.length === 0 && !isLoading && (
            <Center p={8}>
              <VStack spacing={4} textAlign="center" maxW="400px">
                {/* Icon */}
                <Box
                  p={3}
                  borderRadius="full"
                  bg={useColorModeValue('purple.50', 'purple.900')}
                  color={useColorModeValue('purple.500', 'purple.300')}
                >
                  <FontAwesomeIcon icon={faTag} size="lg" />
                </Box>
                
                {/* Message */}
                <VStack spacing={2}>
                  <Text fontSize="lg" fontWeight="semibold" color={useColorModeValue('gray.600', 'gray.300')}>
                    {searchTerm ? 'No categories found' : 'No categories yet'}
                  </Text>
                  <Text fontSize="sm" color={useColorModeValue('gray.500', 'gray.400')} lineHeight="1.5">
                    {searchTerm 
                      ? `No categories match "${searchTerm}". Try a different search term.`
                      : "Categories help organize your transactions. Create your first category to get started."
                    }
                  </Text>
                </VStack>

              </VStack>
            </Center>
          )}
          {isLoading && (
            <Stack spacing={2} p={4}>
               <Skeleton height="50px" borderRadius="md" />
               <Skeleton height="50px" borderRadius="md" />
               <Skeleton height="50px" borderRadius="md" />
            </Stack>
          )}
        </Box>
      </Box>
      {/* Delete Confirmation Modal */}
      <Modal isOpen={isModalOpen} onClose={onModalClose}>
        <ModalOverlay />
        <ModalContent>
          <ModalHeader>Delete Category</ModalHeader>
          <ModalCloseButton />
          <ModalBody>
            Are you sure you want to delete this category?
          </ModalBody>
          <ModalFooter>
            <Button colorScheme="blue" mr={3} onClick={onModalClose}>
              Cancel
            </Button>
            <Button colorScheme="red" onClick={handleDeleteConfirm}>
              Delete
            </Button>
          </ModalFooter>
        </ModalContent>
      </Modal>
      {/* Bulk Delete Confirmation Modal */}
      <Modal isOpen={isBulkDeleteModalOpen} onClose={() => setIsBulkDeleteModalOpen(false)}>
        <ModalOverlay />
        <ModalContent>
          <ModalHeader>Delete Categories</ModalHeader>
          <ModalCloseButton />
          <ModalBody>
            Are you sure you want to delete {selectedCategories.size} categories?
          </ModalBody>
          <ModalFooter>
            <Button colorScheme="blue" mr={3} onClick={() => setIsBulkDeleteModalOpen(false)}>
              Cancel
            </Button>
            <Button colorScheme="red" onClick={confirmBulkDelete}>
              Delete
            </Button>
          </ModalFooter>
        </ModalContent>
      </Modal>
    </>
  );
} 