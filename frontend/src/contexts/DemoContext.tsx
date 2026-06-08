'use client';

import React, { createContext, useContext } from 'react';

// Demo data
const demoTransactions = [
  { 
    id: '1', 
    description: 'Coffee Shop', 
    amount: -4.50, 
    category: 'Food & Dining', 
    date: '2024-01-15',
    account_name: 'Checking Account',
    created_at: '2024-01-15T10:30:00Z',
    source: 'Starbucks'
  },
  { 
    id: '2', 
    description: 'Grocery Store', 
    amount: -85.32, 
    category: 'Groceries', 
    date: '2024-01-14',
    account_name: 'Checking Account',
    created_at: '2024-01-14T15:45:00Z',
    source: 'Whole Foods'
  },
  { 
    id: '3', 
    description: 'Salary', 
    amount: 3500.00, 
    category: 'Income', 
    date: '2024-01-01',
    account_name: 'Checking Account',
    created_at: '2024-01-01T09:00:00Z',
    source: 'Tech Corp Inc'
  },
  { 
    id: '4', 
    description: 'Gas Station', 
    amount: -45.20, 
    category: 'Transportation', 
    date: '2024-01-13',
    account_name: 'Credit Card',
    created_at: '2024-01-13T08:15:00Z',
    source: 'Shell'
  },
  { 
    id: '5', 
    description: 'Netflix Subscription', 
    amount: -15.99, 
    category: 'Entertainment', 
    date: '2024-01-12',
    account_name: 'Credit Card',
    created_at: '2024-01-12T12:00:00Z',
    source: 'Netflix'
  },
  { 
    id: '6', 
    description: 'Restaurant', 
    amount: -32.50, 
    category: 'Food & Dining', 
    date: '2024-01-11',
    account_name: 'Credit Card',
    created_at: '2024-01-11T19:30:00Z',
    source: 'Olive Garden'
  },
  { 
    id: '7', 
    description: 'Uber Ride', 
    amount: -12.75, 
    category: 'Transportation', 
    date: '2024-01-10',
    account_name: 'Credit Card',
    created_at: '2024-01-10T14:20:00Z',
    source: 'Uber'
  },
  { 
    id: '8', 
    description: 'Amazon Purchase', 
    amount: -67.89, 
    category: 'Shopping', 
    date: '2024-01-09',
    account_name: 'Credit Card',
    created_at: '2024-01-09T16:45:00Z',
    source: 'Amazon'
  }
];

const demoCategories = [
  { 
    id: '1', 
    name: 'Food & Dining', 
    monthly_budget: -300, 
    color: '#FF6B6B',
    is_suggestion: false
  },
  { 
    id: '2', 
    name: 'Groceries', 
    monthly_budget: -400, 
    color: '#4ECDC4',
    is_suggestion: false
  },
  { 
    id: '3', 
    name: 'Transportation', 
    monthly_budget: -200, 
    color: '#45B7D1',
    is_suggestion: false
  },
  { 
    id: '4', 
    name: 'Entertainment', 
    monthly_budget: -100, 
    color: '#96CEB4',
    is_suggestion: false
  },
  { 
    id: '5', 
    name: 'Shopping', 
    monthly_budget: -150, 
    color: '#FFEAA7',
    is_suggestion: false
  },
  { 
    id: '6', 
    name: 'Income', 
    monthly_budget: 3500, 
    color: '#DDA0DD',
    is_suggestion: false
  }
];

const demoAccounts = [
  { id: '1', name: 'Checking Account', color: '#3B82F6', balance: 2500.00 },
  { id: '2', name: 'Credit Card', color: '#EF4444', balance: -450.00 },
  { id: '3', name: 'Savings Account', color: '#10B981', balance: 5000.00 }
];

const demoBankIntegrations = [
  { id: '1', name: 'Chase Bank', status: 'connected', last_sync: '2024-01-15T10:30:00Z' }
];

// Mock API responses
const mockTransactionResponse = {
  transactions: demoTransactions,
  transactions_sum: -267.15,
  previous_transactions_sum: -180.50,
  change_percentage: 48.0
};

interface DemoContextType {
  transactions: any[];
  categories: any[];
  accounts: any[];
  bankIntegrations: any[];
  transactionResponse: any;
  isDemoMode: boolean;
}

const DemoContext = createContext<DemoContextType>({
  transactions: [],
  categories: [],
  accounts: [],
  bankIntegrations: [],
  transactionResponse: null,
  isDemoMode: false
});

export const useDemo = () => {
  const context = useContext(DemoContext);
  if (!context) {
    throw new Error('useDemo must be used within a DemoProvider');
  }
  return context;
};

export const DemoProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const value = {
    transactions: demoTransactions,
    categories: demoCategories,
    accounts: demoAccounts,
    bankIntegrations: demoBankIntegrations,
    transactionResponse: mockTransactionResponse,
    isDemoMode: true
  };

  return (
    <DemoContext.Provider value={value}>
      {children}
    </DemoContext.Provider>
  );
};
