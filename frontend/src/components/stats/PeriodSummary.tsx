'use client';

import { Box, HStack, VStack, Text, useColorModeValue, Skeleton, Icon } from '@chakra-ui/react';
import { useTransactions } from '@/lib/api';
import { TimePeriod, isValidTimePeriod, Transaction } from '@/types';
import { useMemo } from 'react';
import MoneyText from '../MoneyText';
import { TrendingUp, TrendingDown, Minus } from 'lucide-react';

type PeriodSummaryProps = {
  selectedPeriod: TimePeriod;
  selectedCategory?: string;
  accountsFilter?: string[];
  currency: string;
};

export default function PeriodSummary({ 
  selectedPeriod, 
  selectedCategory, 
  accountsFilter, 
  currency 
}: PeriodSummaryProps) {
  const period = isValidTimePeriod(selectedPeriod) ? selectedPeriod : 'month';
  const { data, isLoading } = useTransactions(period, selectedCategory, undefined, accountsFilter);

  const { income, expenses, net, transactionCount } = useMemo(() => {
    if (!data?.transactions) {
      return { income: 0, expenses: 0, net: 0, transactionCount: 0 };
    }

    const transactions = data.transactions as Transaction[];
    let incomeTotal = 0;
    let expensesTotal = 0;

    transactions.forEach(tx => {
      if (tx.amount > 0) {
        incomeTotal += tx.amount;
      } else {
        expensesTotal += Math.abs(tx.amount);
      }
    });

    return {
      income: incomeTotal,
      expenses: expensesTotal,
      net: incomeTotal - expensesTotal,
      transactionCount: transactions.length,
    };
  }, [data]);

  const bg = useColorModeValue('white', 'gray.800');
  const borderColor = useColorModeValue('gray.200', 'gray.700');
  const mutedText = useColorModeValue('gray.500', 'gray.400');
  const cardBg = useColorModeValue('gray.50', 'gray.750');

  const getPeriodLabel = () => {
    if (selectedPeriod === 'today') return 'Today';
    if (selectedPeriod === 'week') return 'This Week';
    if (selectedPeriod === 'month') return 'This Month';
    if (selectedPeriod === 'year') return 'This Year';
    if (selectedPeriod.includes(':')) {
      const parts = selectedPeriod.split(':');
      if (parts.length === 3) {
        const start = new Date(parts[1]);
        const end = new Date(parts[2]);
        return `${start.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })} - ${end.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}`;
      }
    }
    return 'Period';
  };

  const TrendIcon = net > 0 ? TrendingUp : net < 0 ? TrendingDown : Minus;
  const trendColor = net > 0 ? 'green.500' : net < 0 ? 'red.500' : mutedText;

  if (isLoading) {
    return (
      <Box
        w="100%"
        bg={bg}
        p={4}
        borderRadius="xl"
        border="1px solid"
        borderColor={borderColor}
      >
        <HStack justify="space-between" align="center">
          <Skeleton height="24px" width="120px" />
          <HStack spacing={8}>
            <Skeleton height="40px" width="100px" />
            <Skeleton height="40px" width="100px" />
            <Skeleton height="40px" width="120px" />
          </HStack>
        </HStack>
      </Box>
    );
  }

  return (
    <Box
      w="100%"
      bg={bg}
      p={{ base: 3, md: 4 }}
      borderRadius="xl"
      border="1px solid"
      borderColor={borderColor}
      boxShadow="sm"
    >
      <HStack 
        justify="space-between" 
        align="center" 
        flexWrap={{ base: 'wrap', md: 'nowrap' }}
        gap={{ base: 3, md: 4 }}
      >
        {/* Period Label */}
        <VStack align="start" spacing={0} minW="fit-content">
          <Text 
            fontSize={{ base: 'lg', md: 'xl' }} 
            fontWeight="bold" 
            fontFamily="heading"
            letterSpacing="-0.025em"
          >
            {getPeriodLabel()}
          </Text>
          <Text fontSize="xs" color={mutedText}>
            {transactionCount} transaction{transactionCount !== 1 ? 's' : ''}
          </Text>
        </VStack>

        {/* Financial Summary */}
        <HStack 
          spacing={{ base: 2, md: 6 }} 
          flex={1} 
          justify="flex-end"
          flexWrap={{ base: 'wrap', md: 'nowrap' }}
        >
          {/* Income */}
          <Box 
            bg={cardBg} 
            px={{ base: 3, md: 4 }} 
            py={2} 
            borderRadius="lg"
            minW={{ base: 'auto', md: '120px' }}
          >
            <Text fontSize="xs" color={mutedText} fontWeight="medium" mb={0.5}>
              Income
            </Text>
            <Text fontSize={{ base: 'md', md: 'lg' }} fontWeight="bold" color="green.500">
              <MoneyText amount={income} symbol={currency} />
            </Text>
          </Box>

          {/* Expenses */}
          <Box 
            bg={cardBg} 
            px={{ base: 3, md: 4 }} 
            py={2} 
            borderRadius="lg"
            minW={{ base: 'auto', md: '120px' }}
          >
            <Text fontSize="xs" color={mutedText} fontWeight="medium" mb={0.5}>
              Expenses
            </Text>
            <Text fontSize={{ base: 'md', md: 'lg' }} fontWeight="bold" color="red.500">
              <MoneyText amount={-expenses} symbol={currency} />
            </Text>
          </Box>

          {/* Net */}
          <Box 
            bg={useColorModeValue(
              net >= 0 ? 'green.50' : 'red.50',
              net >= 0 ? 'green.900' : 'red.900'
            )}
            px={{ base: 3, md: 4 }} 
            py={2} 
            borderRadius="lg"
            borderWidth="2px"
            borderColor={net >= 0 ? 'green.400' : 'red.400'}
            minW={{ base: 'auto', md: '140px' }}
          >
            <HStack spacing={1} mb={0.5}>
              <Text fontSize="xs" color={mutedText} fontWeight="medium">
                Net
              </Text>
              <Icon as={TrendIcon} boxSize={3} color={trendColor} />
            </HStack>
            <Text 
              fontSize={{ base: 'md', md: 'lg' }} 
              fontWeight="extrabold" 
              color={trendColor}
            >
              <MoneyText amount={net} symbol={currency} />
            </Text>
          </Box>
        </HStack>
      </HStack>
    </Box>
  );
}




