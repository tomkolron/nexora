'use client';

import { 
  Box, 
  HStack, 
  VStack, 
  Text, 
  useColorModeValue, 
  Badge, 
  Skeleton, 
  IconButton,
  Menu,
  MenuButton,
  MenuList,
  MenuItem,
  Checkbox,
  Collapse,
  useToast,
  Modal,
  ModalOverlay,
  ModalContent,
  ModalHeader,
  ModalFooter,
  ModalBody,
  ModalCloseButton,
  Button,
  useDisclosure,
} from '@chakra-ui/react';
import { useCategories, useTransactions, useDeleteCategories, useUpdateCategory } from '@/lib/api';
import { useMemo, useState, useCallback } from 'react';
import { TimePeriod, isValidTimePeriod, Transaction, Category, CategoryData, TransactionData } from '@/types';
import MoneyText from '../MoneyText';
import Section from '../Section';
import EntityForm from '../common/EntityForm';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faEllipsisV, faTrash, faPen } from '@fortawesome/free-solid-svg-icons';
import BulkToolbar from '../BulkToolbar';
import AddCategory from './AddCategory';
import { mutate } from 'swr';
import { normalizeBudget, timePeriodToBudgetPeriod } from '@/utils/budget';

type TopCategoriesProps = {
  selectedPeriod: TimePeriod;
  currency: string;
  accountsFilter?: string[];
  selectedCategory?: string;
  onCategoryClick?: (categoryId: string) => void;
  refreshAll?: () => void;
};

