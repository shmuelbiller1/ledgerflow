/**
 * Pure rules for phase 4 platform admin actions over tenant books.
 * No I/O and no wall clock; callers pass `now`.
 */
export const ADMIN_REASON_MIN_LENGTH = 10;

export type AdminReasonProblem = 'missing' | 'too_short';

export function adminReasonProblem(reason: unknown, minLength = ADMIN_REASON_MIN_LENGTH): AdminReasonProblem | null {
  const text = typeof reason === 'string' ? reason.trim() : '';
  if (!text) return 'missing';
  if (text.length < minLength) return 'too_short';
  return null;
}

/** RESTORE OWNER: only when every owner is gone or suspended. */
export interface OwnerRestoreEligibility {
  eligible: boolean;
  owners: string[];
  liveOwners: string[];
  goneOwners: string[];
}

type PersonLike = { accountStatus?: unknown; deleted?: unknown } | null | undefined;
type WorkspaceLike = { roles?: unknown; members?: unknown; ownerUid?: unknown; uid?: unknown } | null | undefined;

export function ownerRestoreEligibility(
  workspace: WorkspaceLike,
  peopleByUid: Readonly<Record<string, PersonLike>>,
): OwnerRestoreEligibility {
  const roles = workspace?.roles && typeof workspace.roles === 'object' && !Array.isArray(workspace.roles)
    ? workspace.roles as Record<string, unknown>
    : {};
  const members = Array.isArray(workspace?.members)
    ? workspace.members.filter((uid): uid is string => typeof uid === 'string')
    : Object.keys(roles);
  const owners = [...new Set([
    ...members.filter(uid => roles[uid] === 'owner'),
    ...Object.keys(roles).filter(uid => roles[uid] === 'owner'),
  ])];
  const goneOwners: string[] = [];
  const liveOwners: string[] = [];
  for (const uid of owners) {
    const person = peopleByUid[uid];
    const gone = !person || person.accountStatus === 'suspended' || person.accountStatus === 'deleted' || person.deleted === true;
    if (gone) goneOwners.push(uid);
    else liveOwners.push(uid);
  }
  return {
    eligible: liveOwners.length === 0,
    owners,
    liveOwners,
    goneOwners,
  };
}

export interface OwnerRestoreRequest {
  id: string;
  workspaceId: string;
  restoreUid: string;
  requestedBy: string;
  requestedByEmail?: string;
  requestedAt: number;
  reason: string;
  status: 'pending' | 'approved';
  approvedBy?: string;
  approvedByEmail?: string;
  approvedAt?: number;
}

export function newOwnerRestoreRequest(input: {
  id: string;
  workspaceId: string;
  restoreUid: string;
  requestedBy: string;
  requestedByEmail?: string;
  reason: string;
  now: number;
}): OwnerRestoreRequest {
  const problem = adminReasonProblem(input.reason);
  if (problem) {
    throw Object.assign(new Error(problem === 'missing'
      ? 'Enter a written reason of at least 10 characters'
      : 'Enter a written reason of at least 10 characters'), { status: 400, code: 'REASON_REQUIRED' });
  }
  return {
    id: input.id,
    workspaceId: input.workspaceId,
    restoreUid: input.restoreUid,
    requestedBy: input.requestedBy,
    ...(input.requestedByEmail ? { requestedByEmail: input.requestedByEmail } : {}),
    requestedAt: input.now,
    reason: input.reason.trim(),
    status: 'pending',
  };
}

export type OwnerRestoreApprovalResult =
  | { ok: true; request: OwnerRestoreRequest }
  | { ok: false; code: 'TWO_ADMIN_REQUIRED' | 'ALREADY_APPROVED'; reason: string };

/** The second admin must be a different person from the one who requested the restore. */
export function approveOwnerRestore(
  request: OwnerRestoreRequest,
  approverUid: string,
  approverEmail: string | undefined,
  now: number,
): OwnerRestoreApprovalResult {
  if (request.status !== 'pending') {
    return { ok: false, code: 'ALREADY_APPROVED', reason: 'This owner restore was already approved' };
  }
  if (!approverUid || approverUid === request.requestedBy) {
    return { ok: false, code: 'TWO_ADMIN_REQUIRED', reason: 'Another platform admin must approve this owner restore' };
  }
  return {
    ok: true,
    request: {
      ...request,
      status: 'approved',
      approvedBy: approverUid,
      ...(approverEmail ? { approvedByEmail: approverEmail } : {}),
      approvedAt: now,
    },
  };
}

/** LEDGER CORRECTION: a reversing or adjusting entry only; never an in-place edit. */
export type LedgerCorrectionInput = {
  kind?: unknown;
  reversalOf?: unknown;
  adjusts?: unknown;
  entryId?: unknown;
  inPlace?: unknown;
};

export function ledgerCorrectionProblem(input: LedgerCorrectionInput): string | null {
  if (input.inPlace === true || input.entryId !== undefined) {
    return 'A ledger correction posts a new reversing or adjusting entry; it never edits an entry in place';
  }
  if (input.kind !== 'reversal' && input.kind !== 'adjustment') {
    return 'A ledger correction must be a reversal or an adjustment entry';
  }
  if (input.kind === 'reversal' && !input.reversalOf) return 'A reversing entry needs the original entry';
  if (input.kind === 'adjustment' && !input.adjusts) return 'An adjusting entry needs the entry it adjusts';
  return null;
}

/** SECURITY SET: only turn a protection on; turning one off is the owner's action. */
export function securityProtectionProblem(
  current: Record<string, unknown> | null | undefined,
  next: Record<string, unknown> | null | undefined,
): { ok: boolean; disabled: string[] } {
  const before = current && typeof current === 'object' ? current : {};
  const after = next && typeof next === 'object' ? next : {};
  const disabled: string[] = [];
  for (const key of Object.keys(before)) {
    if (before[key] === true && (after[key] === false || after[key] === undefined || after[key] === null)) {
      disabled.push(key);
    }
  }
  return { ok: disabled.length === 0, disabled };
}

/** Tenant API keys: an admin may revoke, never mint. */
export function adminApiKeyOperationProblem(operation: string): string | null {
  if (operation === 'create' || operation === 'provision' || operation === 'mint') {
    return 'A platform admin may not create an API key in a tenant; only an owner may create keys';
  }
  if (operation === 'revoke') return null;
  return 'A platform admin may only revoke an API key in a tenant';
}
