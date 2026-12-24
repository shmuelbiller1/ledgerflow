/**
 * #652 / #662: the server's own answer to "may this ledger entry be changed or removed at all?".
 *
 * The browser already refuses to edit, void or reverse an entry that belongs to a document or a system
 * run (`src/lib/transactionEdits.ts` `isDocumentEntry`, used by the transaction row and the ledger
 * list), but the generic entry routes enforced none of it: a bookkeeper could PUT an invoice's or a
 * payment's entry (status → void/failed, lines rewritten) or reverse it, and the document kept saying
 * `paid` while the books said something else. A posted entry could also be un-posted in place by setting
 * its status to `failed`/`draft`, which `isPostable` drops from every report — "Undo" then answered 200
 * while the entry stayed out of the books.
 *
 * The rule is the client's rule, applied on the server: a document's entry is changed through that
 * document (void or credit the invoice, bill or payment), and a posted entry is un-posted only by a
 * reversing entry, which the books keep. A platform admin keeps the existing override, exactly as the
 * status/cleared locks already do.
 */
import type { Transaction } from '../../types';
import { isPostable } from '../../lib/txFilters';

/** isPostable excludes all three. Posted entries must use an explicit reversal workflow. */
const UNPOSTS = new Set(['failed', 'draft', 'void']);

/** Reports include pending/flagged/reviewed/approved/overdue too (isPostable).
 * Treat every non-excluded status as financially active, so status changes cannot
 * first downgrade an entry and then delete it in a second request.
 */
export function isPostedEntry(tx: Partial<Transaction> | null | undefined): boolean {
  if (!tx) return false;
  if (tx.isCleared === true || tx.reconciled === true || tx.isReconciled === true) return true;
  return Boolean(tx.status && !tx.deletedAt && !UNPOSTS.has(tx.status));
}

/**
 * The fields a document's entry must not have changed behind the document's back: its status, its
 * figures, the date, the metadata that carries the document link, and the locks.
 */
const FINANCIAL_FIELDS = new Set([
  'status', 'type', 'date', 'lines', 'amountCents', 'totalAmountCents', 'exchangeRate', 'currency',
  'baseAmountCents', 'metadata', 'reversalEventId', 'isCleared', 'reconciled', 'isReconciled',
  'isDeleted', 'deletedAt', 'uid', 'workspaceId',
]);

/** True when a partial update touches a financial field of the entry (a `metadata.x` path counts). */
export function touchesFinancialField(keys: string[]): boolean {
  return keys.some(key => FINANCIAL_FIELDS.has(key) || key.startsWith('metadata.'));
}

/**
 * The metadata keys that name the document an entry was posted for. The client's broader
 * `isDocumentEntry` also counts any metadata `type` and `isReversal`, which is right for hiding list
 * actions but too wide for the server: entries posted by a system run (cost of goods sold, a payroll
 * import, a landed cost, depreciation, a close) carry a `type` too, and the product reverses exactly
 * those in place — restoring stock, allowing a corrected payroll file — through this same route.
 */
export const DOCUMENT_LINK_KEYS = ['invoiceId', 'billId', 'paymentId', 'creditNoteId', 'vendorCreditId', 'estimateId', 'expenseId', 'depositId', 'purchaseOrderId'];

/**
 * RV2 (#1322): fields only the server sets on an entry. `reversalEventId` says somebody already undid the
 * entry (so it can never be reversed), and `parentEventId` ties it to the entry it corrects (the rules
 * engine and recategorisation then leave it alone). A caller creating an entry by hand never sends them,
 * and `entryOrigin` says how it came in (docs/PLAN.md §20),
 * so they are dropped from every manual create path (journal.create, journal.bulk, a reversal's replacement,
 * POST /transactions and /transactions/batch-create), and an edit keeps the stored values.
 */
export const SERVER_OWNED_ENTRY_FIELDS = ['reversalEventId', 'parentEventId', 'entryOrigin'] as const;
/** Metadata marker of server-created consolidation elimination journals; never accepted from a client. */
export const CONSOLIDATION_ONLY_METADATA_KEY = 'consolidationOnly';