export default function TopCategories({ 
  selectedPeriod, 
  currency, 
  accountsFilter,
  selectedCategory,
  onCategoryClick,
  refreshAll,
}: TopCategoriesProps) {
  const period = isValidTimePeriod(selectedPeriod) ? selectedPeriod : 'month';
  const { data: transactionsData, isLoading: txLoading } = useTransactions(period, undefined, undefined, accountsFilter);
  const { data: yearData } = useTransactions('year', undefined, undefined, accountsFilter, {
    revalidateOnFocus: false,
    dedupingInterval: 5 * 60 * 1000,
  });
  const { categories, isLoading: catLoading } = useCategories();
  const { deleteCategories } = useDeleteCategories();
  const toast = useToast();

  const { updateCategory } = useUpdateCategory();

  const [selectedCategories, setSelectedCategories] = useState<Set<string>>(new Set());
  const [categoryToDelete, setCategoryToDelete] = useState<string | null>(null);
  const [categoryToEdit, setCategoryToEdit] = useState<Category | null>(null);
  const { isOpen: isDeleteModalOpen, onOpen: onDeleteModalOpen, onClose: onDeleteModalClose } = useDisclosure();
  const { isOpen: isBulkDeleteModalOpen, onOpen: onBulkDeleteModalOpen, onClose: onBulkDeleteModalClose } = useDisclosure();
  const { isOpen: isAddCategoryOpen, onOpen: onAddCategoryOpen, onClose: onAddCategoryClose } = useDisclosure();
  const { isOpen: isEditOpen, onOpen: onEditOpen, onClose: onEditClose } = useDisclosure();

  const isLoading = txLoading || catLoading;

  const targetPeriod = timePeriodToBudgetPeriod(selectedPeriod);

  // Year-based income/spending classification — avoids misclassifying income categories
  // (e.g. Salary) as spending in short-period views where they have no current transactions.
  const categoryIsIncome = useMemo(() => {
    const txs = (yearData?.transactions ?? []) as Transaction[];
    const catInc = new Map<string, number>();
    const catSp = new Map<string, number>();
    txs.forEach(tx => {
      const cid = tx.category_id;
      if (!cid) return;
      if (tx.amount > 0) catInc.set(cid, (catInc.get(cid) || 0) + tx.amount);
      else catSp.set(cid, (catSp.get(cid) || 0) + Math.abs(tx.amount));
    });
    const result = new Map<string, boolean>();
    catInc.forEach((inc, id) => result.set(id, inc > (catSp.get(id) || 0)));
    catSp.forEach((_, id) => { if (!result.has(id)) result.set(id, false); });
    return result;
  }, [yearData]);

  const categoryStats = useMemo(() => {
    if (!transactionsData?.transactions || !categories) {
      return [];
    }

    const transactions = transactionsData.transactions as Transaction[];
    const categoryMap = new Map<string, { 
      id: string;
      name: string; 
      spending: number;
      income: number;
      color?: string;
      budget?: number;
      count: number;
    }>();

    categories.forEach((cat: Category) => {
      const rawBudget = cat.budget_amount ?? cat.monthly_budget;
      const fromPeriod = cat.budget_period ?? 'month';
      const budget = rawBudget
        ? Math.abs(normalizeBudget(rawBudget, fromPeriod, targetPeriod))
        : undefined;

      categoryMap.set(cat.id, {
        id: cat.id,
        name: cat.name,
        spending: 0,
        income: 0,
        color: cat.color,
        budget,
        count: 0,
      });
    });

    const nameIndex = new Map<string, (typeof categoryMap extends Map<string, infer V> ? V : never)>();
    Array.from(categoryMap.values()).forEach(entry => {
      nameIndex.set(entry.name.trim().toLowerCase(), entry);
    });

    transactions.forEach(tx => {
      const entry = (tx.category_id && categoryMap.get(tx.category_id))
        || (tx.category && nameIndex.get(tx.category.trim().toLowerCase()))
        || undefined;
      if (entry) {
        entry.count += 1;
        if (tx.amount < 0) {
          entry.spending += Math.abs(tx.amount);
        } else {
          entry.income += tx.amount;
        }
      }
    });

    return Array.from(categoryMap.values())
      .sort((a, b) => (b.spending + b.income) - (a.spending + a.income));
  }, [transactionsData, categories, targetPeriod]);

  const bg = useColorModeValue('white', 'gray.800');
  const borderColor = useColorModeValue('gray.200', 'gray.700');
  const mutedColor = useColorModeValue('gray.500', 'gray.400');
  const hoverBg = useColorModeValue('gray.50', 'gray.750');
  const textColor = useColorModeValue('gray.700', 'gray.200');
  const selectedBg = useColorModeValue('purple.50', 'purple.900');
  const selectedBorder = useColorModeValue('purple.400', 'purple.500');
  const progressBg = useColorModeValue('gray.100', 'gray.700');
  const setBudgetColor = useColorModeValue('purple.500', 'purple.300');
  const nudgeBg = useColorModeValue('purple.50', 'purple.900');
  const nudgeBorder = useColorModeValue('purple.200', 'purple.700');

  const activeCategories = categoryStats.filter(c => c.spending > 0 || c.income > 0);
  // Categories with no transactions AND no budget are purely inactive — hide them by default.
  const inactiveCategories = categoryStats.filter(c => c.count === 0 && !c.budget);
  const visibleCategories = categoryStats.filter(c => c.count > 0 || c.budget);
  const [showInactive, setShowInactive] = useState(false);
  const toggleInactive = useCallback(() => setShowInactive(v => !v), []);

  const withoutBudget = activeCategories.filter(c => !c.budget);
  const showBudgetNudge = activeCategories.length > 0 && withoutBudget.length > activeCategories.length / 2;
  const firstNoBudgetId = withoutBudget[0]?.id;

  const defaultColors = ['#805AD5', '#3182CE', '#38A169', '#DD6B20', '#E53E3E', '#D53F8C'];

  const getColor = (index: number, customColor?: string) => {
    if (customColor) return customColor;
    return defaultColors[index % defaultColors.length];
  };

  const handleCategoryClick = (categoryId: string) => {
    if (selectedCategory === categoryId) {
      // Clicking the same category again unfilters
      onCategoryClick?.('');
    } else {
      onCategoryClick?.(categoryId);
    }
  };

  const handleEditClick = (categoryId: string, e: React.MouseEvent) => {
    e.stopPropagation();
    const cat = categories?.find((c: Category) => c.id === categoryId);
    if (cat) {
      setCategoryToEdit(cat);
      onEditOpen();
    }
  };

  const handleEditSubmit = async (data: CategoryData | TransactionData) => {
    if (!categoryToEdit) return;
    await updateCategory(categoryToEdit.id, data as CategoryData);
    mutate((key) => typeof key === 'string' && key.startsWith('/categories'));
    refreshAll?.();
  };

  const handleDeleteClick = (categoryId: string, e: React.MouseEvent) => {
    e.stopPropagation();
    setCategoryToDelete(categoryId);
    onDeleteModalOpen();
  };

  const handleDeleteConfirm = async () => {
    if (!categoryToDelete) return;
    try {
      await deleteCategories([categoryToDelete]);
      mutate((key) => typeof key === 'string' && key.startsWith('/categories'));
      refreshAll?.();
      toast({
        title: "Category deleted",
        status: "success",
        duration: 3000,
        isClosable: true,
      });
    } catch (error) {
      toast({
        title: "Error deleting category",
        description: error instanceof Error ? error.message : 'An error occurred',
        status: "error",
        duration: 3000,
        isClosable: true,
      });
    } finally {
      onDeleteModalClose();
      setCategoryToDelete(null);
    }
  };

  const handleBulkDeleteConfirm = async () => {
    try {
      await deleteCategories(Array.from(selectedCategories));
      setSelectedCategories(new Set());
      mutate((key) => typeof key === 'string' && key.startsWith('/categories'));
      refreshAll?.();
      toast({
        title: "Categories deleted",
        status: "success",
        duration: 3000,
        isClosable: true,
      });
    } catch (error) {
      toast({
        title: "Error deleting categories",
        description: error instanceof Error ? error.message : 'An error occurred',
        status: "error",
        duration: 3000,
        isClosable: true,
      });
    } finally {
      onBulkDeleteModalClose();
    }
  };

  const toggleCategorySelection = (categoryId: string, e: React.MouseEvent) => {
    e.stopPropagation();
    setSelectedCategories(prev => {
      const next = new Set(prev);
      if (next.has(categoryId)) {
        next.delete(categoryId);
      } else {
        next.add(categoryId);
      }
      return next;
    });
  };

  const allSelected = selectedCategories.size === categoryStats.length && categoryStats.length > 0;
  const someSelected = selectedCategories.size > 0 && selectedCategories.size < categoryStats.length;

  const handleRefresh = () => {
    mutate((key) => typeof key === 'string' && key.startsWith('/categories'));
    refreshAll?.();
  };

  if (isLoading) {
    return (
      <Section label="Categories">
        <Box bg={bg} p={4} borderRadius="lg" borderWidth="1px" borderColor={borderColor}>
          <VStack spacing={3} align="stretch">
            {[1, 2, 3, 4].map(i => (
              <Skeleton key={i} height="40px" borderRadius="md" />
            ))}
          </VStack>
        </Box>
      </Section>
    );
  }

  return (
    <Section label="Categories">
      <Box 
        bg={bg} 
        borderRadius="lg" 
        borderWidth="1px" 
        borderColor={borderColor}
        overflow="hidden"
        flex={1}
        display="flex"
        flexDirection="column"
        minH={0}
      >
        {/* Bulk Actions Toolbar */}
        <Collapse in={selectedCategories.size > 0} animateOpacity>
          <BulkToolbar
            allSelected={allSelected}
            someSelected={someSelected}
            selectedCount={selectedCategories.size}
            onToggleAll={() => {
              if (allSelected) {
                setSelectedCategories(new Set());
              } else {
                setSelectedCategories(new Set(categoryStats.map(cat => cat.id)));
              }
            }}
            onDelete={onBulkDeleteModalOpen}
            label="Select All"
          />
        </Collapse>

        {showBudgetNudge && (
          <Box px={3} py={2} bg={nudgeBg} borderBottomWidth="1px" borderColor={nudgeBorder}>
            <Text fontSize="xs" color={setBudgetColor}>
              {withoutBudget.length} of {activeCategories.length} categories have no budget —{' '}
              <Text
                as="span"
                fontWeight="semibold"
                cursor="pointer"
                textDecoration="underline"
                onClick={(e) => {
                  if (firstNoBudgetId) handleEditClick(firstNoBudgetId, e);
                }}
              >
                set budgets
              </Text>
              {' '}to track your spending goals
            </Text>
          </Box>
        )}

        {categoryStats.length === 0 ? (
          <VStack spacing={3} py={8} px={4}>
            <Text fontSize="sm" color={mutedColor} textAlign="center">
              No categories yet
            </Text>
            <Text fontSize="xs" color={mutedColor} textAlign="center">
              Create categories to organize your transactions
            </Text>
          </VStack>
        ) : (
          <VStack spacing={0} align="stretch" overflowY="auto" flex={1} minH={0}>
            {visibleCategories.map((cat, index) => {
              const color = getColor(index, cat.color);
              // Use year-based classification; fall back to current-period signal only when
              // the category has never appeared in the year data (brand-new category).
              const isIncomeCategory = categoryIsIncome.has(cat.id)
                ? categoryIsIncome.get(cat.id)!
                : cat.income > cat.spending;
              const displayAmount = isIncomeCategory ? cat.income : cat.spending;
              const isOverBudget = cat.budget && !isIncomeCategory && cat.spending > cat.budget;
              const isSelected = selectedCategory === cat.id;
              const isChecked = selectedCategories.has(cat.id);
              
              return (
                <Box
                  key={cat.id}
                  px={3}
                  py={2.5}
                  cursor="pointer"
                  onClick={() => handleCategoryClick(cat.id)}
                  bg={isSelected ? selectedBg : 'transparent'}
                  borderLeftWidth={isSelected ? '3px' : '0px'}
                  borderLeftColor={selectedBorder}
                  _hover={{ bg: isSelected ? selectedBg : hoverBg }}
                  borderBottomWidth={index < visibleCategories.length - 1 ? '1px' : 0}
                  borderBottomColor={borderColor}
                  transition="all 0.15s ease"
                >
                  <VStack align="stretch" spacing={0.5} w="100%">
                    {/* Row 1: Checkbox + Dot + Name + Badges + Amount + Menu */}
                    <HStack spacing={2} w="100%" align="center">
                      <Checkbox
                        isChecked={isChecked}
                        onChange={(e) => toggleCategorySelection(cat.id, e as unknown as React.MouseEvent)}
                        onClick={(e) => e.stopPropagation()}
                        size="sm"
                        colorScheme="purple"
                        flexShrink={0}
                      />
                      
                      <Box 
                        w="10px" 
                        h="10px" 
                        borderRadius="sm" 
                        bg={color}
                        flexShrink={0}
                      />
                      
                      <Text 
                        fontSize="sm" 
                        fontWeight={isSelected ? "bold" : "semibold"}
                        color={isSelected ? 'purple.600' : textColor}
                        noOfLines={1}
                        flex={1}
                        minW={0}
                      >
                        {cat.name}
                      </Text>
                      
                      {isOverBudget && (
                        <Badge colorScheme="red" size="sm" fontSize="2xs" flexShrink={0}>
                          Over
                        </Badge>
                      )}
                      {isSelected && (
                        <Badge colorScheme="purple" size="sm" fontSize="2xs" flexShrink={0}>
                          Filtered
                        </Badge>
                      )}
                      
                      <Text 
                        fontSize="sm" 
                        fontWeight="bold" 
                        color={isOverBudget ? 'red.500' : isIncomeCategory ? 'green.500' : textColor}
                        flexShrink={0}
                      >
                        <MoneyText amount={isIncomeCategory ? displayAmount : -displayAmount} symbol={currency} />
                      </Text>
                      
                      <Menu>
                        <MenuButton
                          as={IconButton}
                          aria-label="Category actions"
                          icon={<FontAwesomeIcon icon={faEllipsisV} size="xs" />}
                          size="xs"
                          variant="ghost"
                          onClick={(e) => e.stopPropagation()}
                          minW="24px"
                          h="24px"
                          flexShrink={0}
                        />
                        <MenuList onClick={(e) => e.stopPropagation()}>
                          <MenuItem
                            icon={<FontAwesomeIcon icon={faPen} />}
                            onClick={(e) => handleEditClick(cat.id, e)}
                          >
                            Edit
                          </MenuItem>
                          <MenuItem 
                            icon={<FontAwesomeIcon icon={faTrash} />}
                            onClick={(e) => handleDeleteClick(cat.id, e)}
                            color="red.500"
                          >
                            Delete
                          </MenuItem>
                        </MenuList>
                      </Menu>
                    </HStack>
                    
                    {/* Row 2: count + budget bar or set-budget nudge */}
                    <HStack spacing={0} pl="42px" pr={1}>
                      <Text fontSize="xs" color={mutedColor} mr={2} flexShrink={0}>
                        {cat.count} {cat.count === 1 ? 'transaction' : 'transactions'}
                      </Text>
                      {cat.budget ? (() => {
                        const actual = isIncomeCategory ? cat.income : cat.spending;
                        const pct = cat.budget > 0 ? actual / cat.budget : 0;
                        const barColor = isIncomeCategory
                          ? (pct >= 0.9 ? 'green.400' : pct >= 0.5 ? 'yellow.400' : 'red.400')
                          : (pct > 0.9 ? 'red.400' : pct > 0.75 ? 'yellow.400' : 'green.400');
                        return (
                          <>
                            <Box flex={1} h="4px" borderRadius="full" overflow="hidden" bg={progressBg}>
                              <Box
                                h="100%"
                                w={`${Math.min(100, pct * 100)}%`}
                                bg={barColor}
                                transition="width 0.3s ease-out"
                              />
                            </Box>
                            <Text fontSize="xs" color={mutedColor} flexShrink={0} whiteSpace="nowrap" ml={2}>
                              {currency}{actual.toLocaleString(undefined, { maximumFractionDigits: 0 })} / {currency}{cat.budget.toLocaleString(undefined, { maximumFractionDigits: 0 })}
                            </Text>
                          </>
                        );
                      })() : cat.count > 0 ? (
                        <Text
                          fontSize="xs"
                          color={setBudgetColor}
                          cursor="pointer"
                          _hover={{ textDecoration: 'underline' }}
                          onClick={(e) => { e.stopPropagation(); handleEditClick(cat.id, e); }}
                        >
                          · Set budget →
                        </Text>
                      ) : null}
                    </HStack>
                  </VStack>
                </Box>
              );
            })}

            {/* Inactive categories toggle */}
            {inactiveCategories.length > 0 && (
              <>
                <Box
                  px={3}
                  py={2}
                  borderTopWidth="1px"
                  borderTopColor={borderColor}
                  cursor="pointer"
                  onClick={toggleInactive}
                  _hover={{ bg: hoverBg }}
                  transition="background 0.15s ease"
                >
                  <Text fontSize="xs" color={mutedColor}>
                    {showInactive ? '▾' : '▸'}{' '}
                    {inactiveCategories.length} inactive {inactiveCategories.length === 1 ? 'category' : 'categories'} this period
                  </Text>
                </Box>
                {showInactive && inactiveCategories.map((cat, index) => {
                  const color = getColor(index, cat.color);
                  const isChecked = selectedCategories.has(cat.id);
                  return (
                    <Box
                      key={cat.id}
                      px={3}
                      py={2}
                      opacity={0.5}
                      borderBottomWidth={index < inactiveCategories.length - 1 ? '1px' : 0}
                      borderBottomColor={borderColor}
                    >
                      <HStack spacing={2} w="100%" align="center">
                        <Checkbox
                          isChecked={isChecked}
                          onChange={(e) => toggleCategorySelection(cat.id, e as unknown as React.MouseEvent)}
                          onClick={(e) => e.stopPropagation()}
                          size="sm"
                          colorScheme="purple"
                          flexShrink={0}
                        />
                        <Box w="10px" h="10px" borderRadius="sm" bg={color} flexShrink={0} />
                        <Text fontSize="sm" fontWeight="medium" color={textColor} noOfLines={1} flex={1} minW={0}>
                          {cat.name}
                        </Text>
                        <Text fontSize="xs" color={mutedColor}>No activity</Text>
                        <Menu>
                          <MenuButton
                            as={IconButton}
                            aria-label="Category actions"
                            icon={<FontAwesomeIcon icon={faEllipsisV} size="xs" />}
                            size="xs"
                            variant="ghost"
                            onClick={(e) => e.stopPropagation()}
                            minW="24px"
                            h="24px"
                            flexShrink={0}
                          />
                          <MenuList onClick={(e) => e.stopPropagation()}>
                            <MenuItem icon={<FontAwesomeIcon icon={faPen} />} onClick={(e) => handleEditClick(cat.id, e)}>Edit</MenuItem>
                            <MenuItem icon={<FontAwesomeIcon icon={faTrash} />} onClick={(e) => handleDeleteClick(cat.id, e)} color="red.500">Delete</MenuItem>
                          </MenuList>
                        </Menu>
                      </HStack>
                    </Box>
                  );
                })}
              </>
            )}
          </VStack>
        )}
      </Box>

      {/* Add Category Modal */}
      <AddCategory 
        refreshAll={handleRefresh} 
        close={onAddCategoryClose} 
        isOpen={isAddCategoryOpen}
      />

      {/* Delete Confirmation Modal */}
      <Modal isOpen={isDeleteModalOpen} onClose={onDeleteModalClose} isCentered>
        <ModalOverlay />
        <ModalContent>
          <ModalHeader>Delete Category</ModalHeader>
          <ModalCloseButton />
          <ModalBody>
            Are you sure you want to delete this category? Transactions in this category will become uncategorized.
          </ModalBody>
          <ModalFooter>
            <Button variant="ghost" mr={3} onClick={onDeleteModalClose}>
              Cancel
            </Button>
            <Button colorScheme="red" onClick={handleDeleteConfirm}>
              Delete
            </Button>
          </ModalFooter>
        </ModalContent>
      </Modal>

      {/* Edit Category Form */}
      {categoryToEdit && (
        <EntityForm
          type="category"
          isOpen={isEditOpen}
          onClose={() => { onEditClose(); setCategoryToEdit(null); }}
          onSubmit={handleEditSubmit}
          initialData={categoryToEdit}
          title="Edit Category"
        />
      )}

      {/* Bulk Delete Confirmation Modal */}
      <Modal isOpen={isBulkDeleteModalOpen} onClose={onBulkDeleteModalClose} isCentered>
        <ModalOverlay />
        <ModalContent>
          <ModalHeader>Delete Categories</ModalHeader>
          <ModalCloseButton />
          <ModalBody>
            Are you sure you want to delete {selectedCategories.size} categories? Transactions in these categories will become uncategorized.
          </ModalBody>
          <ModalFooter>
            <Button variant="ghost" mr={3} onClick={onBulkDeleteModalClose}>
              Cancel
            </Button>
            <Button colorScheme="red" onClick={handleBulkDeleteConfirm}>
              Delete {selectedCategories.size} Categories
            </Button>
          </ModalFooter>
        </ModalContent>
      </Modal>
    </Section>
  );
}
