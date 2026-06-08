import { Box, Text, useColorModeValue, Tabs, TabList, TabPanels, Tab, TabPanel, VStack, HStack } from '@chakra-ui/react';
import { Cell, ResponsiveContainer, BarChart, Bar, XAxis, YAxis, CartesianGrid } from 'recharts';
import { useCategories, useTransactions } from '@/lib/api';
import { useMemo, useState, useEffect } from 'react';
import MoneyText from '../MoneyText';
import { Category as CategoryType, TimePeriod, Transaction } from '@/types';
import Section from '../Section';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faChartLine } from '@fortawesome/free-solid-svg-icons';
import { normalizeBudget } from '@/utils/budget';

type BudgetOverviewProps = {
  currency: string;
  selectedPeriod: TimePeriod;
  selectedCategory?: string; // comma-separated IDs
  accountsFilter?: string[];
};

type Category = CategoryType & { color?: string };

export default function BudgetOverview({ currency, selectedPeriod, selectedCategory, accountsFilter }: BudgetOverviewProps) {
  const { data: transactionsData } = useTransactions("month", selectedCategory, undefined, accountsFilter);
  const { categories } = useCategories();
  const [activeTab, setActiveTab] = useState(0);
  const [selectedBarIndex, setSelectedBarIndex] = useState<number | null>(null);
  
  const bg = useColorModeValue('white', 'gray.800');
  const textColor = useColorModeValue('#2D3748', '#E2E8F0');

  const { expensesData, incomeData } = useMemo(() => {
    if (!transactionsData?.transactions || !categories) {
      return { expensesData: [], incomeData: [] };
    }

    const transactions = transactionsData.transactions as Transaction[];
    const typedCategories = categories as Category[];

    // Group transactions by category and separate expenses from income
    const categoryTotals = new Map<string, { expenses: number; income: number; color?: string }>();
    let uncategorizedExpenses = 0;
    let uncategorizedIncome = 0;

    transactions.forEach(transaction => {
      const amount = transaction.amount;
      const categoryName = transaction.category;
      
      if (categoryName) {
        const current = categoryTotals.get(categoryName) || { expenses: 0, income: 0 };
        const category = typedCategories.find(cat => cat.name === categoryName);
        
        if (amount < 0) {
          current.expenses -= amount;
        } else {
          current.income += amount;
        }
        
        if (category?.color) {
          current.color = category.color;
        }
        
        categoryTotals.set(categoryName, current);
      } else {
        if (amount < 0) {
          uncategorizedExpenses -= amount;
        } else {
          uncategorizedIncome += amount;
        }
      }
    });

    // Convert to array format for Recharts with budget information
    const expensesData = Array.from(categoryTotals.entries())
      .filter(([, values]) => values.expenses > 0)
      .map(([name, values]) => {
        const category = typedCategories.find(cat => cat.name === name);
        // Use budget_amount if available, fallback to monthly_budget
        const rawBudget = category?.budget_amount || category?.monthly_budget;
        const budgetPeriod = category?.budget_period || 'month';
        
        // Determine target period for budget normalization
        let targetPeriod: 'day' | 'week' | 'month' | 'year' = 'month';
        if (selectedPeriod === 'today') targetPeriod = 'day';
        else if (selectedPeriod === 'week') targetPeriod = 'week';
        else if (selectedPeriod === 'month') targetPeriod = 'month';
        else if (selectedPeriod === 'year') targetPeriod = 'year';

        const budget = rawBudget ? Math.abs(normalizeBudget(rawBudget, budgetPeriod, targetPeriod)) : 0;

        return {
          name,
          value: values.expenses,
          budget,
          isExpense: true,
          color: values.color,
          isOverBudget: budget > 0 && values.expenses > budget
        };
      })
      .sort((a, b) => b.value - a.value);

    const incomeData = Array.from(categoryTotals.entries())
      .filter(([, values]) => values.income > 0)
      .map(([name, values]) => {
        const category = typedCategories.find(cat => cat.name === name);
        // Use budget_amount if available, fallback to monthly_budget
        const rawBudget = category?.budget_amount || category?.monthly_budget;
        const budgetPeriod = category?.budget_period || 'month';
        
        // Determine target period for budget normalization
        let targetPeriod: 'day' | 'week' | 'month' | 'year' = 'month';
        if (selectedPeriod === 'today') targetPeriod = 'day';
        else if (selectedPeriod === 'week') targetPeriod = 'week';
        else if (selectedPeriod === 'month') targetPeriod = 'month';
        else if (selectedPeriod === 'year') targetPeriod = 'year';

        const budget = rawBudget ? Math.abs(normalizeBudget(rawBudget, budgetPeriod, targetPeriod)) : 0;

        return {
          name,
          value: values.income,
          budget,
          isExpense: false,
          color: values.color,
          isOverBudget: budget > 0 && values.income > budget
        };
      })
      .sort((a, b) => b.value - a.value);

    return { expensesData, incomeData };
  }, [transactionsData, categories, currency]);

  // Auto-select the largest category when data changes
  useEffect(() => {
    const currentData = activeTab === 0 ? expensesData : incomeData;
    if (currentData && currentData.length > 0) {
      setSelectedBarIndex(0); // Select the first (largest) category
    } else {
      setSelectedBarIndex(null);
    }
  }, [expensesData, incomeData, activeTab]);

  const COLORS = [
    '#FF6384', '#36A2EB', '#FFCE56', '#4BC0C0', '#9966FF', '#FF9F40',
    '#E57373', '#81C784', '#64B5F6', '#FFD54F', '#BA68C8', '#4DD0E1'
  ];

  // All useColorModeValue calls must live at the component top level (Rules of Hooks).
  const chartBg = useColorModeValue('white', 'gray.800');
  const chartBorderColor = useColorModeValue('gray.200', 'gray.700');
  const emptyBoxBorderColor = useColorModeValue('gray.200', 'gray.700');
  const emptyIconBg = useColorModeValue('purple.50', 'purple.900');
  const emptyIconColor = useColorModeValue('purple.500', 'purple.300');
  const emptyTextColor = useColorModeValue('gray.500', 'gray.400');
  const activeBarStroke = useColorModeValue('#FFFFFF', '#1A202C');
  const selectedCellStroke = useColorModeValue('#000000', '#FFFFFF');
  const selectedBorderColor = useColorModeValue('purple.500', 'purple.400');
  const selectedBoxBorderColor = useColorModeValue('gray.200', 'gray.700');
  const outerBoxBorderColor = useColorModeValue('gray.200', 'gray.700');
  const tabSelectedBg = useColorModeValue('purple.500', 'purple.400');

  const chartContainerProps = {
    w: "100%",
    h: "300px",
    bg: chartBg,
    borderRadius: 'lg',
    p: 4,
    border: '1px solid',
    borderColor: chartBorderColor,
  };

  const adjustColorBrightness = (color: string, percent: number) => {
    const num = parseInt(color.replace("#", ""), 16);
    const amt = Math.round(2.55 * percent);
    const R = (num >> 16) + amt;
    const G = (num >> 8 & 0x00FF) + amt;
    const B = (num & 0x0000FF) + amt;
    return "#" + (0x1000000 + (R < 255 ? R < 1 ? 0 : R : 255) * 0x10000 +
      (G < 255 ? G < 1 ? 0 : G : 255) * 0x100 +
      (B < 255 ? B < 1 ? 0 : B : 255)).toString(16).slice(1);
  };

  const renderBarChart = (data: { name: string; value: number; budget: number; isExpense: boolean; color?: string; isOverBudget?: boolean | 0 }[], isExpenseChart: boolean) => {
    if (!data || data.length === 0) {
      return (
        <Box p={8} bg={bg} borderRadius="lg" boxShadow="sm" borderWidth="1px" borderColor={emptyBoxBorderColor} textAlign="center">
          <VStack spacing={4}>
            <Box p={3} borderRadius="full" bg={emptyIconBg} color={emptyIconColor}>
              <FontAwesomeIcon icon={faChartLine} size="lg" />
            </Box>
            <VStack spacing={2}>
              <Text fontSize="md" fontWeight="semibold" color={textColor}>
                {isExpenseChart ? 'No spending data' : 'No income data'}
              </Text>
              <Text fontSize="sm" color={emptyTextColor} maxW="300px">
                {isExpenseChart
                  ? "No spending transactions found for this period. Add some transactions to see your spending breakdown."
                  : "No income transactions found for this period. Add some income to see your earnings breakdown."
                }
              </Text>
            </VStack>
          </VStack>
        </Box>
      );
    }

    const sorted = [...data].sort((a, b) => b.value - a.value);
    const barSize = 28;
    const barGapPercent = 95;
    const total = sorted.reduce((sum, d) => sum + d.value, 0);

    return (
      <VStack spacing={3}>
        <Box {...chartContainerProps}>
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={sorted} layout="vertical" barCategoryGap={`${barGapPercent}px`} barSize={barSize} margin={{ top: 10, right: 20, bottom: 10, left: 8 }}>
              <XAxis type="number" tick={{ fill: textColor, fontSize: 14, fontWeight: 600 }} tickFormatter={(v: number) => `${activeTab === 0 ? '-' : ''}${currency}${Math.round(v).toLocaleString()}`} axisLine={false} tickLine={false} />
              <YAxis type="category" dataKey="name" tick={{ fill: textColor, fontSize: 14, fontWeight: 600 }} width={180} interval={0} axisLine={false} tickLine={false} />
              <Bar dataKey="value" radius={[0, 10, 10, 0]} activeBar={{ fillOpacity: 1, stroke: activeBarStroke, strokeWidth: 2 }}>
                {sorted.map((entry, index) => {
                  const baseFill = entry.color || COLORS[index % COLORS.length];
                  const isSelected = selectedBarIndex === index;
                  const fill = isSelected ? adjustColorBrightness(baseFill, 18) : baseFill;
                  return (
                    <Cell 
                      key={`cell-${index}`} 
                      fill={fill}
                      onClick={() => {
                        setSelectedBarIndex(isSelected ? null : index);
                      }}
                      cursor="pointer"
                      style={{
                        stroke: isSelected ? selectedCellStroke : 'none',
                        strokeWidth: isSelected ? 3 : 0,
                        strokeOpacity: isSelected ? 1 : 0
                      }}
                    />
                  );
                })}
              </Bar>
            </BarChart>
          </ResponsiveContainer>
        </Box>
        
        {/* Info Display */}
        {selectedBarIndex !== null && selectedBarIndex < sorted.length && (
          <Box 
            bg={bg} 
            p={4} 
            borderRadius="md" 
            border="2px solid" 
            borderColor={selectedBorderColor}
            textAlign="center"
            w="full"
            maxW="300px"
            boxShadow="md"
          >
            <Text fontSize="sm" fontWeight="bold" color={textColor} mb={2}>
              {sorted[selectedBarIndex].name}
            </Text>
            <HStack spacing={2} align="stretch" h="full">
              <VStack spacing={4}>
                <HStack spacing={2} align="center">
                <Text fontSize="sm" color={textColor} opacity={0.8}>Spent:</Text>
                <Text fontSize="lg" fontWeight="bold" color={sorted[selectedBarIndex].isOverBudget ? "red.500" : textColor}>
                  <MoneyText 
                    amount={isExpenseChart ? -sorted[selectedBarIndex].value : sorted[selectedBarIndex].value} 
                    symbol={currency} 
                  />
                </Text>
                </HStack>
              {sorted[selectedBarIndex].budget > 0 && (
                <HStack spacing={2} align="center">
                  <Text fontSize="sm" color={textColor} opacity={0.8}>Budget:</Text>
                  <Text fontSize="md" fontWeight="semibold" color="red.500">
                    <MoneyText 
                      amount={-sorted[selectedBarIndex].budget} 
                      symbol={currency} 
                    />
                  </Text>
                </HStack>
              )}
              </VStack>
              {sorted[selectedBarIndex].isOverBudget && (
                <VStack spacing={4} align="center" height="full" justifyItems="center">
                    <Text fontSize="sm" color="red.500" fontWeight="semibold">
                      Over by:
                  </Text>
                  <MoneyText amount={-(sorted[selectedBarIndex].value - sorted[selectedBarIndex].budget)} symbol={currency}/>
                </VStack>
              )}
              <Text fontSize="sm" ml={4} color={textColor} opacity={0.8}>
                {total ? Math.round((sorted[selectedBarIndex].value / total) * 100) : 0}% of total
              </Text>
              </HStack>
          </Box>
        )}
    </VStack>
  );
  };

  return (
    <Section label="Budget Overview">
      <Box p={{ base: 3, md: 6 }} bg={bg} borderRadius="lg" boxShadow="sm" borderWidth="1px" borderColor={outerBoxBorderColor} w="100%" overflow="hidden">
        <Tabs onChange={setActiveTab} index={activeTab} variant="soft-rounded">
          <TabList>
            <Tab _selected={{ bg: tabSelectedBg, color: 'white' }}>Spending</Tab>
            <Tab _selected={{ bg: tabSelectedBg, color: 'white' }}>Income</Tab>
          </TabList>
          <TabPanels>
            <TabPanel px={0}>
              {renderBarChart(expensesData, true)}
            </TabPanel>
            <TabPanel px={0}>
              {renderBarChart(incomeData, false)}
            </TabPanel>
          </TabPanels>
        </Tabs>
      </Box>
    </Section>
  );
}