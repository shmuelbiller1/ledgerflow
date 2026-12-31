import type { ChartAccount } from '../../../types';
import { resolveAccountRole } from '../../../lib/accountUtils';

const BOUGHT = new Set(['expense', 'cost_of_goods', 'asset']);

/**
 * The accounts a bill's line may be for: costs and things bought. Bank, cash and what customers owe are assets too,
 * but nobody buys them, and an archived account is out of use. `kept` are accounts a saved bill already names: they stay.
 */
export function billAccounts(accounts: readonly ChartAccount[], kept: readonly (string | undefined)[] = []): ChartAccount[] {
  return accounts.filter(account => {
    if (!account) return false;
    if (kept.includes(account.id)) return true;
    const role = resolveAccountRole(account);
    return BOUGHT.has(account.type) && !account.isArchived && role !== 'cash' && role !== 'ar';
  });
}
