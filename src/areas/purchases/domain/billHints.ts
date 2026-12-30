import type { Bill, ChartAccount } from '../../../types';

/**
 * Step 11: what the books hold for a vendor — the account their latest real bill used. A vendor's
 * newest bill with more than one account names no single usual account, so nothing is filled; a
 * value the workspace no longer holds is not offered either.
 */
const NOT_A_REAL_BILL = new Set(['void', 'draft', 'cancelled', 'canceled', 'rejected']);

export function usualAccountForVendor(
  bills: readonly Bill[],
  vendorId: string,
  accounts: readonly Pick<ChartAccount, 'id' | 'isArchived'>[],
): string | undefined {
  if (!vendorId) return undefined;
  const vendorBills = bills
    .filter(bill => bill.vendorId === vendorId && !NOT_A_REAL_BILL.has(String(bill.status || '').toLowerCase()) && (bill.splits?.length || 0) > 0)
    .sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')) || String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
  for (const bill of vendorBills) {
    const used = [...new Set((bill.splits || []).map(split => split.accountId).filter(Boolean))];
    if (!used.length) continue;
    if (used.length !== 1) return undefined;
    const accountId = used[0];
    return accounts.some(account => account.id === accountId && !account.isArchived) ? accountId : undefined;
  }
  return undefined;
}
