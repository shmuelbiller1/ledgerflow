import type { ChartAccount } from '../types';
import { isUndepositedFundsAccount, resolveAccountRole } from './accountUtils';
import { tradeWords } from '../locales/areas/trade-words';
/**
 * What can change on a credit note or vendor credit from its row (I-22). The number and reason
 * always; the date only while none of it was applied or refunded (moving it would split the
 * credit from its use across periods).
 */
export function creditDateEditable(credit: { status?: string; amountCents: number; remainingCents?: number }): boolean {
  return (credit.status === 'open' || credit.status === 'draft') && (credit.remainingCents ?? credit.amountCents) === credit.amountCents;
}

/** A message when another credit already has this number (numbers must not repeat). */
export function duplicateNumber(credits: { id: string; number?: string }[], id: string, number: string): string | null {
  const wanted = number.trim().toLowerCase();
  if (!wanted) return tradeWords.t('creditEdits.enterNumber');
  return credits.some(c => c.id !== id && (c.number || '').trim().toLowerCase() === wanted) ? tradeWords.t('creditEdits.alreadyUsed', { number: number.trim() }) : null;
}

type BilledLine = { accountId?: string; itemId?: string; landedCost?: boolean };

/** SF-11: the accounts a bill put something on without counting it as stock (goods go back with "sent back", which moves their quantity too). */
export function billedAccounts(lines: readonly BilledLine[] | undefined): ReadonlySet<string> {
  const counted = new Set((lines || []).filter(line => line.itemId || line.landedCost).map(line => line.accountId));
  return new Set((lines || []).map(line => line.accountId).filter((id): id is string => Boolean(id) && !counted.has(id)));
}

/** An account a supplier's credit may lower: an expense, a cost of goods (HARD-10), or an asset the credited bill bought (SF-11). The posting asks the same. */
export const isVendorCreditAccount = (a: ChartAccount, billed?: ReadonlySet<string>): boolean =>
  a.type === 'expense' || (a.type as string) === 'cost_of_goods' || a.category === 'Expense' || a.category === 'COGS'
  || (a.type === 'asset' && Boolean(billed?.has(a.id)) && resolveAccountRole(a) === 'asset' && !isUndepositedFundsAccount(a));
