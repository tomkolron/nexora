import { TimePeriod } from '@/types';

export function timePeriodToBudgetPeriod(period: TimePeriod): 'day' | 'week' | 'month' | 'year' {
  if (period === 'today') return 'day';
  if (period === 'week') return 'week';
  if (period === 'year') return 'year';
  return 'month';
}

export function normalizeBudget(amount: number, fromPeriod: 'week' | 'month' | 'year', toPeriod: 'day' | 'week' | 'month' | 'year'): number {
  if (fromPeriod === toPeriod) return amount;

  // Convert to yearly first
  let yearlyAmount = amount;
  switch (fromPeriod) {
    case 'week':
      yearlyAmount = amount * 52;
      break;
    case 'month':
      yearlyAmount = amount * 12;
      break;
    case 'year':
      yearlyAmount = amount;
      break;
  }

  // Convert to target period
  switch (toPeriod) {
    case 'day':
      return yearlyAmount / 365;
    case 'week':
      return yearlyAmount / 52;
    case 'month':
      return yearlyAmount / 12;
    case 'year':
      return yearlyAmount;
  }
}
