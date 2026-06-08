'use client';

import { Box, HStack, VStack, Text, useColorModeValue, Skeleton, Icon, Tooltip, Divider } from '@chakra-ui/react';
import { useTransactions } from '@/lib/api';
import { TimePeriod, isValidTimePeriod, Transaction, Category } from '@/types';
import { useMemo } from 'react';
import MoneyText from '../MoneyText';
import { TrendingUp, TrendingDown, Minus } from 'lucide-react';
import { normalizeBudget, timePeriodToBudgetPeriod } from '@/utils/budget';

type BudgetBarProps = {
  selectedPeriod: TimePeriod;
  accountsFilter?: string[];
  currency: string;
  categories?: Category[];
};

function getDaysLeftInPeriod(period: TimePeriod): { daysLeft: number; totalDays: number; daysPassed: number } {
  const now = new Date();

  if (period === 'today') {
    return { daysLeft: 1, totalDays: 1, daysPassed: 0 };
  }

  if (period === 'week') {
    const dayOfWeek = now.getDay();
    const daysLeft = 7 - dayOfWeek;
    return { daysLeft: Math.max(1, daysLeft), totalDays: 7, daysPassed: dayOfWeek };
  }

  if (period === 'month') {
    const lastDay = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
    const daysLeft = lastDay - now.getDate() + 1;
    return { daysLeft: Math.max(1, daysLeft), totalDays: lastDay, daysPassed: now.getDate() - 1 };
  }

  if (period === 'year') {
    const startOfYear = new Date(now.getFullYear(), 0, 1);
    const endOfYear = new Date(now.getFullYear(), 11, 31);
    const diffMs = endOfYear.getTime() - now.getTime();
    const daysLeft = Math.ceil(diffMs / (1000 * 60 * 60 * 24)) + 1;
    const daysPassed = Math.floor((now.getTime() - startOfYear.getTime()) / (1000 * 60 * 60 * 24));
    const isLeap = (now.getFullYear() % 4 === 0 && now.getFullYear() % 100 !== 0) || now.getFullYear() % 400 === 0;
    return { daysLeft: Math.max(1, daysLeft), totalDays: isLeap ? 366 : 365, daysPassed };
  }

  if (period.includes(':')) {
    const parts = period.split(':');
    if (parts.length === 3) {
      const start = new Date(parts[1]);
      const end = new Date(parts[2]);
      const diffMs = end.getTime() - now.getTime();
      const daysLeft = Math.ceil(diffMs / (1000 * 60 * 60 * 24)) + 1;
      const totalMs = end.getTime() - start.getTime();
      const totalDays = Math.ceil(totalMs / (1000 * 60 * 60 * 24)) + 1;
      const daysPassed = Math.max(0, totalDays - daysLeft);
      return { daysLeft: Math.max(1, daysLeft), totalDays: Math.max(1, totalDays), daysPassed };
    }
  }

  return { daysLeft: 30, totalDays: 30, daysPassed: 0 };
}

function getPeriodLabel(period: TimePeriod): string {
  if (period === 'today') return 'Today';
  if (period === 'week') return 'This Week';
  if (period === 'month') return 'This Month';
  if (period === 'year') return 'This Year';
  if (period.includes(':')) {
    const parts = period.split(':');
    if (parts.length === 3) {
      const start = new Date(parts[1]);
      const end = new Date(parts[2]);
      return `${start.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })} – ${end.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}`;
    }
  }
  return 'Period';
}

