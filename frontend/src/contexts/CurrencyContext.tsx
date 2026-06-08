'use client';

import { api, useGetUser } from '@/lib/api';
import { createContext, useState, ReactNode } from 'react';
import { mutate } from 'swr/_internal';

export type Currency = {
  symbol: string;
  name: string;
  code: string;
  locale: string;
}

type CurrencyContextType = {
  selectedCurrency: Currency;
  setSelectedCurrency: (currency: Currency) => void;
  currencies: Currency[];
}

const currencies: Currency[] = [
  {
    symbol: '$',
    name: 'USD ($)',
    code: 'USD',
    locale: 'en-US'
  },
  {
    symbol: '€',
    name: 'EUR (€)',
    code: 'EUR',
    locale: 'de-DE'
  },
  {
    symbol: '£',
    name: 'GBP (£)',
    code: 'GBP',
    locale: 'en-GB'
  },
  {
    symbol: '₪',
    name: 'ILS (₪)',
    code: 'ILS',
    locale: 'he-IL'
  },
  {
    symbol: '¥',
    name: 'JPY (¥)',
    code: 'JPY',
    locale: 'ja-JP'
  }
];

const CurrencyContext = createContext<CurrencyContextType | undefined>(undefined);

export function CurrencyProvider({ children }: { children: ReactNode }) {
  const [selectedCurrency, setSelectedCurrency] = useState<Currency>(() => {
    if (typeof window !== 'undefined') {
      const savedCurrency = localStorage.getItem('currency');
      if (savedCurrency) {
        return JSON.parse(savedCurrency);
      }
    }
    return currencies[0]; // Default to USD
  });

  const handleCurrencyChange = (currency: Currency) => {
    setSelectedCurrency(currency);
    localStorage.setItem('currency', JSON.stringify(currency));
  };

  return (
    <CurrencyContext.Provider 
      value={{ 
        selectedCurrency, 
        setSelectedCurrency: handleCurrencyChange,
        currencies 
      }}
    >
      {children}
    </CurrencyContext.Provider>
  );
}


export function useCurrency() {
  const user = useGetUser();
  const updateCurrency = async (currency: string) => {
    await api.put('/users', {currency: currency});
    await mutate((key) => typeof key === 'string' && key.startsWith('/users/me'));
  }
  if (user.data?.currency) {
    return {selectedCurrency: user.data.currency, updateCurrency, currencies};
  }
  return {selectedCurrency: '$', updateCurrency, currencies};
} 