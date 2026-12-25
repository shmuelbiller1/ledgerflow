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

const NO_ASSETS: ReadonlySet<string> = new Set();

/**
 * An account a supplier's credit may lower: an expense, a cost of goods (HARD-10), or an asset account the
 * credited bill used (SF-11). The posting asks the same.
 */
export const isVendorCreditAccount = (a: { id?: string; type?: string; category?: string }, billAssetIds: ReadonlySet<string> = NO_ASSETS): boolean =>
  a.type === 'expense' || a.type === 'cost_of_goods' || a.category === 'Expense' || a.category === 'COGS'
  || (a.type === 'asset' && Boolean(a.id) && billAssetIds.has(a.id!));
