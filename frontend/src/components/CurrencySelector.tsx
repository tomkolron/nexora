'use client';

import { useCurrency } from '@/contexts/CurrencyContext';
import { Select } from '@chakra-ui/react';

export default function CurrencySelector({ setCurrency }: { setCurrency: (currency: string) => void }) {
  const { selectedCurrency, updateCurrency, currencies } = useCurrency();

  return (
    <Select
      value={selectedCurrency}
      onChange={(e) => {
        const currency = currencies.find(c => c.symbol === e.target.value);
        if (currency) {
          updateCurrency(currency.symbol);
          setCurrency(currency.symbol);
        }
      }}
      size="sm"
      width="auto"
      variant="filled"
    >
      {currencies.map((currency) => (
        <option key={currency.symbol} value={currency.symbol}>
          {currency.symbol} - {currency.name}
        </option>
      ))}
    </Select>
  );
} 