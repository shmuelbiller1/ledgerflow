/**
 * QT1 (#1337, FINDINGS PR-017): the marker the server stamps on the journal entries its API quota meters.
 *
 * `journal.create`, `POST /transactions`, `POST /transactions/batch-create` and the sandbox steps that replay
 * them save an entry with `metadata.entryClass = 'manual'`. Document postings (invoices, bills, payments,
 * credit notes) and the other automated runs never carry it, so the quota counts what it refuses instead of
 * counting every ledger row — and it decides that by a value the server wrote, never by a missing field.
 *
 * This module is the one place the key and its value are defined; the server's meter, the save paths, the
 * edit guard and the browser's pre-save hint all read it from here, so they cannot drift apart.
 */
export const MANUAL_JOURNAL_METADATA_KEY = 'entryClass';
export const MANUAL_JOURNAL_ENTRY_CLASS = 'manual';

/** True when this entry was saved by a gated journal-create path (the entries the quota counts). */
export function isManualJournal(entry: object | null | undefined): boolean {
  const metadata = (entry as { metadata?: Record<string, unknown> } | null | undefined)?.metadata;
  return metadata?.[MANUAL_JOURNAL_METADATA_KEY] === MANUAL_JOURNAL_ENTRY_CLASS;
}
