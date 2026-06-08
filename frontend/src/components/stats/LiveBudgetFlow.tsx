'use client';

import { Box, Text, VStack, HStack, useColorModeValue, Badge, Divider } from '@chakra-ui/react';
import { useCategories, useTransactions } from '@/lib/api';
import { useMemo } from 'react';
import MoneyText from '../MoneyText';
import { Category as CategoryType, Transaction, TimePeriod, isValidTimePeriod } from '@/types';
import Section from '../Section';
import { normalizeBudget } from '@/utils/budget';

type LiveBudgetFlowProps = {
  currency: string;
  accountsFilter?: string[];
  selectedPeriod: TimePeriod;
};

type Category = CategoryType & { color?: string };

// Smart rounding that ensures percentages add up to 100%
function smartRoundPercentages(values: number[]): number[] {
  const total = values.reduce((sum, v) => sum + v, 0);
  if (total === 0) return values.map(() => 0);
  
  // Calculate raw percentages
  const rawPercentages = values.map(v => (v / total) * 100);
  
  // Floor all values
  const floored = rawPercentages.map(p => Math.floor(p));
  
  // Calculate how much we're short
  let remainder = 100 - floored.reduce((sum, v) => sum + v, 0);
  
  // Get the decimal parts and their indices
  const decimals = rawPercentages.map((p, i) => ({ decimal: p - Math.floor(p), index: i }));
  
  // Sort by decimal part descending
  decimals.sort((a, b) => b.decimal - a.decimal);
  
  // Distribute the remainder to those with highest decimals
  const result = [...floored];
  for (let i = 0; i < remainder && i < decimals.length; i++) {
    result[decimals[i].index]++;
  }
  
  return result;
}

