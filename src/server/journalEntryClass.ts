/**
 * QT1 (#1337, PR-017): which ledger entries the "API transaction quota" is about.
 *
 * The quota (`apiQuotaMonthlyLimitCents`) is enforced on the paths that save a journal entry from an API
 * request: `journal.create` (and the sandbox steps that resolve to it), `POST /transactions` and
 * `POST /transactions/batch-create`. Document postings (invoices, bills, credit notes, vendor credits,
 * payments) and the other automation (cost of goods sold, depreciation, payroll imports, opening
 * balances) are written by their own server paths and are not gated by it.
 *
 * So the quota counts exactly those saved entries, and it must not guess their identity from the absence
 * of a source key: "no `metadata.invoiceId`" is true of every automated entry too, and the Postgres
 * Firestore layer's `== null` does not match absent jsonb keys. Each gated save therefore stamps the
 * marker below on the entry it writes, and the quota counts this month's marked entries.
 */
import { isManualJournal, MANUAL_JOURNAL_ENTRY_CLASS, MANUAL_JOURNAL_METADATA_KEY } from '../lib/manualJournalMarker';

export { MANUAL_JOURNAL_ENTRY_CLASS, MANUAL_JOURNAL_METADATA_KEY, isManualJournal };

/** The entry as it is saved by a gated journal-create path: the marker is the server's, never the client's. */
export function asManualJournal<T extends object>(entry: T): T & { metadata: Record<string, unknown> } {
  const metadata = (entry as { metadata?: Record<string, unknown> }).metadata;
  return { ...entry, metadata: { ...(metadata || {}), [MANUAL_JOURNAL_METADATA_KEY]: MANUAL_JOURNAL_ENTRY_CLASS } };
}

/**
 * The entry an edit saves, with a stored marker kept: `journal.edit` writes `metadata` as one whole field,
 * so an edit that sends its own metadata would otherwise erase the marker and quietly drop the entry out of
 * the quota. Like the marker on create, this is the server's to keep — the client cannot un-mark an entry.
 */
export function keepManualJournalMarker<T extends object>(current: object | null | undefined, next: T): T {
  // one field of the metadata at a time: the marker is neither set nor cleared that way
  const path = `metadata.${MANUAL_JOURNAL_METADATA_KEY}`;
  if (Object.keys(next).some(key => key === path || key.startsWith(`${path}.`))) next = Object.fromEntries(Object.entries(next).filter(([key]) => key !== path && !key.startsWith(`${path}.`))) as T;
  if (!isManualJournal(current)) return next;
  const metadata = (next as { metadata?: Record<string, unknown> }).metadata;
  if (!metadata || isManualJournal(next)) return next;
  return { ...next, metadata: { ...metadata, [MANUAL_JOURNAL_METADATA_KEY]: MANUAL_JOURNAL_ENTRY_CLASS } };
}
