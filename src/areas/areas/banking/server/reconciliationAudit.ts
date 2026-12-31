/**
 * Reconciliation audit functions (write the audit log row). Extracted from
 * reconciliationWriteService.ts to keep that file under the quality ratchet's 800-line limit.
 */
import type { DocumentData } from '../../../server/db/firestore';
import type { ReconcileInput } from './reconciliationWriteService';
import { isPostable, lineAmount } from '../../../lib/txFilters';
import type { Transaction } from '../../../types';
import type { ChartAccount } from '../../../types';
import { resolveAccountRole } from '../../../lib/accountUtils';

/**
 * #891 (A10-H1-01): a bank line is cleared only against a cash movement. The entry must have a leg in
 * the line's own bank account (or, when the line names no account, in some cash account), and that
 * leg must go the same way as the line: a withdrawal is not cleared by a deposit, and a bill accrual
 * that only moves A/P and expense never moved money at the bank. Returns the refusal, or null.
 */
export function cashMovementRefusal(
  line: { accountId?: unknown; amountCents?: unknown; currency?: unknown },
  entryLines: unknown,
  accountsById: ReadonlyMap<string, DocumentData>,
  entry: { exchangeRate?: unknown; currency?: unknown },
  homeCurrency: string | undefined,
): string | null {
  const amount = Number(line.amountCents);
  const lines = Array.isArray(entryLines) ? entryLines as Array<{ accountId?: unknown; amountCents?: unknown; exchangeRate?: unknown }> : [];
  // a line and an entry kept in the same other currency are compared in it; a line of the entry at rate 1 is the books' own money
  const code = (value: unknown) => String(value || '').trim().toUpperCase();
  const money = code(line.currency) || code(accountsById.get(String(line.accountId || ''))?.currency);
  const same = money !== '' && money !== code(homeCurrency) && money === code(entry.currency);
  const home = (l: { amountCents?: unknown; exchangeRate?: unknown }) => same ? (l.exchangeRate === 1 ? 0 : Number(l.amountCents)) : lineAmount(l as Parameters<typeof lineAmount>[0], entry as Parameters<typeof lineAmount>[1], homeCurrency);
  const ownAccount = typeof line.accountId === 'string' && line.accountId ? line.accountId : null;
  const isCash = (id: string) => resolveAccountRole(accountsById.get(id) as ChartAccount | undefined) === 'cash';
  const legs = new Map<string, number>();
  for (const l of lines) {
    const id = typeof l?.accountId === 'string' ? l.accountId : '';
    if (!id || (ownAccount ? id !== ownAccount : !isCash(id))) continue;
    legs.set(id, (legs.get(id) || 0) + (home(l) || 0));
  }
  const moved = [...legs.values()].filter(leg => leg !== 0);
  if (moved.length === 0) {
    return ownAccount
      ? 'This entry moved no money in the bank line\'s account, so it cannot clear it. Record the payment first.'
      : 'This entry moved no money in a bank or cash account, so it cannot clear a bank line. Record the payment first.';
  }
  if (Number.isFinite(amount) && amount !== 0 && !moved.some(leg => Math.sign(leg) === Math.sign(amount))) {
    return amount < 0
      ? 'This entry put money into the account; it cannot clear a withdrawal.'
      : 'This entry took money out of the account; it cannot clear a deposit.';
  }
  if (Number.isFinite(amount) && amount !== 0 && !moved.some(leg => leg === amount)) {
    return 'This entry\'s bank movement is not the bank line\'s amount, so it cannot clear it. Match the entry that moved this amount, or correct the entry first.';
  }
  return null;
}

/**
 * OPEN-148 (BL1): only a posted entry clears a bank line. A void, draft, failed, deleted or ghost
 * (simulation) entry never reached the books, so a bank line matched to it would count as done at
 * month-end while the money is in no postable entry. Returns the refusal, or null.
 */
export function unpostedEntryRefusal(entry: DocumentData): string | null {
  return isPostable(entry as Transaction)
    ? null
    : 'Only a posted entry can clear a bank line. This entry is void, a draft, deleted or a simulation: match the posted entry instead.';
}

