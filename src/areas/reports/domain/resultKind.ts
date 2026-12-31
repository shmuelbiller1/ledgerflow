import type { ChartAccount, TransactionLine } from '../../../types';
import { isCostOfGoods } from '../../../lib/costOfGoods';
import { isExpenseAccount, isRevenueAccount } from '../../../lib/txFilters';

export type ResultKind = 'income' | 'cost';

/** Income or cost, by the profit and loss's own rule; null for the balance sheet. In a file of its own: the first screen reads it, and nothing else of the projects' results. */
export function resultKind(line: TransactionLine, account: ChartAccount | undefined): ResultKind | null {
  if (account) return isRevenueAccount(account) ? 'income' : isCostOfGoods(account) || isExpenseAccount(account) ? 'cost' : null;
  // an account that is not loaded: only the name kept on the line can tell
  const name = (line.accountName || '').toLowerCase();
  if (/income|revenue|sales/.test(name)) return 'income';
  return /expense|cost|cogs/.test(name) ? 'cost' : null;
}
