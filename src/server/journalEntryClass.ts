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
export const MANUAL_JOURNAL_METADATA_KEY = 'entryClass';
export const MANUAL_JOURNAL_ENTRY_CLASS = 'manual';

/** The entry as it is saved by a gated journal-create path: the marker is the server's, never the client's. */
export function asManualJournal<T extends object>(entry: T): T & { metadata: Record<string, unknown> } {
  const metadata = (entry as { metadata?: Record<string, unknown> }).metadata;
  return { ...entry, metadata: { ...(metadata || {}), [MANUAL_JOURNAL_METADATA_KEY]: MANUAL_JOURNAL_ENTRY_CLASS } };
}

/** True when this entry was saved by a gated journal-create path (the entries the quota counts). */
export function isManualJournal(entry: object | null | undefined): boolean {
  const metadata = (entry as { metadata?: Record<string, unknown> } | null | undefined)?.metadata;
  return metadata?.[MANUAL_JOURNAL_METADATA_KEY] === MANUAL_JOURNAL_ENTRY_CLASS;
}

/** The first instant of the current UTC month, as the ISO timestamp the stored `createdAt` is written in. */
export function currentMonthStartUtcIso(now = new Date()): string {
  return `${now.toISOString().slice(0, 7)}-01T00:00:00.000Z`;
}

/**
 * The entry an edit saves, with a stored marker kept: `journal.edit` writes `metadata` as one whole field,
 * so an edit that sends its own metadata would otherwise erase the marker and quietly drop the entry out of
 * the quota. Like the marker on create, this is the server's to keep — the client cannot un-mark an entry.
 */
export function keepManualJournalMarker<T extends object>(current: object | null | undefined, next: T): T {
  if (!isManualJournal(current)) return next;
  const metadata = (next as { metadata?: Record<string, unknown> }).metadata;
  if (!metadata || isManualJournal(next)) return next;
  return { ...next, metadata: { ...metadata, [MANUAL_JOURNAL_METADATA_KEY]: MANUAL_JOURNAL_ENTRY_CLASS } };
}