function metadataObject(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

export function hasConsolidationOnlyMarker(entry: Partial<Transaction> | null | undefined): boolean {
  return metadataObject(entry?.metadata)?.[CONSOLIDATION_ONLY_METADATA_KEY] === true;
}

/** True when the entry is posted and only its consolidation-only marker excludes it from ordinary reports. */
export function isPostedConsolidationEntry(entry: Partial<Transaction> | null | undefined): boolean {
  if (!entry || !hasConsolidationOnlyMarker(entry)) return false;
  const metadata = { ...(metadataObject(entry.metadata) || {}) };
  delete metadata[CONSOLIDATION_ONLY_METADATA_KEY];
  return isPostable({ ...entry, metadata } as Transaction);
}

export function stripServerOwnedEntryFields<T extends object>(entry: T): T {
  const copy = { ...entry } as Record<string, unknown>;
  for (const key of SERVER_OWNED_ENTRY_FIELDS) delete copy[key];
  const metadata = metadataObject(copy.metadata);
  if (metadata && Object.prototype.hasOwnProperty.call(metadata, CONSOLIDATION_ONLY_METADATA_KEY)) {
    const nextMetadata = { ...metadata };
    delete nextMetadata[CONSOLIDATION_ONLY_METADATA_KEY];
    copy.metadata = nextMetadata;
  }
  return copy as T;
}

/**
 * An edit keeps the server-owned fields exactly as stored: a caller can neither set them nor clear them
 * (clearing `reversalEventId` would let an entry already undone be reversed a second time, and clearing
 * `consolidationOnly` would pull an elimination journal into the entity's ordinary reports).
 */
export function keepServerOwnedEntryFields<T extends object>(stored: Record<string, unknown>, next: T): T {
  const copy = stripServerOwnedEntryFields(next) as Record<string, unknown>;
  for (const key of SERVER_OWNED_ENTRY_FIELDS) if (stored[key] !== undefined) copy[key] = stored[key];
  if (hasConsolidationOnlyMarker(stored as Partial<Transaction>)) {
    copy.metadata = { ...(metadataObject(copy.metadata) || {}), [CONSOLIDATION_ONLY_METADATA_KEY]: true };
  }
  return copy as T;
}

/**
 * Partial edits merge one field at a time: drop any attempted `metadata.consolidationOnly` (whole or dotted),
 * and keep the stored marker only when the entry is an actual elimination journal.
 */
export function keepServerOwnedPartialUpdate(stored: Record<string, unknown>, patch: Record<string, unknown>): Record<string, unknown> {
  const next = { ...patch };
  const keepsEliminationMarker = hasConsolidationOnlyMarker(stored as Partial<Transaction>);
  for (const key of Object.keys(next)) {
    if (key === `metadata.${CONSOLIDATION_ONLY_METADATA_KEY}` || key.startsWith(`metadata.${CONSOLIDATION_ONLY_METADATA_KEY}.`)) delete next[key];
  }
  if ('metadata' in next) {
    const metadata = metadataObject(next.metadata);
    if (metadata) {
      const copy = { ...metadata };
      delete copy[CONSOLIDATION_ONLY_METADATA_KEY];
      if (keepsEliminationMarker) copy[CONSOLIDATION_ONLY_METADATA_KEY] = true;
      if (Object.keys(copy).length === 0 && Object.keys(metadata).length > 0) delete next.metadata;
      else next.metadata = copy;
    } else if (keepsEliminationMarker) {
      // A non-object metadata value cannot erase an elimination journal's stored marker (or its metadata).
      delete next.metadata;
    }
  }
  return next;
}

/** The `metadata.type` values the invoice, bill, payment and credit postings write for the document itself. */
const DOCUMENT_POSTING_TYPES = new Set([
  'invoice-accrual', 'invoice-payment', 'invoice-deposit', 'invoice-reversal',
  'invoice-bad-debt-writeoff', 'invoice-bad-debt-recovery',
  'bill-accrual', 'bill-payment', 'bill-reversal',
  'payment-posting', 'payment-application', 'payment-reversal', 'standalone-payment',
  'credit-note-issuance', 'credit-note-reversal',
  'vendor-credit-issuance', 'vendor-credit-reversal',
]);

/**
 * True when the entry is a document's own ledger posting — the one #652/#662 reported. A system run's
 * entry that merely names a document (cost of goods sold for an invoice, a landed cost charged to a
 * bill) is not its posting: it is reversible in place, and undoing it there is how the run is undone.
 */
export function isDocumentPosting(tx: Pick<Transaction, 'metadata'> | null | undefined): boolean {
  const meta = (tx?.metadata || {}) as Record<string, unknown>;
  const linked = DOCUMENT_LINK_KEYS.some(key => meta[key] !== undefined && meta[key] !== null && meta[key] !== '');
  if (!linked) return false;
  const type = typeof meta.type === 'string' ? meta.type : '';
  // An older posting carries the link but no type; anything else must be one of the posting types.
  return type === '' || DOCUMENT_POSTING_TYPES.has(type);
}

export const isBankDeposit = (entry: Pick<Transaction, 'metadata'> | null | undefined): boolean =>
  (entry?.metadata as { type?: unknown } | undefined)?.type === 'bank-deposit';

const AWAY_FROM = 'changing or reversing the entry here would leave the record and the books apart.';
const SPREAD = `This entry belongs to a bill or invoice spread over months. Undo the spread on that document instead: ${AWAY_FROM}`;
/**
 * Entries that a record outside the ledger follows (a deposit's payments, a used credit, a pay run, an asset), and what
 * to do instead of changing one. `reverse`: `journal.reverse` puts that record right as well; the others have an undo of
 * their own.
 */
const RECORD_ENTRIES: Record<string, { instead: string; reverse?: true }> = {
  'bank-deposit': { reverse: true, instead: 'This entry is a bank deposit. Reverse it and make the deposit again instead of editing it.' },
  'credit-refund': { reverse: true, instead: 'This entry pays back a credit. Reverse it, which opens the credit again, and pay it back again instead of editing it.' },
  'credit-application-fx': { instead: `This entry belongs to a credit used on an invoice or bill: ${AWAY_FROM}` },
  'credit-application-transfer': { instead: `This entry belongs to a credit used on an invoice or bill: ${AWAY_FROM}` },
  'fx-revaluation': { instead: `This entry is a month-end currency revaluation. Undo that revaluation (month-end close) instead: ${AWAY_FROM}` },
  'fx-revaluation-reversal': { instead: `This entry reverses a month-end currency revaluation. Undo that revaluation (month-end close) instead: ${AWAY_FROM}` },
  'pay-run': { instead: `This entry is a pay run. Undo the pay run (Payroll) instead: ${AWAY_FROM}` },
  'asset-transfer': { instead: `This entry moves a fixed asset. Undo the move on the asset instead: ${AWAY_FROM}` },
  'asset-in-service': { instead: `This entry places a fixed asset in service. Undo that on the asset instead: ${AWAY_FROM}` },
  'asset-disposal': { instead: `This entry is the sale or disposal of a fixed asset. Undo the disposal on the asset instead: ${AWAY_FROM}` },
  'asset-partial-disposal': { instead: `This entry is the sale or disposal of a fixed asset. Undo the disposal on the asset instead: ${AWAY_FROM}` },
  'prepaid-spread': { instead: SPREAD },
  'prepaid-recognition': { instead: SPREAD },
  'deferred-revenue': { instead: SPREAD },
  'revenue-recognition': { instead: SPREAD },
  'stock-transfer': { instead: `This entry goes with a stock move. Move the stock back instead: ${AWAY_FROM}` },
};
const recordEntry = (tx: Pick<Transaction, 'metadata'> | null | undefined) => {
  const type = String((tx?.metadata as { type?: unknown } | undefined)?.type ?? '');
  return Object.hasOwn(RECORD_ENTRIES, type) ? RECORD_ENTRIES[type] : undefined;
};

/** What such an entry says it moved. Marking it cleared or reconciled against the bank stays allowed. */
const MOVED_FIELDS = new Set(['lines', 'amountCents', 'totalAmountCents', 'date', 'currency', 'exchangeRate', 'baseAmountCents', 'type', 'metadata', 'isDeleted', 'deletedAt']);

/** Such an entry is not rewritten: its record would stay as it was while the books said something else. */
export function recordEntryEditRefusal(tx: Pick<Transaction, 'metadata'> | null | undefined, admin = false, changedKeys?: string[]): string | null {
  if (admin || (changedKeys && !changedKeys.some(k => MOVED_FIELDS.has(k) || k.startsWith('metadata.')))) return null;
  return recordEntry(tx)?.instead ?? null;
}

/** The refusal for reversing one that has an undo of its own. */
export function recordEntryReverseRefusal(tx: Pick<Transaction, 'metadata'> | null | undefined, admin = false): string | null {
  const entry = recordEntry(tx);
  return admin || !entry || entry.reverse ? null : entry.instead;
}

/**
 * The refusal for an entry that is a document's own posting, or null when it may be changed here.
 *
 * `changedKeys`, when given, is a partial update: flagging a document's entry for review, or adding a
 * note to it, is not a change to the books and stays allowed; a status, a figure, a date or the
 * metadata is refused. A whole-record rewrite (no `changedKeys`) is always refused.
 */
export function documentEntryRefusal(
  tx: Pick<Transaction, 'metadata'> | null | undefined,
  admin = false,
  changedKeys?: string[],
): string | null {
  const movedStock = (tx?.metadata as { type?: unknown } | undefined)?.type === 'stock-transfer';
  if (!tx || admin || !(movedStock || isDocumentPosting(tx))) return null;
  if (changedKeys && !touchesFinancialField(changedKeys)) return null;
  // its value would go back while the units stayed where they were moved to
  if (movedStock) return 'This entry moved stock between locations. Move the stock back in Inventory instead of editing or reversing the entry.';
  return 'This entry belongs to a source document. Change it through that document instead of editing or reversing the ledger entry.';
}

/** The refusal for un-posting a posted entry in place (status → failed/draft/void), or null when allowed. */
export function postedStatusRefusal(
  tx: Partial<Transaction> | null | undefined,
  nextStatus: unknown,
  admin = false,
): string | null {
  if (!tx || admin || typeof nextStatus !== 'string' || !UNPOSTS.has(nextStatus)) return null;
  if (!isPostedEntry(tx)) return null;
  if (tx.status === nextStatus) return null;
  return 'A posted entry is not un-posted in place. Post a reversing entry instead: the books keep both the original and the correction.';
}

/**
 * Certifying an entry locks it against every change by anyone but a platform admin, the workspace owner
 * included, and nothing in the product sets it: the entry editor, the batch and the importers never send it.
 * So only a platform admin may move an entry to `certified`; anyone else asking for it is refused.
 */
export function certifyRefusal(previousStatus: unknown, nextStatus: unknown, admin = false): string | null {
  if (admin || nextStatus !== 'certified' || previousStatus === 'certified') return null;
  return 'An entry is not certified from here: certifying locks it against every later change.';
}

/** Deny soft deletion of a posted row: isPostable excludes deletedAt even if status remains completed. */
export function postedDeletionRefusal(
  tx: Partial<Transaction> | null | undefined,
  updates: Partial<Transaction> | null | undefined,
  admin = false,
): string | null {
  if (!tx || !updates || admin || !isPostedEntry(tx)) return null;
  if ((updates.deletedAt && updates.deletedAt !== tx.deletedAt) ||
      ((updates as Partial<Transaction> & { isDeleted?: boolean }).isDeleted === true &&
       (tx as Partial<Transaction> & { isDeleted?: boolean }).isDeleted !== true)) {
    return 'A posted entry cannot be deleted in place. Post a reversing entry instead.';
  }
  return null;
}

/** What an audit row records before and after an edit: the figures an auditor asks about first. */
export function auditSnapshot(tx: Partial<Transaction> | null | undefined): Record<string, unknown> | null {
  if (!tx) return null;
  return {
    status: tx.status ?? null,
    date: tx.date ?? null,
    totalAmountCents: tx.totalAmountCents ?? null,
    description: tx.description ?? null,
    lineCount: Array.isArray(tx.lines) ? tx.lines.length : 0,
    currency: tx.currency ?? null,
    exchangeRate: tx.exchangeRate ?? null,
    isFlagged: tx.isFlagged ?? null,
    notes: (tx as Partial<Transaction> & { notes?: string }).notes ?? null,
  };
}
