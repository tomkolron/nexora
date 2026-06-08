export type TransactionResponse = {
  transactions: Transaction[];
  transactions_sum: number;
  previous_transactions_sum?: number;
  two_weeks_ago_sum?: number;
  three_weeks_ago_sum?: number;
  change_percentage?: number;
}

export type Transaction = {
  id: string;
  amount: number;
  source: string;
  details?: string;
  category_id?: string;
  category?: string;
  account?: string | null;
  account_color?: string | null;
  created_at: string;
  timestamp?: string;
  splits?: TransactionSplit[];
}

export type UpdateTransactionRequest = {
  transaction: {
    id?: string;
    amount: number;
    source: string;
    details?: string;
    category_id?: string;
    timestamp?: string;
  }
  splits: SplitRequest[];
}

export type TransactionSplit = {
  id?: string;
  payer_name: string;
  amount: number;
  category_id?: string;
}

export type SplitRequest = {
  id?: string;
  payer_name: string;
  amount: number;
  category_id?: string;
}

export type TransactionData = {
  id?: string;
  amount: number;
  source: string;
  details?: string;
  category_id?: string | null;
  category?: string;
  timestamp?: string;
  account_id?: string | null;
  splits?: {
    payer_name: string;
    amount: number;
    category_id?: string;
  }[];
}

export type CategoryRegexRule = {
  id: string;
  category_id: string;
  pattern: string;
  match_field: 'source' | 'details' | 'combined' | string;
  priority: number;
  enabled: boolean;
  source: 'manual' | 'ai' | string;
  created_at: string;
};

export type Category = {
  id: string;
  name: string;
  monthly_budget?: number; // kept for backward compatibility
  budget_amount?: number;
  budget_period?: 'week' | 'month' | 'year';
  monthly_budget_spent?: number;
  color?: string;
  is_suggestion?: boolean;
}

export type CategoryData = {
  id?: string;
  name?: string;
  monthly_budget?: number | null; // kept for backward compatibility
  budget_amount?: number | null;
  budget_period?: 'week' | 'month' | 'year';
  color?: string;
}

// UI period type
export type TimePeriod = 'today' | 'week' | 'month' | 'year' | `${string}:${string}`;

// API period type (used internally)
export type ApiTimePeriod = 'day' | 'week' | 'month' | 'year' | `${string}:${string}`;

// Type guard to check if a string is a valid TimePeriod
export function isValidTimePeriod(period: string): period is TimePeriod {
  return ['today', 'week', 'month', 'year'].includes(period) || period.includes(':');
}

export type CsvParseProfile = {
  id: string;
  user_id: string;
  profile_name: string;
  header_row: number;
  income_amount_column?: string;
  spending_amount_column?: string;
  source_column: string;
  details_column?: string;
  category_column?: string;
  date_column?: string;
  account_id?: number | null;
} 

export type ParsedTransaction = {
  amount: number;
  source: string;
  details?: string;
  category?: string;
  date?: string;
  account_id?: number | null;
}

export type ParsedData = {
  transactions: ParsedTransaction[];
  categories: {name: string, color?: string}[];
}

export type BankApiIntegration = {
  id: string;
  bank_type: string;
  name: string;
  account: string;
  password: string;
  created_at: string;
  updated_at: string;
  user_id: string;
  account_id?: string | null;
  last_sync_at?: string | null;
  is_syncing: boolean;
  integration_type: string;
  plaid_institution_id?: string | null;
}

export type BankApiIntegrationData = {
  id?: string;
  bank_type: string;
  name: string;
  account: string;
  password: string;
  account_id?: string | null;
}

// Admin User Variations (feature flags)
export type AdminUserVariation = {
  id: string;
  key: string;
  description?: string | null;
  roles?: string | null;
  user_ids?: string | null;
  rollout_percentage?: number | null;
  created_at: string;
  updated_at: string;
}

export type NewAdminUserVariation = {
  key: UserVariationKey | string;
  description?: string | null;
  user_ids?: string[] | null;
  roles?: string[] | null;
  rollout_percentage?: number | null;
}

export type UpdateAdminUserVariation = {
  id: string;
  description?: string | null;
  roles?: string[] | null;
  user_ids?: string[] | null;
  rollout_percentage?: number | null;
}


// User Variations (feature flags)
export enum UserVariationKey {
  PLAID_INTEGRATION = 'PlaidIntegration',
}

export type UserVariation = {
  key: UserVariationKey;
  value: string;
}

export type AnonymousUserVariationResponse = {
  variations: UserVariation[];
  generated_id: string;
}