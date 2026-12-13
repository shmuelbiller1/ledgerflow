import type { Transaction } from '../types';
import { isManualJournal } from './manualJournalMarker';
import { isPostable } from './txFilters';

/**
 * QT1 (#1337, PR-017): how many journal entries this book has recorded this UTC month — the figure the
 * server's API quota meters. The browser uses it only as a hint before saving; the server is the authority.
 *
 * The test is the same one the server's meter uses, so the hint and the refusal agree:
 *  - the entry carries the server's manual-journal marker (`journal.create` and the other gated paths stamp
 *    it), so an invoice accrual, a payment posting or any other automated entry is not counted, even though
 *    it is a ledger row;
 *  - it was created this month (`createdAt`, the clock the server writes when it saves);
 *  - it is posted, not a draft or a void, and not a forecast row.
 *
 * A workspace that keeps no API quota has no such count to show: the caller only asks when one is set.
 */
export function countMonthJournals(transactions: readonly Transaction[], now: Date = new Date()): number {
  const month = now.toISOString().slice(0, 7);
  return transactions.filter(tx =>
    isManualJournal(tx) && tx.type !== 'forecast' && isPostable(tx) && String(tx.createdAt || '').slice(0, 7) === month).length;
}
