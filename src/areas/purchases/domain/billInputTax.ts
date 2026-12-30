/**
 * F-11: input tax choices on a vendor bill. One pure rule for the bill form and for posting:
 * which tax account is filled in by default, and what makes the tax choices invalid.
 */
import type { ChartAccount } from '../../../types';
import { isPurchaseTaxAccount } from '../../../lib/accountUtils';

export type BillInputTaxProblem = 'taxAboveTotal' | 'taxAccountNotTax' | 'taxWithoutExpense';

/** The books' input tax account for a new bill: the saved mapping when it is a tax account, else the first tax account. */
export function defaultBillTaxAccount(accounts: readonly ChartAccount[], mappings?: Record<string, string | undefined>): ChartAccount | undefined {
  const usable = accounts.filter(a => !a.isArchived && a.isActive !== false && isPurchaseTaxAccount(a));
  for (const key of ['tax paid', 'input tax', 'tax asset', 'tax', 'tax expense']) {
    const mapped = mappings?.[key] ? usable.find(a => a.id === mappings[key]) : undefined;
    if (mapped) return mapped;
  }
  return usable[0];
}

/**
 * What is wrong with a bill's input tax, or undefined when it is valid. A recoverable tax posts as its
 * own line, so it needs an expense line and, when chosen, a real tax account. The bill total already
 * includes tax, so tax cannot be more than that total.
 */
export function billInputTaxProblem(input: {
  taxCents: number;
  totalCents: number;
  splits?: ReadonlyArray<{ accountId?: string; amountCents?: number }>;
  taxAccountId?: string;
  accounts: readonly ChartAccount[];
}): BillInputTaxProblem | undefined {
  const tax = Math.round(Number(input.taxCents) || 0);
  if (tax <= 0) return undefined;
  if (tax > Math.round(Number(input.totalCents) || 0)) return 'taxAboveTotal';
  const taxAccountId = String(input.taxAccountId || '').trim();
  if (taxAccountId) {
    const account = input.accounts.find(a => a.id === taxAccountId);
    if (!account || !isPurchaseTaxAccount(account)) return 'taxAccountNotTax';
  }
  const hasExpenseLine = (input.splits || []).some(sp => String(sp.accountId || '').trim() && Math.abs(Number(sp.amountCents) || 0) > 0);
  if (!hasExpenseLine) return 'taxWithoutExpense';
  return undefined;
}
