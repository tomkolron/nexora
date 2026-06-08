'use client';

import { useTransactions, useDeleteTransaction, useCategories, useBulkUpdateTransaction } from '@/lib/api';
import { TimePeriod, isValidTimePeriod } from '@/types';
import {
  Skeleton,
  Stack,
  Box,
  Text,
  Spinner,
  Center,
  VStack,
  Button,
  useToast,
  Modal,
  ModalOverlay,
  ModalContent,
  ModalHeader,
  ModalFooter,
  ModalBody,
  ModalCloseButton,
  useDisclosure,
  useColorModeValue,
  Menu,
  MenuButton,
  MenuList,
  MenuItem,
  Collapse,
  useBreakpointValue,
} from '@chakra-ui/react';
import { useState, useRef, useEffect } from 'react';
import Transaction from './Transaction';
import { Transaction as TransactionType } from '@/types';
import BulkToolbar from '../BulkToolbar';
import { ChevronDownIcon } from '@chakra-ui/icons';
import { useModal } from '@/contexts/ModalContext';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';

type TransactionListProps = {
  selectedPeriod: TimePeriod;
  selectedCategory: string;
  refreshAll: () => void;
  currency: string;
  transactions?: TransactionType[];
  categories?: { id: string; name: string }[];
  filteredTransactionIds?: string[] | null;
  searchTerm?: string;
}