/** The flags that say an entry is settled against the bank. */
export const SETTLE_FLAGS = ['isCleared', 'reconciled', 'isReconciled'] as const;

/**
 * BL1b: the refusal for a write that turns on a cleared or reconciled flag for an entry that, as it will be
 * after the write, is not posted; or null. `before` is the stored entry (null for a new one). A flag that was
 * already on stays allowed, so voiding or deleting an entry cleared earlier is not refused here.
 */
export function settlesUnpostedRefusal(id: string, before: DocumentData | null | undefined, after: DocumentData): string | null {
  // read the way the readers do (truthy), so a sent 'true' string counts as turning the flag on
  const turnsOn = SETTLE_FLAGS.some(key => Boolean(after[key]) && !before?.[key]);
  const refusal = turnsOn ? unpostedEntryRefusal(after) : null;
  return refusal ? `Transaction ${id} cannot be cleared or reconciled: ${refusal}` : null;
}

export function reconcileAudit(input: ReconcileInput, actor: { uid: string; email?: string }) {
  return {
    action: 'reconcile',
    entityType: 'reconciliation',
    entityId: input.operations[0]?.id || 'batch',
    description: `User ${actor.email || actor.uid} executed reconciliation batch (${input.operations.length} operations)`,
  };
}

// --------------------------------------------------------------------------- clearing entries

export class ClearEntriesError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
    this.name = 'ClearEntriesError';
  }
}

export const CLEAR_MAX_ENTRIES = 500;

export interface ClearEntriesInput {
  workspaceId: string;
  transactionIds: string[];
  clearanceDate?: string;
  /** `false` undoes a clearing (CA-04). */
  cleared?: boolean;
}

export interface ClearEntriesPrepared {
  workspace: DocumentData;
  undo: boolean;
}

/** The refusals a person sees before anything is written: batch size, membership, role, date shape. */

export function clearEntriesAudit(input: ClearEntriesInput, result: { clearedCount: number; undo: boolean }) {
  return {
    action: result.undo ? 'TRANSACTIONS_UNCLEARED' : 'TRANSACTIONS_CLEARED',
    entityType: 'transaction',
    entityId: String(input.transactionIds[0]),
    description: `${result.undo ? 'Uncleared' : 'Cleared'} ${result.clearedCount} transaction(s)`,
    details: {
      count: result.clearedCount,
      ...(typeof input.clearanceDate === 'string' ? { clearanceDate: input.clearanceDate } : {}),
    },
  };
}

// --------------------------------------------------------------------------- one bank line

export class UpdateBankLineError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
    this.name = 'UpdateBankLineError';
  }
}

export interface UpdateBankLinePrepared {
  workspace: DocumentData;
}

/** PATCH /transactions/bank-lines/:id: membership, then the line's own workspace, before the parse. */

export function updateBankLineAudit(input: { id: string; data: Record<string, unknown> }, result: { data: Record<string, unknown> }) {
  return {
    action: 'BANK_LINE_UPDATED',
    entityType: 'bank_line',
    entityId: input.id,
    description: `Updated bank line ${input.id}`,
    details: { fields: Object.keys(result.data) },
  };
}

// --------------------------------------------------------------------------- completing a reconciliation

export class CompleteReconciliationError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
    this.name = 'CompleteReconciliationError';
  }
}

export interface CompleteReconciliationInput {
  workspaceId: string;
  accountId: string;
  statementDate: string;
  statementBalanceCents: number;
  reconciledTransactionIds: string[];
}

export interface CompleteReconciliationPrepared {
  workspace: DocumentData;
  reconciliationId: string;
  uniqueTxIds: string[];
  completedAt: string;
}

export function completeReconciliationAudit(input: CompleteReconciliationInput, result: { reconciliationId: string; reconciledCount: number }) {
  return {
    action: 'RECONCILIATION_COMPLETED',
    entityType: 'reconciliation',
    entityId: result.reconciliationId,
    description: `Completed bank reconciliation for account ${input.accountId} as of ${input.statementDate}`,
    details: {
      accountId: input.accountId,
      statementDate: input.statementDate,
      statementBalanceCents: input.statementBalanceCents,
      reconciledCount: result.reconciledCount,
    },
  };
}
