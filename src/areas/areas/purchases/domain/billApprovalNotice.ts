import type { Bill } from '../../../types';
import { approvesInPlace, workspaceToday } from '../../../lib/approvalDelegation';
import { workspaceRole } from '../../../lib/periodLock';
import { billBookCents, billLimitFor, type BillApprovalRecord } from '../../../lib/billApproval';

type WorkspaceLike = { uid?: unknown; members?: unknown; roles?: unknown; approvalDelegates?: unknown; timezone?: unknown } | null | undefined;

/** People who may decide a bill today: owners, accountants and whoever approves in their place. */
export function approverUids(workspace: WorkspaceLike, nowIso: string): string[] {
  if (!workspace) return [];
  const today = workspaceToday(workspace, nowIso);
  const people = new Set<string>();
  if (typeof workspace.uid === 'string' && workspace.uid) people.add(workspace.uid);
  if (Array.isArray(workspace.members)) {
    for (const member of workspace.members) if (typeof member === 'string' && member) people.add(member);
  }
  if (workspace.roles && typeof workspace.roles === 'object' && !Array.isArray(workspace.roles)) {
    for (const member of Object.keys(workspace.roles)) people.add(member);
  }
  const approvers: string[] = [];
  for (const who of people) {
    const role = workspaceRole(workspace as Parameters<typeof workspaceRole>[0], who);
    if (role === 'owner' || role === 'accountant' || approvesInPlace(workspace, who, today)) approvers.push(who);
  }
  return approvers;
}

export interface ApprovalNoticeInput {
  workspace: WorkspaceLike;
  uid: string | null | undefined;
  isGuest: boolean;
  /** the bill as it is in the form now */
  bill: { amountCents?: number; currency?: string; exchangeRate?: number; status?: string };
  /** the saved bill, when an existing one is being edited */
  saved?: Partial<Bill>;
  homeCurrency: string;
  invoiceApproval: unknown;
  nowIso: string;
}

/**
 * Step 12: when another approver exists, the server refuses a bill over the limit that the same
 * person entered and now tries to approve. This says that once, before the press, so nobody is
 * offered an approval that will be refused. The only approver in a workspace may approve their own
 * bill, as the server allows.
 */
export function someoneElseMustApprove({ workspace, uid, isGuest, bill, saved, homeCurrency, invoiceApproval, nowIso }: ApprovalNoticeInput): boolean {
  if (isGuest || !uid) return false;
  const approvers = approverUids(workspace, nowIso);
  if (!approvers.includes(uid) || approvers.length < 2) return false;
  const status = String(bill.status || saved?.status || 'pending');
  if (status !== 'pending') return false;
  const owed = billBookCents({
    amountCents: bill.amountCents ?? saved?.amountCents,
    currency: bill.currency || saved?.currency,
    exchangeRate: bill.exchangeRate ?? saved?.exchangeRate,
  }, homeCurrency);
  if (owed <= billLimitFor(saved, invoiceApproval)) return false;
  const record = (saved?.metadata as { approval?: BillApprovalRecord } | undefined)?.approval;
  const enteredBy = saved?.id
    ? (record?.requestedBy || (saved as { createdBy?: string }).createdBy || saved.uid || '')
    : uid;
  return enteredBy === uid;
}
