/**
 * What the reconciliation screen shows from the ledger: entries that still wait for a bank line.
 *
 * Approving a bill, editing a bill or invoice, and voiding a document post a reversal of the
 * earlier posting and, when the document still stands, a new posting. In the waiting list that
 * looked like two separate items to clear. Here they become one item: the posting that stands,
 * with the reversal that took back the old posting. Clearing that item once clears both.
 *
 * Nothing is guessed. A reversal and a new posting are paired only when the reversal names the
 * entry it takes back, both belong to the same document and the same posting kind, and there is
 * exactly one of each. Otherwise they stay apart.
 */
import type { Transaction } from '../../../types';

/** Metadata that names the document a posting belongs to. */
const DOCUMENT_LINKS = ['billId', 'invoiceId', 'creditNoteId', 'vendorCreditId'] as const;

type PostingMeta = {
  type?: unknown;
  reversesTxId?: unknown;
  reversedTransactionId?: unknown;
  isReversal?: unknown;
  [key: string]: unknown;
};

const metaOf = (tx: Transaction): PostingMeta => (tx.metadata || {}) as PostingMeta;

/** The entry this one takes back, or '' when it takes none back. */
export function reversedEntryId(tx: Transaction): string {
  const meta = metaOf(tx);
  const id = meta.reversesTxId ?? meta.reversedTransactionId;
  return typeof id === 'string' ? id : '';
}

/** A reversal entry: it says it is one, or it names the entry it takes back. */
export function isReversalEntry(tx: Transaction): boolean {
  return metaOf(tx).isReversal === true || Boolean(reversedEntryId(tx));
}

/** The document link of an entry (`key:value`), or '' when it names none. */
export function documentLinkOf(tx: Transaction): string {
  const meta = metaOf(tx);
  for (const key of DOCUMENT_LINKS) {
    const value = meta[key];
    if (typeof value === 'string' && value) return `${key}:${value}`;
  }
  return '';
}

/** One row on the ledger side of matching: a single entry, or a posting with its reversal. */
export interface MatchingLedgerItem {
  /** the id used to select and match: the posting that stands */
  id: string;
  /** the posting that stands (or the single entry) */
  entry: Transaction;
  /** both entries when the item is a pair, else the single entry */
  entries: Transaction[];
  /** true when this item joins a posting and its reversal */
  paired: boolean;
  /** every entry a single clear action must clear (the posting first, then its reversal) */
  clearIds: string[];
}

const sameKind = (documentLink: string, type: unknown): string => (documentLink ? `${documentLink}|${String(type ?? '')}` : '');

/**
 * Group the waiting entries for matching. `allTransactions` is the whole loaded ledger, read only
 * to know which entry a reversal takes back; it never adds an entry to the list.
 */
export function buildMatchingLedgerItems(waiting: Transaction[], allTransactions: Transaction[]): MatchingLedgerItem[] {
  const allById = new Map(allTransactions.map(tx => [tx.id, tx]));
  const waitingIds = new Set(waiting.map(tx => tx.id));

  // Entries that a reversal still in the books takes back no longer stand: hide them.
  const reversedIds = new Set<string>();
  for (const tx of allTransactions) {
    if (!isReversalEntry(tx)) continue;
    const target = reversedEntryId(tx);
    if (target) reversedIds.add(target);
  }

  // Reversals and replacements, bucketed by the document and the posting kind they belong to.
  const reversalsByKind = new Map<string, Transaction[]>();
  const replacementsByKind = new Map<string, Transaction[]>();
  for (const tx of waiting) {
    if (isReversalEntry(tx)) {
      const target = allById.get(reversedEntryId(tx));
      const source = target ?? tx;
      const key = sameKind(documentLinkOf(source), metaOf(source).type);
      if (!key) continue;
      reversalsByKind.set(key, [...(reversalsByKind.get(key) ?? []), tx]);
    } else if (!reversedIds.has(tx.id)) {
      const key = sameKind(documentLinkOf(tx), metaOf(tx).type);
      if (!key) continue;
      replacementsByKind.set(key, [...(replacementsByKind.get(key) ?? []), tx]);
    }
  }

  // A pair is made only when both sides are unique: never guess which posting or reversal is meant.
  const pairOfPosting = new Map<string, Transaction>();
  const pairedReversalIds = new Set<string>();
  for (const [key, reversals] of reversalsByKind) {
    const replacements = replacementsByKind.get(key) ?? [];
    if (reversals.length !== 1 || replacements.length !== 1) continue;
    const reversal = reversals[0];
    const posting = replacements[0];
    if (!waitingIds.has(reversal.id) || !waitingIds.has(posting.id)) continue;
    pairOfPosting.set(posting.id, reversal);
    pairedReversalIds.add(reversal.id);
  }

  const items: MatchingLedgerItem[] = [];
  for (const tx of waiting) {
    if (isReversalEntry(tx)) {
      // Shown with the posting that stands when it is part of that pair; otherwise it still waits
      // on its own (a voided payment's cash reversal has no replacement).
      if (pairedReversalIds.has(tx.id)) continue;
      items.push({ id: tx.id, entry: tx, entries: [tx], paired: false, clearIds: [tx.id] });
      continue;
    }
    if (reversedIds.has(tx.id)) continue; // taken back by its reversal
    const reversal = pairOfPosting.get(tx.id);
    if (reversal) {
      items.push({ id: tx.id, entry: tx, entries: [tx, reversal], paired: true, clearIds: [tx.id, reversal.id] });
    } else {
      items.push({ id: tx.id, entry: tx, entries: [tx], paired: false, clearIds: [tx.id] });
    }
  }
  return items;
}

/** The extra entries to clear when a bank line is matched to one ledger item. */
export function companionEntryIds(items: MatchingLedgerItem[], itemId: string): string[] {
  const item = items.find(found => found.id === itemId);
  return item ? item.clearIds.filter(id => id !== item.id) : [];
}
