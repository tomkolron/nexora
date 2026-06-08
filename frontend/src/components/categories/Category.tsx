import React, { useState, useMemo } from 'react';
import { CategoryData, Category as CategoryType, Transaction, TransactionData } from '@/types';
import { useTransactions } from '@/lib/api';
import {
  Box,
  Text,
  HStack,
  IconButton,
  Tooltip,
  Progress,
  VStack,
  useBreakpointValue,
  useDisclosure,
  useColorModeValue,
  Button,
  Menu,
  MenuButton,
  MenuList,
  MenuItem,
  Checkbox,
} from '@chakra-ui/react';
import { FaEllipsisV } from 'react-icons/fa';
import { FaWandMagicSparkles } from 'react-icons/fa6';
import MoneyText from '../MoneyText';
import { useSWRConfig } from 'swr';
import EntityForm from '../common/EntityForm';
import { useUpdateCategory } from '@/lib/api';

type CategoryProps = {
  category: CategoryType;
  onDelete: (e: React.MouseEvent | null, id: string) => void;
  handlePreviewUpdate?: (data: CategoryData) => void;
  currency: string;
  isSelected?: boolean;
  onSelectToggle?: () => void;
};

export default function Category({ category, onDelete, currency, isSelected, onSelectToggle, handlePreviewUpdate }: CategoryProps) {
  // Use category.budget_period or fallback to 'month'
  const budgetPeriod = category.budget_period || 'month';
  const { data: transactionsData } = useTransactions(budgetPeriod);
  
  const budgetSpent = useMemo(() => {
    if (!transactionsData?.transactions) return 0;
    
    const transactions = transactionsData.transactions;
    let total = 0;
    
    transactions.forEach((transaction: Transaction) => {
      if (transaction.category === category.name) {
        total += transaction.amount;
      }
    });
    
    return total;
  }, [transactionsData, category.name]);
  
  // Use budget_amount (new field) or fallback to monthly_budget (old field)
  const budgetAmount = category.budget_amount || category.monthly_budget;
  const isOverBudget = budgetAmount && Math.abs(budgetSpent) > Math.abs(budgetAmount);
  
  const { isOpen: isEditOpen, onOpen: onEditOpen, onClose: onEditClose } = useDisclosure();
  const { mutate } = useSWRConfig();
  const { updateCategory } = useUpdateCategory();
  
  const bg = useColorModeValue('white', 'gray.800');
  const textColor = useColorModeValue('gray.600', 'gray.400');
  const defaultBorderColor = useColorModeValue('gray.200', 'gray.700');

  // Helper to convert hex to rgba
  function hexToRgba(hex: string, alpha: number) {
    let c = hex.replace('#', '');
    if (c.length === 3) {
      c = c[0]+c[0]+c[1]+c[1]+c[2]+c[2];
    }
    const r = parseInt(c.substring(0,2), 16);
    const g = parseInt(c.substring(2,4), 16);
    const b = parseInt(c.substring(4,6), 16);
    return `rgba(${r},${g},${b},${alpha})`;
  }

  // Helper to determine if a color is light or dark
  function isColorLight(hex: string) {
    let c = hex.replace('#', '');
    if (c.length === 3) {
      c = c[0]+c[0]+c[1]+c[1]+c[2]+c[2];
    }
    const r = parseInt(c.substring(0,2), 16);
    const g = parseInt(c.substring(2,4), 16);
    const b = parseInt(c.substring(4,6), 16);
    // Perceived brightness formula
    return (r * 299 + g * 587 + b * 114) / 1000 > 150;
  }

  // Determine text color for best contrast
  const isCustomColor = !!category.color;
  const textOnColor = isCustomColor && category.color ? (isColorLight(category.color) ? '#222' : '#fff') : textColor;
  const borderOnColor = isCustomColor && category.color ? (isColorLight(category.color) ? 'rgba(0,0,0,0.08)' : 'rgba(255,255,255,0.15)') : defaultBorderColor;

  const overlayBg = category.color ? hexToRgba(category.color, 1) : bg;

  const handleUpdate = async (data: CategoryData) => {
    if (handlePreviewUpdate) {
      handlePreviewUpdate(data);
    }else {
      try {
        await updateCategory(category.id, data);

        mutate((key) => typeof key === 'string' && key.startsWith('/categories'));
      } catch (error) {
        console.error('Error updating category:', error);
        throw error;
      }
    }
  };

  const getProgressColor = () => {
    if (category.color) return category.color;
    if (budgetSpent > 0) {
      return `hsl(172, 82%, ${Math.max(40, 100 - Math.abs(budgetSpent / (budgetAmount!)) * 200)}%)`;
    }
    return `hsl(-20, 82%, ${Math.max(40, 100 - Math.abs(budgetSpent / (budgetAmount!)) * 50)}%)`;
  };

  return (
    <>
      <Box 
        key={category.id} 
        p={{ base: 3, md: 5 }}
        w="100%"
        minW="0"
        bg={overlayBg}
        transition="all 0.2s"
        borderRadius="lg"
        borderLeftWidth="6px"
        borderBottom="3px solid"
        borderBottomColor={borderOnColor}
        boxShadow="0 2px 8px 0 rgba(0,0,0,0.10)"
        borderWidth="2px"
        borderColor={borderOnColor}
        color={textOnColor}
        overflow="hidden"
      >
        <HStack spacing={{ base: 2, md: 3 }} w="100%" align="center" overflow="hidden">
          <Checkbox
            isChecked={isSelected}
            onChange={onSelectToggle}
            flexShrink={0}
            colorScheme="purple"
          />
          <HStack justify="space-between" align="center" spacing={{ base: 2, md: 3 }} flex="1" minW="0" overflow="hidden">
            <HStack spacing={{ base: 1, md: 2 }} align="center" flex={1} minW={0}>
              <Text 
                fontWeight="bold" 
                fontSize={{ base: "xs", md: "md" }}
                noOfLines={1}
                flex={1}
                minW={0}
                color={textOnColor}
                overflow="hidden"
                textOverflow="ellipsis"
              >
                {category.name}
              </Text>
            </HStack>
            <HStack spacing={1} flexShrink={0}>
              {budgetAmount && (
                <>
                  <HStack spacing={2} align="center" bg={isOverBudget ? useColorModeValue('red.100', 'red.800') : useColorModeValue('gray.50', 'gray.700')} px={2} py={1} borderRadius="md" minW="120px" h="32px" border={isOverBudget ? "1px solid" : "none"} borderColor={isOverBudget ? "red.300" : "transparent"}>
                    <Box flex={1} minW="40px">
                      <Progress 
                        borderRadius="full"
                        height="4px"
                        value={Math.min(100, Math.abs(budgetSpent) / Math.abs(budgetAmount || 1) * 100)} 
                        bg={useColorModeValue('gray.200', 'gray.600')}
                        sx={{
                          '& > div:first-of-type': {
                            backgroundColor: getProgressColor()
                          }
                        }}
                      />
                    </Box>
                    <HStack spacing={1} align="center" fontSize="xs" minW="50px" justify="end">
                      <MoneyText 
                        amount={budgetSpent} 
                        symbol={currency} 
                        fontSize="xs"
                      />
                      <Text>/</Text>
                      <Text fontSize="xs" color={useColorModeValue('gray.500', 'gray.400')} fontWeight="semibold">
                        <MoneyText 
                          amount={budgetAmount} 
                          symbol={currency} 
                          fontSize="xs"
                        />
                      </Text>
                    </HStack>
                  </HStack>
                </>
              )}
              <Menu>
                <MenuButton
                  as={IconButton}
                  icon={<FaEllipsisV />}
                  variant="ghost"
                  size={{ base: "xs", md: "sm" }}
                  aria-label="Options"
                  color={textOnColor}
                  _hover={{
                    bg: isCustomColor && category.color && isColorLight(category.color) ? 'rgba(0,0,0,0.07)' : 'rgba(255,255,255,0.12)',
                  }}
                />
                <MenuList>
                  <MenuItem onClick={onEditOpen}>Edit</MenuItem>
                  <MenuItem onClick={() => onDelete(null, category.id)} color="red.500">Delete</MenuItem>
                </MenuList>
              </Menu>
            </HStack>
          </HStack>
        </HStack>
      <Box zIndex={1000}>
      <EntityForm
        type="category"
        isOpen={isEditOpen}
        onClose={onEditClose}
        onSubmit={handleUpdate as (data: CategoryData | TransactionData) => Promise<void>}
        initialData={category}
        title="Edit Category"
      />
      </Box>
    </Box>
    </>
  );
} 