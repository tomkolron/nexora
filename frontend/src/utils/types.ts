export interface Transaction {
  id: number;
  amount: number;
  source: string;
  details: string | null;
  created_at: string;
  category: string | null;
}

export interface Category {
  id: number;
  name: string;
  monthly_budget: number | null;
  monthly_budget_spent: number;
  color?: string;
}

export interface TransactionsResponse {
  transactions: Transaction[];
  transactions_sum: number;
  previous_transactions_sum?: number;
  change_percentage?: number;
} 

export type userResponse = {
  id: string;
  name: string;
  email: string;
  created_at: string;
  profile_picture: string | null;
  vendor: string | null;
  is_paying: boolean;
}