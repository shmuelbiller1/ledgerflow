import type { RequestUser } from '../../../server/auth/requestUser';
import type { PostedDocumentType, DocumentPostInput } from '../../../server/services/documentPostService';
import { BulkRefusal } from '../../../server/services/ledgerBulkCommit';
import { formatMoney } from '../../../lib/moneyFormat';
import { documentSettledByRecordsCents } from '../../../lib/documentMath';
import { changedJournalInputs } from '../../../services/ledgerPost/documentPostingInputs';
import { samePostingValue } from '../../../server/services/documentChangedMeanwhile';
import { UNPOSTED_DOCUMENT_STATUSES } from '../../../server/services/billSourceGuard';

export function assertWorkspaceScope(user: RequestUser, workspaceId: string): void {
  if (user.developerWorkspaceId && user.developerWorkspaceId !== workspaceId) {
    throw new BulkRefusal(403, { error: `Forbidden: API key is scoped strictly to workspace ${user.developerWorkspaceId}` });
  }
}

const SERVER_MANAGED_DOCUMENT_FIELDS = [
  'amountPaidCents',
  'settledByRecordsCents',
  'settledByRecordsBaseCents',
  'writtenOffCents',
  'paidExcludesWriteOff',
  'writtenOffBaseCents',
  'writeOffTransactionId',
  'writeOffReversalTransactionId',
  'writeOffReason',
  'writtenOffAt',
  'refundedCents',
  'refundTransactionIds',
  'revenueSchedule',
  'prepaidSchedule',
  'appliedTo',
  // the pay link's code is made and kept by the server (publicLinkCodes.ts)
  'paymentToken',
  // duplicate detection indices written by documentPostService
  'numberNormalized',
  'duplicateDate',
] as const;

export const PAYMENT_MANAGED_STATUSES = new Set(['paid', 'partially_paid']);

/** Payment records, not document saves, own both the paid total and payment-derived status. */
export function assertPaymentStateMutationAllowed(
  collection: PostedDocumentType,
  action: DocumentPostInput['action'],
  existing: Record<string, unknown> | undefined,
  incoming: Record<string, unknown>,
): void {
  if (action === 'delete' || (collection !== 'invoices' && collection !== 'bills')) return;
  const nextStatus = typeof incoming.status === 'string' ? incoming.status : undefined;
  const previousStatus = typeof existing?.status === 'string' ? existing.status : undefined;
  if ((nextStatus && PAYMENT_MANAGED_STATUSES.has(nextStatus) && nextStatus !== previousStatus) ||
      (previousStatus && PAYMENT_MANAGED_STATUSES.has(previousStatus) && nextStatus !== undefined && nextStatus !== previousStatus)) {
    throw new BulkRefusal(409, { error: 'Payment status changes only when a payment, credit, write-off or its reversal is recorded.' });
  }
}

export function stripServerManagedFields(data: Record<string, unknown> | undefined): Record<string, unknown> {
  if (!data) return {};
  const cleaned: Record<string, unknown> = { ...data };
  for (const key of SERVER_MANAGED_DOCUMENT_FIELDS) {
    if (key in cleaned) delete cleaned[key];
  }
  return cleaned;
}

export function asNonNegativeNumber(value: unknown): number {
  const num = Number(value);
  return Number.isFinite(num) && num > 0 ? num : 0;
}

export const NAMES: Record<PostedDocumentType, string> = { invoices: 'invoice', bills: 'bill', creditNotes: 'credit note', vendorCredits: 'vendor credit' };

