/**
 * AU-6, one door to the ledger. Every server write of a ledger entry (a `transactions` record)
 * should go through `ledgerWrite`, which checks what every entry must satisfy wherever it comes
 * from: it belongs to a workspace, its lines balance (debits = credits) in whole cents, and its
 * total matches its lines. Writers still outside the door are counted by the bug-pattern scanner
 * (`server-direct-ledger-write`), and `src/tests/bug-patterns.test.ts` refuses any new one, so the
 * count only goes down as writers move here.
 */
import { formatMoney } from '../../lib/moneyFormat';
import { DoubleEntryValidator } from '../../kernel/validation/DoubleEntryValidator';
import { companyBalanceRefusal } from '../../kernel/validation/companyBalance';
import type { Transaction, TransactionLine } from '../../types';
import { isPostable, lineAmount } from '../../lib/txFilters';
import { canonicalEntryDimensions } from '../../lib/canonicalLineDimensions';
import { CONSOLIDATION_ONLY_METADATA_KEY } from './ledgerEditGuards';
import { currentEntryOrigin } from '../utils/entryOriginContext';
import type { EntryOrigin } from '../../lib/entryOrigin';

export class LedgerDoorError extends Error {
  status = 400;
}

/** Throws a LedgerDoorError when a full entry could not be a valid ledger entry.
 * `homeCurrency` matters only for an entry with no stored home amounts: the writers below pass none, because every
 * entry whose decimals differ from the dollar's has them by then (settleHomeCurrency).
 */
export function checkLedgerEntry(entry: Record<string, unknown>, homeCurrency: string | undefined): void {
  if (typeof entry.workspaceId !== 'string' || !entry.workspaceId) throw new LedgerDoorError('A ledger entry needs its workspace');
  const lines = entry.lines as Array<{ amountCents?: unknown; baseAmountCents?: unknown }> | undefined;
  if (!Array.isArray(lines) || lines.length === 0) {
    // header-only records (drafts, voids) carry no lines; an entry that counts in the books must have them
    // (audit F6, 5 Nov: a completed entry with a total and no lines was restored)
    if (isPostable(entry as unknown as Transaction)) throw new LedgerDoorError('A posted ledger entry needs its lines');
    return;
  }
  for (const l of lines) {
    if (!Number.isInteger(l.amountCents)) throw new LedgerDoorError('Ledger amounts are whole cents');
    if (l.baseAmountCents !== undefined && l.baseAmountCents !== null && !Number.isSafeInteger(l.baseAmountCents)) {
      throw new LedgerDoorError('Home-currency amounts are whole cents');
    }
  }
  // audit F7: reports read the home-currency amounts (lineAmount prefers a stored baseAmountCents), so an entry that
  // carries them must balance in them too, not only in the document currency (BUG-07 writes them so it does)
  if (lines.some(l => Number.isInteger(l.baseAmountCents))) {
    const home = lines.reduce((sum, l) => sum + lineAmount(l as TransactionLine, entry as unknown as Transaction, homeCurrency), 0);
    if (home !== 0) throw new LedgerDoorError(`The entry does not balance in the home currency (${formatMoney(home, homeCurrency)} over)`);
  }
  DoubleEntryValidator.validateJournalEntry(entry as unknown as Transaction);
  const companyRefusal = companyBalanceRefusal(entry as unknown as Transaction, { homeCurrency });
  if (companyRefusal) throw new LedgerDoorError(companyRefusal);
  const debits = lines.reduce((sum, l) => sum + Math.max(0, Number(l.amountCents)), 0);
  // #654: the validator writes the total in the home currency (#88/N15, FX-aware line amounts); older writers
  // put the entry currency's debits. Either matches; anything else is a total that does not fit its lines.
  // Before LB-13 yen and dinar books worked the total out with a dollar's decimals (home currency unknown): a backup of
  // such an entry is still restored. Its lines are what the reports read, so the old total changes no figure.
  const homeDebits = (home: string | undefined) => lines.reduce((sum, l) => sum + Math.max(0, lineAmount(l as TransactionLine, entry as unknown as Transaction, home)), 0);
  const total = entry.totalAmountCents;
  if (typeof total === 'number' && total !== 0 && ![debits, homeDebits(homeCurrency), homeDebits(undefined)].includes(Math.abs(total))) {
    throw new LedgerDoorError(`The entry total (${total}) does not match its lines (${debits})`);
  }
}

