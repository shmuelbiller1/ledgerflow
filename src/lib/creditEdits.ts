import { tradeWords } from '../locales/areas/trade-words';
import { isBetweenCompanies, resolveAccountRole } from './accountUtils';
import type { ChartAccount } from '../types';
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

type VendorCreditAccount = Pick<ChartAccount, 'type' | 'category' | 'name' | 'subtype' | 'role'>;
const STATUTORY_ASSET = /\b(?:tax(?:es)?|vat|gst|withh\w*)\b/i;

/**
 * An account a supplier's credit may lower. Expense and cost-of-goods accounts remain the usual
 * choice (HARD-10). A bill can also be for a non-trade asset, such as equipment: its credit must
 * reduce that asset, not an unrelated cost. Cash, receivables, inventory, statutory and
 * intercompany accounts keep their own posting rules and are not offered here.
 */
export const isVendorCreditAccount = (a: VendorCreditAccount): boolean => {
  if (a.type === 'expense' || a.type === 'cost_of_goods' || a.category === 'Expense' || a.category === 'COGS') return true;
  if (a.type !== 'asset' || isBetweenCompanies(a)) return false;
  if (resolveAccountRole(a as ChartAccount) !== 'asset') return false;
  return !STATUTORY_ASSET.test(`${a.category || ''} ${a.name || ''}`);
};