export function assertDocumentMutationAllowed(
  collection: PostedDocumentType,
  action: DocumentPostInput['action'],
  existing: Record<string, unknown> | undefined,
  incoming: Record<string, unknown>,
  /** what the document's amounts are in */
  currency: string,
): void {
  const isCredit = collection === 'creditNotes' || collection === 'vendorCredits';
  if (action === 'delete') {
    if (!existing) return;
    if (!isCredit) {
      if (asNonNegativeNumber(existing.settledByRecordsCents) > 0) {
        throw new BulkRefusal(409, { error: `Cannot delete ${NAMES[collection]} with recorded payments or credit applications. Void or unapply settlements first.` });
      }
      if (asNonNegativeNumber(existing.writtenOffCents) > 0 || Boolean(existing.writeOffTransactionId)) {
        throw new BulkRefusal(409, { error: `Cannot delete ${NAMES[collection]} that has a bad-debt write-off. Reverse the write-off first.` });
      }
      if (existing.revenueSchedule || existing.prepaidSchedule) {
        throw new BulkRefusal(409, { error: `Cannot delete ${NAMES[collection]} with an active revenue or prepaid recognition schedule.` });
      }
    } else {
      const appliedCount = Array.isArray(existing.appliedTo) ? existing.appliedTo.length : 0;
      const refundTxCount = Array.isArray(existing.refundTransactionIds) ? existing.refundTransactionIds.length : 0;
      // #775: applying a credit only lowers remainingCents, so a remaining balance below the total is an application too
      const amount = asNonNegativeNumber(existing.amountCents);
      const partlyApplied = typeof existing.remainingCents === 'number' && existing.remainingCents < amount;
      if (partlyApplied || appliedCount > 0 || asNonNegativeNumber(existing.refundedCents) > 0 || refundTxCount > 0) {
        throw new BulkRefusal(409, { error: `Cannot delete ${NAMES[collection]} that has already been applied or refunded.` });
      }
    }
    return;
  }

  if (isCredit) {
    const incomingAmount = typeof incoming.amountCents === 'number' ? incoming.amountCents : undefined;
    const incomingRemaining = typeof incoming.remainingCents === 'number' ? incoming.remainingCents : undefined;
    if (action === 'create') {
      if (incomingAmount !== undefined && incomingRemaining !== undefined && incomingRemaining !== incomingAmount) {
        throw new BulkRefusal(400, { error: 'A new credit must start with its full remaining balance; applications and refunds are recorded through the credit workflow.' });
      }
      return;
    }
    if (existing) {
      const appliedCount = Array.isArray(existing.appliedTo) ? existing.appliedTo.length : 0;
      const refundTxCount = Array.isArray(existing.refundTransactionIds) ? existing.refundTransactionIds.length : 0;
      const oldAmount = asNonNegativeNumber(existing.amountCents);
      const oldRemaining = typeof existing.remainingCents === 'number' ? existing.remainingCents : oldAmount;
      const hasSettlement = appliedCount > 0 || asNonNegativeNumber(existing.refundedCents) > 0 || refundTxCount > 0;
      if (typeof incoming.status === 'string' && UNPOSTED_DOCUMENT_STATUSES.has(incoming.status) && (hasSettlement || oldRemaining < oldAmount)) {
        throw new BulkRefusal(409, { error: `An applied or refunded ${NAMES[collection]} cannot go back to ${incoming.status}.` });
      }
      if (hasSettlement) {
        if (incomingAmount !== undefined && incomingAmount !== existing.amountCents) {
          throw new BulkRefusal(409, { error: `Cannot change the total of a ${NAMES[collection]} that has already been applied or refunded.` });
        }
        if (incomingRemaining !== undefined && incomingRemaining !== existing.remainingCents) {
          throw new BulkRefusal(409, { error: `Cannot overwrite remaining balance on a ${NAMES[collection]} that has already been applied or refunded.` });
        }
        if ((incoming.currency !== undefined && incoming.currency !== existing.currency) ||
            (incoming.exchangeRate !== undefined && incoming.exchangeRate !== existing.exchangeRate)) {
          throw new BulkRefusal(409, { error: `Cannot change currency or exchange rate on a ${NAMES[collection]} that has already been applied or refunded.` });
        }
      } else if (incomingAmount !== undefined || incomingRemaining !== undefined) {
        // #775: once part of a credit is applied its total is fixed, as for a settled one; while nothing is
        // applied, a total-only edit moves the remaining balance with it (Gitar on #929). The remaining
        // balance may still come down (the credit being applied), never above what is unapplied.
        const applied = oldAmount - oldRemaining;
        const newAmount = incomingAmount !== undefined ? incomingAmount : oldAmount;
        if (applied > 0 && newAmount !== oldAmount) {
          throw new BulkRefusal(409, { error: `Cannot change the total of this ${NAMES[collection]}: ${formatMoney(applied, currency)} of it is already applied.` });
        }
        if (incomingRemaining === undefined) {
          if (newAmount !== oldAmount) incoming.remainingCents = newAmount - applied;
        } else if (incomingRemaining !== newAmount - applied) {
          throw new BulkRefusal(409, { error: 'Credit remaining balance can change only through an application or refund recorded in the credit workflow.' });
        }
      }
    }
    return;
  }

  // DR-02: a spread document keeps its posting until the spread is undone
  if (action === 'update' && existing && (existing.revenueSchedule || existing.prepaidSchedule)) {
    const changed = changedJournalInputs(incoming, existing, samePostingValue);
    const unposting = typeof incoming.status === 'string' && UNPOSTED_DOCUMENT_STATUSES.has(incoming.status);
    if (changed.length || unposting) {
      const what = unposting ? `move it to ${incoming.status}` : `change its ${changed.join(', ')}`;
      throw new BulkRefusal(409, { error: `This ${NAMES[collection]} is spread over months. Undo the spread before you ${what}, then spread it again.` });
    }
  }

  // Invoices and bills: protect settled / written-off documents on update
  if (action === 'update' && existing) {
    const settled = asNonNegativeNumber(existing.settledByRecordsCents);
    const writtenOff = asNonNegativeNumber(existing.writtenOffCents);
    // What has already cleared the receivable: payment records and credits, plus any write-off.
    // A write-off written before the two figures were kept apart sits inside settledByRecordsCents
    // already, so the records part is taken with the folded part out and the write-off put back
    // once: the floor a new total must cover is the same figure in both stored shapes. Without the
    // write-off here, a written-off invoice (10,000 total, 3,000 paid, 7,000 written off) could be
    // edited down to 5,000 and reposted with a negative receivable.
    const clearedReceivable = documentSettledByRecordsCents({
      amountCents: asNonNegativeNumber(existing.amountCents),
      amountPaidCents: asNonNegativeNumber(existing.amountPaidCents),
      depositCents: asNonNegativeNumber(existing.depositCents),
      writtenOffCents: writtenOff,
      paidExcludesWriteOff: existing.paidExcludesWriteOff === true,
      settledByRecordsCents: settled,
    }) + writtenOff;
    const paidAmount = asNonNegativeNumber(existing.amountPaidCents);
    const existingStatus = typeof existing.status === 'string' ? existing.status : '';
    const isPaymentManaged = PAYMENT_MANAGED_STATUSES.has(existingStatus);
    if (settled > 0 || writtenOff > 0 || paidAmount > 0 || isPaymentManaged) {
      if (typeof incoming.status === 'string' && UNPOSTED_DOCUMENT_STATUSES.has(incoming.status)) {
        throw new BulkRefusal(409, { error: `Cannot change a settled or written-off ${NAMES[collection]} to ${incoming.status}.` });
      }
      if (typeof incoming.amountPaidCents === 'number' && incoming.amountPaidCents < settled) {
        throw new BulkRefusal(409, { error: `The amount paid, ${formatMoney(incoming.amountPaidCents, currency)}, cannot be less than the ${formatMoney(settled, currency)} already recorded.` });
      }
      const existingTotal = asNonNegativeNumber(existing.amountCents);
      if (typeof incoming.amountCents === 'number' && incoming.amountCents !== existingTotal) {
        if (clearedReceivable > 0 && incoming.amountCents < clearedReceivable) {
          throw new BulkRefusal(409, { error: `The total cannot be less than the ${formatMoney(clearedReceivable, currency)} already paid, credited or written off.` });
        }
        throw new BulkRefusal(409, { error: `Cannot change the total of a paid or partially paid ${NAMES[collection]}. Void or unapply payments, credits, or write-offs first.` });
      }
      const existingDeposit = asNonNegativeNumber(existing.depositCents);
      if (typeof incoming.depositCents === 'number' && incoming.depositCents !== existingDeposit) {
        throw new BulkRefusal(409, { error: `Cannot change the deposit of a paid or partially paid ${NAMES[collection]}. Void or unapply payments, credits, or write-offs first.` });
      }
    }
  }
}
