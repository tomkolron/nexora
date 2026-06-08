import { Box, useBreakpointValue, useColorModeValue } from '@chakra-ui/react';
import MoneyText from '../MoneyText';
import { Transaction } from '@/types';

type CashFlowSummaryProps = {
  transactions: Transaction[];
  currency: string;
};

export default function CashFlowSummary({ transactions, currency }: CashFlowSummaryProps) {
  const earnings = transactions.filter(tx => tx.amount > 0).reduce((sum, tx) => sum + tx.amount, 0);
  const spendings = transactions.filter(tx => tx.amount < 0).reduce((sum, tx) => sum + tx.amount, 0);
  const net = earnings + spendings;
  const isDesktop = useBreakpointValue({ base: false, lg: true });

  return (
    <Box
      w="100%"
      bg={useColorModeValue('white', 'gray.800')}
      p={3}
      borderRadius="xl"
      boxShadow="sm"
      border="1px solid"
      borderColor={useColorModeValue('gray.200', 'gray.600')}
      display="flex"
      alignItems="center"
      justifyContent="space-between"
      gap={4}
    >
      <Box display="flex" alignItems="center" gap={1}>
        <Box as="span" fontWeight="bold" color="green.500" fontSize={isDesktop ? 'lg' : 'sm'} display="flex" alignItems="center">
          <span style={{marginRight: 4}}>+</span>
          <MoneyText amount={earnings} symbol={currency} />
        </Box>
      </Box>
      <Box display="flex" alignItems="center" gap={1}>
        <Box as="span" fontWeight="bold" color="red.500" fontSize={isDesktop ? 'lg' : 'sm'} display="flex" alignItems="center">
          <span style={{marginRight: 4}}>-</span>
          <MoneyText amount={spendings} symbol={currency} />
        </Box>
      </Box>
      <Box display="flex" alignItems="center" gap={1}>
        <Box as="span" fontWeight="extrabold" color={net >= 0 ? 'green.600' : 'red.600'} fontSize={isDesktop ? 'lg' : 'sm'} display="flex" alignItems="center">
          {net < 0 ? <span style={{marginRight: 4}}>-</span> : ''}
          <MoneyText amount={net} symbol={currency} />
        </Box>
      </Box>
    </Box>
  );
} 