import type { ChartAccount } from '../types';
import { resolveAccountRole } from './accountUtils';
import { chosenKind } from '../areas/accounting/domain/accountKind';

/**
 * Whether an account is a cost of what was sold, above gross profit. The one rule for every profit and loss: by its type,
 * its category or its role, and an expense also by its name ("Cost of Goods Sold" typed as an ordinary expense). Only an
 * expense: an asset with "cogs" in its name stays on the balance sheet.
 */
export function isCostOfGoods(account: Pick<ChartAccount, 'type' | 'category' | 'role' | 'name' | 'subtype'>): boolean {
  // said to be an ordinary running cost, it is one, whatever its category (CE-01)
  if (chosenKind(account) === 'operating_expense') return false;
  if ((account.type as string) === 'cost_of_goods' || account.category === 'COGS' || account.category === 'Direct Costs' || account.role === 'cogs') return true;
  return account.type === 'expense' && resolveAccountRole(account as ChartAccount) === 'cogs';
}