export default function LiveBudgetFlow({ currency, accountsFilter, selectedPeriod }: LiveBudgetFlowProps) {
  const period = isValidTimePeriod(selectedPeriod) ? selectedPeriod : 'month';
  const { data: transactionsData } = useTransactions(period, undefined, undefined, accountsFilter);
  const { categories } = useCategories();
  
  const bg = useColorModeValue('white', 'gray.800');
  const textColor = useColorModeValue('gray.700', 'gray.200');
  const mutedColor = useColorModeValue('gray.500', 'gray.400');
  const borderColor = useColorModeValue('gray.200', 'gray.700');
  const progressBg = useColorModeValue('gray.100', 'gray.700');

  const { income, expensesByCategory, totalExpenses, remaining } = useMemo(() => {
    if (!transactionsData?.transactions || !categories) {
      return {
        income: 0,
        expensesByCategory: [] as Array<{ name: string; amount: number; color?: string; budget?: number | null }>,
        totalExpenses: 0,
        remaining: 0,
      };
    }

    const transactions = transactionsData.transactions as Transaction[];
    const typedCategories = categories as Category[];

    // Determine target period for budget normalization
    let targetPeriod: 'day' | 'week' | 'month' | 'year' = 'month';
    if (selectedPeriod === 'today') targetPeriod = 'day';
    else if (selectedPeriod === 'week') targetPeriod = 'week';
    else if (selectedPeriod === 'month') targetPeriod = 'month';
    else if (selectedPeriod === 'year') targetPeriod = 'year';

    let incomeTotal = 0;
    let allExpenses = 0;
    const categoryExpenses = new Map<string, { amount: number; color?: string; budget?: number | null }>();

    transactions.forEach(transaction => {
      const amount = transaction.amount;
      
      if (amount > 0) {
        incomeTotal += amount;
      } else {
        allExpenses += Math.abs(amount);
        const categoryName = transaction.category;
        if (categoryName) {
          const current = categoryExpenses.get(categoryName) || { amount: 0, budget: null };
          current.amount += Math.abs(amount);
          const category = typedCategories.find(cat => cat.name === categoryName);
          if (category?.color) {
            current.color = category.color;
          }
          // Use budget_amount if available, fallback to monthly_budget
          const budgetAmount = category?.budget_amount || category?.monthly_budget;
          const budgetPeriod = category?.budget_period || 'month';
          
          if (budgetAmount && budgetAmount > 0) {
            current.budget = Math.abs(normalizeBudget(budgetAmount, budgetPeriod, targetPeriod));
          }
          categoryExpenses.set(categoryName, current);
        }
      }
    });

    const expensesArray = Array.from(categoryExpenses.entries())
      .map(([name, data]) => ({
        name,
        amount: data.amount,
        color: data.color,
        budget: data.budget,
      }))
      .sort((a, b) => b.amount - a.amount)
      .slice(0, 5);

    const remaining = incomeTotal - allExpenses;

    return {
      income: incomeTotal,
      expensesByCategory: expensesArray,
      totalExpenses: allExpenses,
      remaining,
    };
  }, [transactionsData, categories]);

  // Calculate smart-rounded percentages for categories
  const categoryPercentages = useMemo(() => {
    const amounts = expensesByCategory.map(c => c.amount);
    return smartRoundPercentages(amounts);
  }, [expensesByCategory]);

  const defaultColors = ['#805AD5', '#3182CE', '#38A169', '#DD6B20', '#E53E3E'];
  
  const getColor = (index: number, customColor?: string) => {
    if (customColor) return customColor;
    return defaultColors[index % defaultColors.length];
  };

  const isOverspent = remaining < 0;
  
  // For the balance bar: show income vs spending ratio
  const incomeRatio = income + totalExpenses > 0 ? (income / (income + totalExpenses)) * 100 : 50;
  const spendingRatio = income + totalExpenses > 0 ? (totalExpenses / (income + totalExpenses)) * 100 : 50;

  return (
    <Section label="Budget Flow">
      <Box 
        p={{ base: 4, md: 5 }} 
        bg={bg} 
        borderRadius="lg" 
        boxShadow="sm" 
        borderWidth="1px" 
        borderColor={borderColor} 
        w="100%"
      >
        {income === 0 && totalExpenses === 0 ? (
          <VStack spacing={3} py={6}>
            <Text fontSize="sm" color={mutedColor} textAlign="center">
              No transactions for this period
            </Text>
            <Text fontSize="xs" color={mutedColor} textAlign="center">
              Add transactions to see your budget flow
            </Text>
          </VStack>
        ) : (
          <VStack spacing={5} align="stretch">
            {/* Balance Summary */}
            <Box>
              <HStack justify="space-between" mb={3} align="baseline">
                <Text fontSize="sm" fontWeight="semibold" color={textColor}>
                  {isOverspent ? 'Overspent' : 'Remaining'}
                </Text>
                <HStack spacing={2} align="baseline">
                  <MoneyText 
                    amount={remaining} 
                    symbol={currency}
                    fontSize="xl"
                    mobileFontSize="lg"
                  />
                </HStack>
              </HStack>
              
              {/* Income vs Spending Bar */}
              <Box 
                h="12px" 
                borderRadius="full" 
                overflow="hidden" 
                display="flex"
                bg={progressBg}
              >
                {/* Income portion (green) */}
                <Box
                  h="100%"
                  w={`${incomeRatio}%`}
                  bg="green.500"
                  transition="width 0.4s ease-out"
                />
                {/* Spending portion (red) */}
                <Box
                  h="100%"
                  w={`${spendingRatio}%`}
                  bg="red.500"
                  transition="width 0.4s ease-out"
                />
              </Box>
              
              {/* Legend */}
              <HStack justify="space-between" mt={2}>
                <HStack spacing={2}>
                  <Box w="10px" h="10px" borderRadius="sm" bg="green.500" />
                  <VStack align="start" spacing={0}>
                    <Text fontSize="sm" fontWeight="semibold" color="green.500">
                      <MoneyText amount={income} symbol={currency} fontSize="sm" />
                    </Text>
                    <Text fontSize="xs" color={mutedColor}>income</Text>
                  </VStack>
                </HStack>
                <HStack spacing={2}>
                  <Box w="10px" h="10px" borderRadius="sm" bg="red.500" />
                  <VStack align="end" spacing={0}>
                    <Text fontSize="sm" fontWeight="semibold" color="red.500">
                      <MoneyText amount={-totalExpenses} symbol={currency} fontSize="sm" />
                    </Text>
                    <Text fontSize="xs" color={mutedColor}>spent</Text>
                  </VStack>
                </HStack>
              </HStack>
            </Box>

            {/* Divider */}
            {expensesByCategory.length > 0 && <Divider borderColor={borderColor} />}

            {/* Category Breakdown */}
            {expensesByCategory.length > 0 && (
              <Box>
                <Text fontSize="xs" fontWeight="semibold" color={mutedColor} mb={3} textTransform="uppercase" letterSpacing="wide">
                  Top Spending Categories
                </Text>
                <VStack spacing={3} align="stretch">
                  {expensesByCategory.map((category, index) => {
                    const categoryColor = getColor(index, category.color);
                    const percentage = categoryPercentages[index];
                    
                    // Check if over budget
                    const hasBudget = category.budget !== null && category.budget !== undefined && category.budget > 0;
                    const isOverBudget = hasBudget && category.amount > category.budget!;

                    return (
                      <Box key={index}>
                        <HStack justify="space-between" mb={1}>
                          <HStack spacing={2} flex={1} minW={0}>
                            <Box 
                              w="10px" 
                              h="10px" 
                              borderRadius="sm" 
                              bg={categoryColor}
                              flexShrink={0}
                            />
                            <Text 
                              fontSize="sm" 
                              fontWeight="medium" 
                              color={textColor}
                              noOfLines={1}
                            >
                              {category.name}
                            </Text>
                            {isOverBudget && (
                              <Badge colorScheme="red" fontSize="2xs" variant="solid">
                                OVER
                              </Badge>
                            )}
                          </HStack>
                          <HStack spacing={2} flexShrink={0}>
                            <Text 
                              fontSize="sm" 
                              fontWeight="semibold"
                              color={isOverBudget ? 'red.500' : textColor}
                            >
                              <MoneyText 
                                amount={-category.amount} 
                                symbol={currency}
                                fontSize="sm"
                              />
                            </Text>
                            <Text fontSize="xs" color={mutedColor} minW="32px" textAlign="right">
                              {percentage}%
                            </Text>
                          </HStack>
                        </HStack>
                        
                        {/* Progress bar */}
                        <Box position="relative" h="6px">
                          {/* Background */}
                          <Box
                            position="absolute"
                            inset={0}
                            bg={progressBg}
                            borderRadius="full"
                          />
                          
                          {/* Amount bar - relative to total spending */}
                          <Box
                            position="absolute"
                            top={0}
                            left={0}
                            bottom={0}
                            w={`${percentage}%`}
                            bg={isOverBudget ? 'red.500' : categoryColor}
                            borderRadius="full"
                            transition="width 0.4s ease-out"
                          />
                          
                          {/* Budget line indicator (if budget set) */}
                          {hasBudget && totalExpenses > 0 && (
                            <Box
                              position="absolute"
                              left={`${Math.min((category.budget! / totalExpenses) * 100, 100)}%`}
                              top="-1px"
                              bottom="-1px"
                              w="2px"
                              bg={isOverBudget ? 'red.400' : 'gray.500'}
                              borderRadius="full"
                            />
                          )}
                        </Box>
                      </Box>
                    );
                  })}
                </VStack>
              </Box>
            )}
          </VStack>
        )}
      </Box>
    </Section>
  );
}