export default function TransactionList({ selectedPeriod, selectedCategory, refreshAll, currency, transactions, categories: categoriesProp, filteredTransactionIds, searchTerm = "", accountsFilter }: TransactionListProps & { accountsFilter?: string[] }) {
  const period = isValidTimePeriod(selectedPeriod) ? selectedPeriod : 'all';
  const { data, isLoading, isError } = useTransactions(period, selectedCategory, searchTerm, accountsFilter);
  const { deleteTransaction } = useDeleteTransaction();
  const { categories: fetchedCategories } = useCategories();
  const { bulkUpdateTransaction } = useBulkUpdateTransaction();
  const toast = useToast();
  const { isOpen: isModalOpen, onOpen: onModalOpen, onClose: onModalClose } = useDisclosure();
  const [transactionToDelete, setTransactionToDelete] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const [selectedTransactions, setSelectedTransactions] = useState<Set<string>>(new Set());
  const [isBulkDeleteModalOpen, setIsBulkDeleteModalOpen] = useState(false);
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

  // Move hooks above early returns
  const borderColor = useColorModeValue('gray.300', 'gray.700');

  // Use provided transactions/categories if available, otherwise fallback to API
  let txs = transactions || data?.transactions || [];
  const cats = categoriesProp || fetchedCategories || [];
  const catsWithNone = [...cats, { id: ',', name: 'None', color: 'gray.300' }];

  // If filteredTransactionIds is set, filter the latest API data
  if (filteredTransactionIds && filteredTransactionIds.length > 0) {
    txs = (data?.transactions || []).filter((tx: TransactionType) => filteredTransactionIds.includes(tx.id));
  }

  const handleDeleteClick = (id: string) => {
    setTransactionToDelete(id);
    onModalOpen();
  };

  const handleDeleteConfirm = async () => {
    if (transactionToDelete === null) return;
    try {
      await deleteTransaction([transactionToDelete]);
      refreshAll();
      toast({
        title: "Transaction deleted",
        status: "success",
        duration: 3000,
        isClosable: true,
      });
      onModalClose();
    } catch {
      toast({
        title: "Error deleting transaction",
        status: "error",
        duration: 3000,
        isClosable: true,
      });
    }
  };

  const handleBulkDelete = async () => {
    setIsBulkDeleteModalOpen(true);
  };

  const confirmBulkDelete = async () => {
    try {
      await deleteTransaction(Array.from(selectedTransactions));
      setSelectedTransactions(new Set());
      refreshAll();
      toast({
        title: "Transactions deleted",
        status: "success",
        duration: 3000,
        isClosable: true,
      });
    } catch {
      toast({
        title: "Error deleting transactions",
        status: "error",
        duration: 3000,
        isClosable: true,
      });
    } finally {
      setIsBulkDeleteModalOpen(false);
    }
  };

  const handleBulkCategoryChange = async (categoryId: string) => {
    try {
      // Gather selected transactions and update their category
      const txsToUpdate = txs.filter((tx: TransactionType) => selectedTransactions.has(tx.id)).map((tx: TransactionType) => ({
        ...tx,
        category_id: categoryId,
      }));
      await bulkUpdateTransaction(txsToUpdate);
      setSelectedTransactions(new Set());
      refreshAll();
      toast({
        title: "Category updated for selected transactions",
        status: "success",
        duration: 3000,
        isClosable: true,
      });
    } catch {
      toast({
        title: "Error updating transactions",
        status: "error",
        duration: 3000,
        isClosable: true,
      });
    }
  };

  const toggleTransactionSelection = (id: string) => {
    setSelectedTransactions(prev => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  };

  if (!transactions && isLoading) {
    return (
      <Stack spacing={4} p={4}>
        <Skeleton height="60px" borderRadius="md" />
        <Skeleton height="60px" borderRadius="md" />
        <Skeleton height="60px" borderRadius="md" />
        <Skeleton height="60px" borderRadius="md" />
        <Skeleton height="60px" borderRadius="md" />
      </Stack>
    );
  }

  if (!transactions && isError) {
    return (
      <Center p={4} color="red.500">
        <Text>Error loading transactions</Text>
      </Center>
    );
  }

  if (!txs || txs.length === 0) {
    return (
      <VStack spacing={3} py={8} px={4}>
        <Text fontSize="sm" color={useColorModeValue('gray.500', 'gray.400')} textAlign="center">
          {accountsFilter && accountsFilter.length > 0 ? 'No transactions found' : 'No transactions yet'}
        </Text>
        <Text fontSize="xs" color={useColorModeValue('gray.500', 'gray.400')} textAlign="center">
          {accountsFilter && accountsFilter.length > 0
            ? 'Try adjusting your filters'
            : 'Upload a bank statement to get started'
          }
        </Text>
      </VStack>
    );
  }

  const allSelected = selectedTransactions.size === txs.length && txs.length > 0;
  const someSelected = selectedTransactions.size > 0 && selectedTransactions.size < txs.length;

  return (
    <>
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
        flex={1}
        minH={0}
      >
        {/* Transaction Count Header */}
        <Box 
          px={4} 
          py={2} 
          bg={useColorModeValue('gray.50', 'gray.700')}
          borderBottomWidth="1px"
          borderColor={borderColor}
        >
          <Text 
            fontSize="sm" 
            color={useColorModeValue('gray.600', 'gray.300')}
            fontFamily="body"
            fontWeight="medium"
          >
            {txs.length} transaction{txs.length !== 1 ? 's' : ''}
          </Text>
        </Box>
        
        <Collapse in={selectedTransactions.size > 0} animateOpacity style={{ width: '100%' }}>
          <BulkToolbar
            allSelected={allSelected}
            someSelected={someSelected}
            selectedCount={selectedTransactions.size}
            onToggleAll={() => {
              if (allSelected) setSelectedTransactions(new Set());
              else setSelectedTransactions(new Set(txs.map((tx: TransactionType) => tx.id)));
            }}
            onDelete={handleBulkDelete}
            label="Select All"
          >
            <Menu>
              <MenuButton as={Button} rightIcon={<ChevronDownIcon />} size="sm">
                Set Category
              </MenuButton>
              <MenuList>
                {catsWithNone.map(category => (
                  <MenuItem
                    key={category.id}
                    onClick={() => handleBulkCategoryChange(category.id)}
                  >
                    {category.name}
                  </MenuItem>
                ))}
              </MenuList>
            </Menu>
          </BulkToolbar>
        </Collapse>
        <Box 
          flex="1" 
          overflowY="auto" 
          overflowX="hidden" 
          position="relative" 
          ref={scrollRef} 
          w="100%"
          minH={0}
        >
          {txs.map((transaction: TransactionType, index: number) => (
            <Box 
              key={transaction.id}
              borderBottomWidth={index < txs.length - 1 ? '1px' : 0}
              borderBottomColor={borderColor}
            >
              <Transaction 
                transaction={transaction}
                onDelete={handleDeleteClick}
                currency={currency}
                categories={cats}
                isSelected={selectedTransactions.has(transaction.id)}
                onSelectToggle={() => toggleTransactionSelection(transaction.id)}
              />
            </Box>
          ))}
        </Box>
      </Box>
      {/* Delete Confirmation Modal */}
      <Modal isOpen={isModalOpen} onClose={onModalClose} isCentered size={{ base: "xs", md: "md" }}>
        <ModalOverlay />
        <ModalContent>
          <ModalHeader>Delete Transaction</ModalHeader>
          <ModalCloseButton />
          <ModalBody>
            Are you sure you want to delete this transaction? This action cannot be undone.
          </ModalBody>
          <ModalFooter>
            <Button variant="ghost" mr={3} onClick={onModalClose}>
              Cancel
            </Button>
            <Button colorScheme="red" onClick={handleDeleteConfirm}>
              Delete
            </Button>
          </ModalFooter>
        </ModalContent>
      </Modal>
      {/* Bulk Delete Confirmation Modal */}
      <Modal isOpen={isBulkDeleteModalOpen} onClose={() => setIsBulkDeleteModalOpen(false)} isCentered size={{ base: "xs", md: "md" }}>
        <ModalOverlay />
        <ModalContent>
          <ModalHeader>Delete Selected Transactions</ModalHeader>
          <ModalCloseButton />
          <ModalBody>
            Are you sure you want to delete the selected transactions? This action cannot be undone.
          </ModalBody>
          <ModalFooter>
            <Button variant="ghost" mr={3} onClick={() => setIsBulkDeleteModalOpen(false)}>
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