interface Writable { set(ref: unknown, data: Record<string, unknown>, options?: unknown): unknown }
interface RefLike { set(data: Record<string, unknown>, options?: unknown): Promise<unknown> }

/** A new entry with how it came in (docs/PLAN.md §20): always the server's own answer, whatever the caller sent. */
export const withOrigin = <T extends object>(entry: T): T & { entryOrigin: EntryOrigin } => {
  const origin = currentEntryOrigin();
  // the QuickBooks imports post through the ordinary bulk route: a person's own file, so it reads as an import
  const file = origin.via === 'person' && typeof (entry as { metadata?: { importedFrom?: unknown } }).metadata?.importedFrom === 'string';
  return { ...canonicalEntryDimensions(entry as never) as T, entryOrigin: file ? { ...origin, via: 'import' } : origin };
};

/**
 * Checks a full ledger entry, then writes it — inside a transaction `t` when given. `existing` is for an entry read
 * from the books and written back: it keeps how it first came in.
 */
export async function ledgerWrite(t: Writable | null, ref: RefLike, entry: Record<string, unknown>, options: { existing?: boolean } = {}): Promise<void> {
  checkLedgerEntry(entry, undefined);
  const stored = options.existing ? canonicalEntryDimensions(entry) : withOrigin(entry);
  if (t) t.set(ref, stored);
  else await ref.set(stored);
}

interface Creatable { create(ref: unknown, data: Record<string, unknown>): unknown }

/** Checks a new ledger entry, then creates it inside the transaction `t` (fails if it exists). */
export function ledgerCreate(t: Creatable, ref: unknown, entry: Record<string, unknown>): void {
  checkLedgerEntry(entry, undefined);
  t.create(ref, withOrigin(entry));
}

/** The header fields a posted entry may change after posting; amounts and lines never change in place. */
export const LEDGER_MARK_FIELDS = new Set([
  'status', 'voidedReason', 'voidedAt', 'reversalEventId', 'updatedAt',
  'isReconciled', 'reconciled', 'reconciledAt', 'isCleared', 'clearanceDate', 'clearedAt',
]);

interface Updatable { update(ref: unknown, data: Record<string, unknown>): unknown }

/**
 * For an existing entry that is read again and fully re-validated before it is rewritten in place: the
 * same check a new entry gets, then the update inside `t`. A reconciliation batch corrects an entry's
 * status and flags this way, and refuses the write if the corrected entry would not be valid.
 */
export function ledgerRewrite(t: Updatable, ref: unknown, entry: Record<string, unknown>): void {
  checkLedgerEntry(entry, undefined);
  const { entryOrigin: _stored, ...next } = canonicalEntryDimensions(entry) as Record<string, unknown>;
  t.update(ref, next); // how it came in is never rewritten
}

/** Marks an existing entry (void, reversed by…) inside `t`; refuses any change to its amounts or lines. */
export function ledgerMark(t: Updatable, ref: unknown, patch: Record<string, unknown>): void {
  for (const key of Object.keys(patch)) {
    if (!LEDGER_MARK_FIELDS.has(key)) throw new LedgerDoorError(`A posted entry cannot change "${key}" in place; post a correcting entry instead`);
  }
  t.update(ref, patch);
}


/**
 * Update non-amount fields on an entry read and authorized by the caller in the same transaction.
 * Status, metadata and posted-entry protections still belong to the caller; this door additionally
 * refuses changes to the accounting fields that a partial update must never rewrite.
 */
export function ledgerUpdateFields(t: Updatable, ref: unknown, patch: Record<string, unknown>): void {
  const restricted = new Set(['lines', 'amountCents', 'totalAmountCents', 'workspaceId', 'date', 'uid', 'entryOrigin']);
  const scalarGuards = new Set(['entryOrigin', 'status', 'type', 'isDeleted', 'deletedAt', 'reversalEventId', 'parentEventId', 'currency', 'exchangeRate', 'baseAmountCents', 'homeAmountCents', 'id']);
  const markerPath = `metadata.${CONSOLIDATION_ONLY_METADATA_KEY}`;
  for (const key of Object.keys(patch)) {
    const root = key.split('.')[0];
    const serverOwnedMarker = key === markerPath || key.startsWith(`${markerPath}.`);
    if ((restricted.has(root) || (key.includes('.') && scalarGuards.has(root)) || serverOwnedMarker) && patch[key] !== undefined) throw new LedgerDoorError('Restricted fields cannot be modified via partialUpdate. Use a full transaction update instead.');
  }
  t.update(ref, patch);
}
