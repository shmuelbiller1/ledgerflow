import type { RequestUser } from '../../../server/auth/requestUser';
import type { PostedDocumentType, DocumentPostInput } from '../../../server/services/documentPostService';
import { BulkRefusal } from '../../../server/services/ledgerBulkCommit';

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
