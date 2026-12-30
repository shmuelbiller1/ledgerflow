import type { Transaction } from '../../../types';
import { isPostable, lineAmount } from '../../../lib/txFilters';
import { takenBackEntries } from '../../reports/public';

/** F-8: one entry's shape for duplicate detection: its day and its account-and-amount lines. */
export interface EntryShape {
  id?: string;
  date: string;
  lines: ReadonlyArray<{ accountId: string; amountCents: number }>;
}

/** Lines in the books' currency, sorted so line order does not matter; zero lines are left out. */
function shapeKey(lines: ReadonlyArray<{ accountId: string; amountCents: number }>): string {
  return lines
    .filter(line => line.accountId && Number.isFinite(line.amountCents) && line.amountCents !== 0)
    .map(line => `${line.accountId}:${line.amountCents}`)
    .sort()
    .join('|');
}

const dayOf = (date: unknown) => String(date ?? '').slice(0, 10);

/**
 * Live entries in the books with the same date and the same account-and-amount lines as the draft.
 * Live means postable, not reversed and not taken back. The draft itself (by id, when given) is
 * skipped. An exact match is a warning only: the caller still saves the entry.
 */
export function liveEntriesWithSameShape(
  transactions: readonly Transaction[],
  candidate: EntryShape,
  baseCurrency: string,
): Transaction[] {
  const day = dayOf(candidate.date);
  const key = shapeKey(candidate.lines);
  if (!day || !key) return [];
  const takenBack = takenBackEntries(transactions);
  return transactions.filter(tx => {
    if (tx.id === candidate.id || !isPostable(tx) || takenBack.has(tx.id) || tx.metadata?.isReversal) return false;
    if (dayOf(tx.date) !== day) return false;
    const lines = (tx.lines || []).map(line => ({ accountId: line.accountId, amountCents: lineAmount(line, tx, baseCurrency) }));
    return shapeKey(lines) === key;
  });
}

/** The first live repeated entry to name in the warning, or undefined when none repeats. */
export function findDuplicateEntry(
  transactions: readonly Transaction[],
  candidate: EntryShape,
  baseCurrency: string,
): Transaction | undefined {
  return liveEntriesWithSameShape(transactions, candidate, baseCurrency)[0];
}
