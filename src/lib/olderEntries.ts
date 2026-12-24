/**
 * The browser holds the newest entries only: at most 20,000, and none of a closed year (L-123 step 4). A screen that must
 * find particular older ones (the entries of a loan, a cheque the bank has not cleared yet, the stock an invoice sold)
 * asks the server for just those: GET /api/v1/balances/older-entries, src/server/services/olderEntries.ts.
 */
import type { Transaction } from '../types';

export const OLDER_ENTRY_KINDS = ['loans', 'intercompany', 'consignment', 'invoice', 'order', 'uncleared'] as const;
export type OlderEntryKind = typeof OLDER_ENTRY_KINDS[number];
/**
 * Which entries: of every loan, between companies, of consigned goods sold for a supplier; of one invoice (its stock and
 * returns), of one sales order (its deliveries and returns), or not cleared yet in one bank account.
 */
export type OlderEntriesAsk = { kind: 'loans' | 'intercompany' | 'consignment' } | { kind: 'invoice' | 'order' | 'uncleared'; id: string };
/** The kinds that name one record. */
export const olderEntriesNeedId = (kind: OlderEntryKind): boolean => kind === 'invoice' || kind === 'order' || kind === 'uncleared';

/** At most this many older entries in one answer, newest first. */
export const OLDER_ENTRIES_LIMIT = 2000;

/** The loaded entries and the older ones; an entry in both is the loaded one, which is live. */
export function withOlderEntries(loaded: Transaction[], older: readonly Transaction[]): Transaction[] {
  if (!older.length) return loaded;
  const have = new Set(loaded.map(t => t.id));
  const missing = older.filter(t => !have.has(t.id));
  return missing.length ? [...loaded, ...missing] : loaded;
}
