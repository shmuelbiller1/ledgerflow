import type { Transaction } from '../types';
import { isPostable } from './txFilters';

/**
 * QT1 (#1337, PR-017): how many journal entries this book has recorded this UTC month — the figure the
 * server's API quota meters (manual journals, excluding document postings and the other automated
 * entries). The browser uses it only as a hint before saving; the server is the authority.
 *
 * `createdAt` is what the server writes when it saves an entry, so it is the same clock the quota windows
 * on. A forecast row is not a ledger entry, and a draft has not been posted: neither counts.
 */
export function countMonthJournals(transactions: readonly Transaction[], now: Date = new Date()): number {
  const month = now.toISOString().slice(0, 7);
  return transactions.filter(tx =>
    tx.type !== 'forecast' && isPostable(tx) && String(tx.createdAt || '').slice(0, 7) === month).length;
}