export default function BudgetBar({
  selectedPeriod,
  accountsFilter,
  currency,
  categories,
}: BudgetBarProps) {
  const period = isValidTimePeriod(selectedPeriod) ? selectedPeriod : 'month';
  const { data, isLoading } = useTransactions(period, undefined, undefined, accountsFilter);

  const targetPeriod = timePeriodToBudgetPeriod(selectedPeriod);

  const { income, expenses, net, transactionCount } = useMemo(() => {
    if (!data?.transactions) {
      return { income: 0, expenses: 0, net: 0, transactionCount: 0 };
    }
    const transactions = data.transactions as Transaction[];
    let incomeTotal = 0;
    let expensesTotal = 0;
    transactions.forEach(tx => {
      if (tx.amount > 0) incomeTotal += tx.amount;
      else expensesTotal += Math.abs(tx.amount);
    });
    return {
      income: incomeTotal,
      expenses: expensesTotal,
      net: incomeTotal - expensesTotal,
      transactionCount: transactions.length,
    };
  }, [data]);

  // Fetch a full year of data purely for income/spending classification.
  // Current-period data alone is unreliable: a Salary category has no transactions in a
  // weekly view (salary came last week), so 0 > 0 = false → misclassified as spending.
  // The year window almost always contains at least one transaction per budgeted category.
  const { data: yearData } = useTransactions('year', undefined, undefined, accountsFilter, {
    revalidateOnFocus: false,
    dedupingInterval: 5 * 60 * 1000,
  });

  // Map: category_id → true if income, false if spending, undefined if never seen.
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

  const { spendingBudget, incomeBudget } = useMemo(() => {
    if (!categories) return { spendingBudget: 0, incomeBudget: 0 };
    let sb = 0, ib = 0;
    categories.forEach(cat => {
      const raw = cat.budget_amount ?? cat.monthly_budget;
      if (!raw) return;
      const from = cat.budget_period ?? 'month';
      const normalized = Math.abs(normalizeBudget(raw, from, targetPeriod));
      // Use year-based classification so short-period views don't misclassify income
      // categories that happen to have no transactions in the current window.
      if (categoryIsIncome.get(cat.id) === true) ib += normalized;
      else sb += normalized;
    });
    return { spendingBudget: sb, incomeBudget: ib };
  }, [categories, targetPeriod, categoryIsIncome]);

  const totalBudget = spendingBudget;

  const bg = useColorModeValue('white', 'gray.800');
  const borderColor = useColorModeValue('gray.200', 'gray.700');
  const mutedText = useColorModeValue('gray.500', 'gray.400');
  const progressBg = useColorModeValue('gray.100', 'gray.700');
  const statLabelColor = useColorModeValue('gray.500', 'gray.500');

  const TrendIcon = net > 0 ? TrendingUp : net < 0 ? TrendingDown : Minus;
  const trendColor = net > 0 ? 'green.500' : net < 0 ? 'red.500' : mutedText;

  const total = income + expenses;
  const incomePct = total > 0 ? (income / total) * 100 : 50;

  const hasBudget = totalBudget > 0;
  const budgetUsedPct = hasBudget ? Math.min(100, (expenses / totalBudget) * 100) : 0;
  const budgetRemaining = hasBudget ? totalBudget - expenses : 0;
  const budgetBarColor = budgetUsedPct > 90 ? 'red.400' : budgetUsedPct > 75 ? 'yellow.400' : 'green.400';

  const { daysLeft, totalDays, daysPassed } = getDaysLeftInPeriod(selectedPeriod);
  const timePct = totalDays > 0 ? (daysPassed / totalDays) * 100 : 0;
  const dailyBudget = hasBudget && daysLeft > 0 ? budgetRemaining / daysLeft : 0;
  const avgDailySpend = daysPassed > 0 ? expenses / daysPassed : 0;

  if (isLoading) {
    return (
      <Box w="100%" bg={bg} px={{ base: 3, md: 5 }} py={3} borderRadius="xl" border="1px solid" borderColor={borderColor}>
        <HStack justify="space-between" align="center">
          <Skeleton height="20px" width="100px" />
          <HStack spacing={4}>
            <Skeleton height="32px" width="80px" />
            <Skeleton height="32px" width="80px" />
            <Skeleton height="32px" width="100px" />
          </HStack>
        </HStack>
      </Box>
    );
  }

  const netChipBg = useColorModeValue(
    net >= 0 ? 'green.50' : 'red.50',
    net >= 0 ? 'green.900' : 'red.900'
  );

  const fmt = (n: number) => currency + Math.abs(n).toLocaleString(undefined, { maximumFractionDigits: 0 });

  return (
    <Box
      w="100%"
      bg={bg}
      px={{ base: 3, md: 5 }}
      py={{ base: 3, md: 4 }}
      borderRadius="xl"
      border="1px solid"
      borderColor={borderColor}
      boxShadow="sm"
    >
      <VStack spacing={3} align="stretch">
        {/* Row 1: Period label + transaction count */}
        <HStack justify="space-between" align="center">
          <HStack spacing={2}>
            <Text
              fontSize={{ base: 'md', md: 'lg' }}
              fontWeight="bold"
              fontFamily="heading"
              letterSpacing="-0.025em"
            >
              {getPeriodLabel(selectedPeriod)}
            </Text>
            <Text fontSize="xs" color={mutedText}>
              {transactionCount} transaction{transactionCount !== 1 ? 's' : ''}
            </Text>
          </HStack>
          <Text fontSize="xs" color={mutedText}>
            {daysPassed > 0 ? `Day ${daysPassed} of ${totalDays}` : `${totalDays} days total`}
            {daysLeft > 0 && selectedPeriod !== 'today' ? ` · ${daysLeft} left` : ''}
          </Text>
        </HStack>

        {/* Row 2: Three stat columns — Income | Expenses | Net */}
        <HStack spacing={0} justify="space-between" align="stretch">
          <VStack spacing={0} align="start" flex={1}>
            <Text fontSize="2xs" color={statLabelColor} textTransform="uppercase" fontWeight="semibold" letterSpacing="wider">
              Income
            </Text>
            <Text fontSize={{ base: 'md', md: 'lg' }} fontWeight="bold" color="green.500" lineHeight="1.3">
              {fmt(income)}
            </Text>
          </VStack>

          <Divider orientation="vertical" h="auto" alignSelf="stretch" mx={2} />

          <VStack spacing={0} align="start" flex={1}>
            <Text fontSize="2xs" color={statLabelColor} textTransform="uppercase" fontWeight="semibold" letterSpacing="wider">
              Expenses
            </Text>
            <Text fontSize={{ base: 'md', md: 'lg' }} fontWeight="bold" color="red.500" lineHeight="1.3">
              {fmt(expenses)}
            </Text>
          </VStack>

          <Divider orientation="vertical" h="auto" alignSelf="stretch" mx={2} />

          <VStack spacing={0} align="start" flex={1}>
            <Text fontSize="2xs" color={statLabelColor} textTransform="uppercase" fontWeight="semibold" letterSpacing="wider">
              Net
            </Text>
            <HStack spacing={1} align="center">
              <Icon as={TrendIcon} boxSize={4} color={trendColor} />
              <Text fontSize={{ base: 'md', md: 'lg' }} fontWeight="bold" color={trendColor} lineHeight="1.3">
                {net >= 0 ? '+' : '-'}{fmt(net)}
              </Text>
            </HStack>
          </VStack>

          {hasBudget && (
            <>
              <Divider orientation="vertical" h="auto" alignSelf="stretch" mx={2} />
              <VStack spacing={0} align="start" flex={1}>
                <Text fontSize="2xs" color={statLabelColor} textTransform="uppercase" fontWeight="semibold" letterSpacing="wider">
                  Budget
                </Text>
                <Text fontSize={{ base: 'md', md: 'lg' }} fontWeight="bold" color={useColorModeValue('gray.700', 'gray.200')} lineHeight="1.3">
                  {fmt(totalBudget)}
                </Text>
              </VStack>
            </>
          )}
        </HStack>

        {/* Row 3: Budget bar or income/expense ratio bar */}
        {hasBudget ? (
          <VStack spacing={1} align="stretch">
            <Tooltip
              label={`${Math.round(budgetUsedPct)}% of budget used · ${fmt(expenses)} spent of ${fmt(totalBudget)}`}
              hasArrow
              placement="top"
            >
              <Box h="10px" borderRadius="full" overflow="hidden" bg={progressBg} cursor="default" position="relative">
                <Box
                  h="100%"
                  w={`${budgetUsedPct}%`}
                  bg={budgetBarColor}
                  transition="width 0.4s ease-out"
                  borderRadius="full"
                />
                {/* Time marker showing how far through the period we are */}
                <Box
                  position="absolute"
                  top={0}
                  bottom={0}
                  left={`${timePct}%`}
                  w="2px"
                  bg={useColorModeValue('gray.400', 'gray.500')}
                  opacity={0.6}
                />
              </Box>
            </Tooltip>
            <HStack justify="space-between" align="center">
              <Text fontSize="xs" fontWeight="semibold" color={budgetRemaining >= 0 ? 'blue.500' : 'red.500'}>
                {budgetRemaining >= 0
                  ? <>{fmt(budgetRemaining)} remaining</>
                  : <>Over budget by {fmt(budgetRemaining)}</>
                }
              </Text>
              <HStack spacing={3}>
                {dailyBudget > 0 && selectedPeriod !== 'today' && (
                  <Tooltip label="How much you can spend per day to stay within budget" hasArrow>
                    <Text fontSize="xs" color={mutedText} cursor="default">
                      {fmt(dailyBudget)}/day to stay on track
                    </Text>
                  </Tooltip>
                )}
                {avgDailySpend > 0 && selectedPeriod !== 'today' && (
                  <Tooltip label="Your average daily spending so far this period" hasArrow>
                    <Text fontSize="xs" color={avgDailySpend > dailyBudget && dailyBudget > 0 ? 'red.400' : mutedText} cursor="default">
                      {fmt(avgDailySpend)}/day so far
                    </Text>
                  </Tooltip>
                )}
              </HStack>
            </HStack>
          </VStack>
        ) : (
          <>
            <Tooltip
              label={`Income: ${fmt(income)} (${Math.round(incomePct)}%) · Expenses: ${fmt(expenses)} (${Math.round(100 - incomePct)}%)`}
              hasArrow
              placement="top"
            >
              <Box h="8px" borderRadius="full" overflow="hidden" display="flex" bg={progressBg} cursor="default">
                <Box
                  h="100%"
                  w={`${incomePct}%`}
                  bg="green.400"
                  transition="width 0.4s ease-out"
                />
                <Box
                  h="100%"
                  w={`${100 - incomePct}%`}
                  bg="red.400"
                  transition="width 0.4s ease-out"
                />
              </Box>
            </Tooltip>
            {transactionCount > 0 && (
              <Text fontSize="xs" color={mutedText}>
                No spending goals set —{' '}
                <Text
                  as="a"
                  href="/dashboard"
                  color="purple.400"
                  _hover={{ textDecoration: 'underline' }}
                  cursor="pointer"
                >
                  add budgets to categories
                </Text>
                {' '}to track your limits.
              </Text>
            )}
          </>
        )}
      </VStack>
    </Box>
  );
}
