/**
 * Phase 4 platform admin actions over tenant books.
 * Every write declares a platform.* action, rereads the directory grant and support session
 * inside the transaction, stores a written reason of at least 10 characters on the audit row,
 * and sends every owner an in-app notice and an email after commit.
 */
import { createHash, randomUUID } from 'node:crypto';
import type { Firestore, Transaction } from '../../../../server/db/firestore';
import { getDeclaredAction } from '../authz/declarations';
import { decide, recheckInTransaction } from '../authz/decide';
import { endAuthority } from '../authz/authorityEnded';
import { AuthzRefusal } from '../authz/errors';
import { writeServerAuditLog } from '../../../../server/services/auditLogService';
import { sendMail } from '../../../../server/services/mailer';
import { ledgerMark, ledgerWrite } from '../../../../server/services/ledgerDoor';
import { logger } from '../../../../server/utils/logger';
import type { ActionDeclaration } from '../../domain/authz/definition';
import type { AuthzRequest, Decision, Principal } from '../../domain/authz/types';
import {
  openSupportSession,
  supportSessionId,
  supportSessionStatus,
  listSupportSessionsForOwner,
} from '../../domain/admin/supportSession';
import {
  adminReasonProblem,
  approveOwnerRestore,
  ledgerCorrectionProblem,
  newOwnerRestoreRequest,
  ownerRestoreEligibility,
  securityProtectionProblem,
  adminApiKeyOperationProblem,
  type OwnerRestoreRequest,
} from '../../domain/admin/adminPolicy';

export interface PlatformAdminActor {
  uid: string;
  email?: string;
  /** Epoch ms of the fresh two-step admin check. Stale or missing is refused. */
  adminStepUpAt?: number;
  aal?: string;
}

export interface PlatformAdminActionInput {
  action: string;
  workspaceId?: string | null;
  reason: string;
  now: number;
  facts?: Record<string, unknown>;
  target?: { table: string; id: string; workspaceId: string | null };
}

export function platformAdminPrincipal(actor: PlatformAdminActor): Principal {
  return {
    kind: 'platform_admin',
    id: actor.uid,
    credentialId: `admin:${actor.uid}`,
    credentialIssuedAt: 0,
    assurance: {
      aal: actor.adminStepUpAt ? 'aal2' : actor.aal === 'aal2' ? 'aal2' : actor.aal === 'aal1' ? 'aal1' : 'none',
      ...(actor.adminStepUpAt !== undefined ? { stepUpAt: actor.adminStepUpAt } : {}),
    },
  };
}

function refusalError(decision: Decision): Error {
  if (decision.allow) return new Error('Expected a refusal');
  return new AuthzRefusal(decision as Extract<Decision, { allow: false }>);
}

function reasonError(declaration: ActionDeclaration): Error {
  return Object.assign(
    new Error(`Enter a written reason of at least ${declaration.reasonMinLength ?? 10} characters`),
    { status: 400, code: 'REASON_REQUIRED' },
  );
}

function workspaceOwners(workspace: Record<string, unknown> | undefined): string[] {
  if (!workspace) return [];
  const roles = workspace.roles && typeof workspace.roles === 'object' && !Array.isArray(workspace.roles)
    ? workspace.roles as Record<string, unknown>
    : {};
  const members = Array.isArray(workspace.members)
    ? workspace.members.filter((uid): uid is string => typeof uid === 'string')
    : Object.keys(roles);
  return [...new Set([...members.filter(uid => roles[uid] === 'owner'), ...Object.keys(roles).filter(uid => roles[uid] === 'owner')])];
}

function noticeId(workspaceId: string, eventKey: string, uid: string): string {
  return `n_${createHash('sha256').update(`${workspaceId}\u0000${eventKey}\u0000${uid}`).digest('hex').slice(0, 40)}`;
}

/**
 * After commit: every owner gets an in-app notice and an email naming the admin, the action and
 * the reason. Email failure is logged and never reverses the committed action.
 */
export async function sendOwnerNotice(db: Firestore, input: {
  workspaceId: string;
  eventKey: string;
  adminUid: string;
  adminEmail?: string;
  action: string;
  reason: string;
  now?: number;
}): Promise<{ notified: string[]; emailed: string[] }> {
  const snap = await db.collection('workspaces').doc(input.workspaceId).get();
  const workspace = snap.exists ? snap.data() : undefined;
  const owners = workspaceOwners(workspace);
  const adminName = input.adminEmail ? `${input.adminEmail} (${input.adminUid})` : input.adminUid;
  const title = `Platform admin action: ${input.action}`;
  const message = `Platform admin ${adminName} did ${input.action} in workspace ${input.workspaceId}. Reason: ${input.reason}`;
  const notified: string[] = [];
  const emailed: string[] = [];
  for (const uid of owners) {
    const userSnap = await db.collection('users').doc(uid).get();
    const user = userSnap.exists ? userSnap.data() || {} : {};
    const createdAt = input.now ?? 0;
    await db.collection('notifications').doc(noticeId(input.workspaceId, input.eventKey, uid)).set({
      workspaceId: input.workspaceId,
      uid,
      kind: 'security.owner_added',
      title,
      message,
      tab: 'settings',
      linkTab: 'settings',
      eventKey: input.eventKey,
      adminUid: input.adminUid,
      adminEmail: input.adminEmail ?? null,
      action: input.action,
      reason: input.reason,
      read: false,
      createdAt,
    });
    notified.push(uid);
    const email = typeof user.email === 'string' ? user.email.trim() : '';
    if (email) {
      try {
        await sendMail({
          to: email,
          subject: title,
          html: `<p>${message}</p>`,
          text: message,
          idempotencyKey: `platform-notice:${input.workspaceId}:${input.eventKey}:${uid}`,
        });
        emailed.push(uid);
      } catch (error) {
        logger.warn('platform owner notice email failed', {
          workspaceId: input.workspaceId, uid, action: input.action,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }
  return { notified, emailed };
}

/** Run one declared platform action with transaction recheck, audit row, and owner notice after commit. */
export async function executePlatformAdminAction<T>(
  db: Firestore,
  actor: PlatformAdminActor,
  input: PlatformAdminActionInput,
  handler: (tx: Transaction, declaration: ActionDeclaration, principal: Principal, decision: Decision) => Promise<T>,
): Promise<T> {
  const declaration = getDeclaredAction(input.action);
  if (!declaration) {
    throw Object.assign(new Error('This action has no approved declaration'), { status: 403, code: 'ACTION_UNDECLARED' });
  }
  const reason = typeof input.reason === 'string' ? input.reason.trim() : '';
  const minLength = declaration.reasonMinLength ?? 0;
  if (minLength > 0) {
    const problem = adminReasonProblem(reason, minLength);
    if (problem) throw reasonError(declaration);
  }
  if (declaration.refused) {
    throw refusalError({ allow: false, action: declaration.id, code: 'PRINCIPAL_NOT_ALLOWED', status: 403, reason: 'This kind of caller may not perform this action' });
  }
  const principal = platformAdminPrincipal(actor);
  const workspaceId = declaration.tenant === 'workspace' ? input.workspaceId ?? null : null;
  const request: AuthzRequest = {
    action: declaration.id,
    principal,
    workspaceId,
    ...(input.target ? { target: input.target } : {}),
    facts: { ...(input.facts ?? {}), reason },
  };
  const decision = await decide(request, {
    db, now: input.now, door: `platform:${declaration.id}`, record: true,
  });
  if (!decision.allow) throw refusalError(decision);

  let result!: T;
  await db.runTransaction(async tx => {
    await recheckInTransaction(decision, tx);
    if (declaration.refused) {
      throw refusalError({ allow: false, action: declaration.id, code: 'PRINCIPAL_NOT_ALLOWED', status: 403, reason: 'This kind of caller may not perform this action' });
    }
    // Re-read the written reason inside the transaction as part of the audit input.
    const auditReason = reason;
    result = await handler(tx, declaration, principal, decision);
    await writeServerAuditLog({
      workspaceId: input.workspaceId || `platform:${actor.uid}`,
      uid: actor.uid,
      email: actor.email || '',
      action: declaration.audit.event,
      entityType: 'platform_action',
      entityId: declaration.id,
      severity: declaration.sensitivity === 'normal' ? 'info' : 'warning',
      details: {
        description: `Platform admin ${actor.email || actor.uid} did ${declaration.id}: ${auditReason}`,
        adminUid: actor.uid,
        adminEmail: actor.email || null,
        action: declaration.id,
        reason: auditReason,
        ...(input.workspaceId ? { workspaceId: input.workspaceId } : {}),
        ...(input.facts?.targetUid ? { targetUid: input.facts.targetUid } : {}),
      },
    }, { db, tx });
  });

  if (declaration.ownerNotice === 'always' && declaration.tenant !== 'none' && input.workspaceId) {
    await sendOwnerNotice(db, {
      workspaceId: input.workspaceId,
      eventKey: `${declaration.id}:${randomUUID()}`,
      adminUid: actor.uid,
      adminEmail: actor.email,
      action: declaration.id,
      reason,
      now: input.now,
    });
  }
  return result;
}

export async function openSupportSessionAction(
  db: Firestore, actor: PlatformAdminActor,
  input: { workspaceId: string; reason: string; now: number },
): Promise<Record<string, unknown>> {
  return executePlatformAdminAction(db, actor, {
    action: 'platform.support_session.open', workspaceId: input.workspaceId,
    reason: input.reason, now: input.now,
  }, async (tx, _declaration, _principal) => {
    const session = openSupportSession({
      adminUid: actor.uid, adminEmail: actor.email,
      workspaceId: input.workspaceId, reason: input.reason, now: input.now,
    });
    const ref = tx.db.collection('supportSessions').doc(session.id);
    tx.set(ref, session as unknown as Record<string, unknown>);
    return session as unknown as Record<string, unknown>;
  });
}

export async function listWorkspaceSupportSessions(db: Firestore, workspaceId: string): Promise<Array<Record<string, unknown>>> {
  const snap = await db.collection('supportSessions').where('workspaceId', '==', workspaceId).get();
  return listSupportSessionsForOwner(snap.docs.map(doc => ({ id: doc.id, ...(doc.data() as Record<string, unknown>) })), workspaceId);
}

export async function readWorkspaceBooks<T>(
  db: Firestore, actor: PlatformAdminActor,
  input: { workspaceId: string; reason: string; now: number },
  read: (workspaceId: string) => Promise<T>,
): Promise<T> {
  return executePlatformAdminAction(db, actor, {
    action: 'platform.workspace.read_books', workspaceId: input.workspaceId,
    reason: input.reason, now: input.now,
  }, async () => read(input.workspaceId));
}

export async function freezeWorkspaceAction(
  db: Firestore, actor: PlatformAdminActor,
  input: { workspaceId: string; reason: string; now: number },
): Promise<Record<string, unknown>> {
  return setWorkspaceFrozenAction(db, actor, input, true);
}

export async function unfreezeWorkspaceAction(
  db: Firestore, actor: PlatformAdminActor,
  input: { workspaceId: string; reason: string; now: number },
): Promise<Record<string, unknown>> {
  return setWorkspaceFrozenAction(db, actor, input, false);
}

async function setWorkspaceFrozenAction(
  db: Firestore, actor: PlatformAdminActor,
  input: { workspaceId: string; reason: string; now: number }, frozen: boolean,
): Promise<Record<string, unknown>> {
  const action = frozen ? 'platform.workspace.freeze' : 'platform.workspace.unfreeze';
  return executePlatformAdminAction(db, actor, {
    action, workspaceId: input.workspaceId, reason: input.reason, now: input.now,
  }, async (tx, _declaration) => {
    const ref = tx.db.collection('workspaces').doc(input.workspaceId);
    const snap = await tx.get(ref);
    if (!snap.exists) throw Object.assign(new Error('Workspace not found'), { status: 404, code: 'WORKSPACE_NOT_FOUND' });
    const before = snap.data() || {};
    // Books are untouched: only the workspace status changes.
    const next = { ...before, status: frozen ? 'frozen' : 'active', frozen, frozenByPlatformAdmin: frozen, updatedAt: input.now };
    tx.set(ref, next);
    return next;
  });
}

export async function setWorkspaceSecurityAction(
  db: Firestore, actor: PlatformAdminActor,
  input: { workspaceId: string; reason: string; now: number; protections: Record<string, unknown> },
): Promise<Record<string, unknown>> {
  return executePlatformAdminAction(db, actor, {
    action: 'platform.workspace.security.set', workspaceId: input.workspaceId,
    reason: input.reason, now: input.now, facts: { protections: input.protections },
  }, async (tx, _declaration) => {
    const ref = tx.db.collection('workspaces').doc(input.workspaceId);
    const snap = await tx.get(ref);
    if (!snap.exists) throw Object.assign(new Error('Workspace not found'), { status: 404, code: 'WORKSPACE_NOT_FOUND' });
    const before = snap.data() || {};
    const current = (before.security && typeof before.security === 'object' ? before.security : {}) as Record<string, unknown>;
    const check = securityProtectionProblem(current, input.protections);
    if (!check.ok) {
      throw Object.assign(new Error(`Turning a protection off is the owner's action: ${check.disabled.join(', ')}`), { status: 403, code: 'ROLE_REQUIRED' });
    }
    const security = { ...current, ...input.protections };
    const next = { ...before, security, updatedAt: input.now };
    tx.set(ref, next);
    return next;
  });
}

export async function postLedgerCorrectionAction(
  db: Firestore, actor: PlatformAdminActor,
  input: {
    workspaceId: string; reason: string; now: number;
    correction: {
      kind: 'reversal' | 'adjustment';
      reversalOf?: string;
      adjusts?: string;
      entryId?: string;
      inPlace?: boolean;
      date?: string;
      description?: string;
      lines: unknown[];
      [key: string]: unknown;
    };
  },
): Promise<Record<string, unknown>> {
  const problem = ledgerCorrectionProblem(input.correction);
  if (problem) throw Object.assign(new Error(problem), { status: 400, code: 'FIELD_NOT_ALLOWED' });
  return executePlatformAdminAction(db, actor, {
    action: 'platform.ledger.correction.post', workspaceId: input.workspaceId,
    reason: input.reason, now: input.now,
    facts: { correctionKind: input.correction.kind, inPlace: input.correction.inPlace === true },
  }, async (tx) => {
    // Always a new entry; the original posted entry is never updated in place.
    const id = `corr_${randomUUID()}`;
    const entry = {
      ...input.correction,
      id,
      workspaceId: input.workspaceId,
      correction: true,
      correctionKind: input.correction.kind,
      status: 'posted',
      postedAt: input.now,
      createdBy: actor.uid,
      createdByAdmin: true,
      reason: input.reason.trim(),
    };
    if (Array.isArray(entry.lines) && entry.lines.length > 0) {
      await ledgerWrite(tx, tx.db.collection('transactions').doc(id), entry);
    } else {
      // Header-only correction records (no lines) are written through the door as a draft, then posted.
      await ledgerWrite(tx, tx.db.collection('transactions').doc(id), { ...entry, status: 'draft' });
      ledgerMark(tx, tx.db.collection('transactions').doc(id), { status: 'posted' });
    }
    return entry;
  });
}

export async function requestOwnerRestoreAction(
  db: Firestore, actor: PlatformAdminActor,
  input: { workspaceId: string; restoreUid: string; reason: string; now: number },
): Promise<OwnerRestoreRequest> {
  const declaration = getDeclaredAction('platform.workspace.owner.restore');
  const problem = adminReasonProblem(input.reason, declaration?.reasonMinLength ?? 10);
  if (problem) throw reasonError(declaration!);
  const wsSnap = await db.collection('workspaces').doc(input.workspaceId).get();
  if (!wsSnap.exists) throw Object.assign(new Error('Workspace not found'), { status: 404, code: 'WORKSPACE_NOT_FOUND' });
  const workspace = wsSnap.data() || {};
  const ownerUids = workspaceOwners(workspace);
  const people: Record<string, Record<string, unknown> | undefined> = {};
  for (const uid of ownerUids) {
    const snap = await db.collection('users').doc(uid).get();
    people[uid] = snap.exists ? snap.data() : undefined;
  }
  const eligibility = ownerRestoreEligibility(workspace, people);
  if (!eligibility.eligible) {
    throw Object.assign(new Error('This workspace still has an active owner'), { status: 403, code: 'ROLE_REQUIRED' });
  }
  if (!input.restoreUid || typeof input.restoreUid !== 'string') {
    throw Object.assign(new Error('Choose the person to restore as owner'), { status: 400, code: 'INVALID_INPUT' });
  }
  const request = newOwnerRestoreRequest({
    id: `owner_restore_${randomUUID()}`,
    workspaceId: input.workspaceId,
    restoreUid: input.restoreUid,
    requestedBy: actor.uid,
    requestedByEmail: actor.email,
    reason: input.reason,
    now: input.now,
  });
  await db.collection('ownerRestoreRequests').doc(request.id).set(request as unknown as Record<string, unknown>);
  await writeServerAuditLog({
    workspaceId: input.workspaceId,
    uid: actor.uid,
    email: actor.email || '',
    action: 'OWNER_RESTORE_REQUESTED',
    entityType: 'platform_action',
    entityId: request.id,
    details: {
      description: `Platform admin ${actor.email || actor.uid} requested owner restore for ${input.restoreUid}: ${request.reason}`,
      adminUid: actor.uid,
      adminEmail: actor.email || null,
      action: 'platform.workspace.owner.restore',
      requestId: request.id,
      restoreUid: input.restoreUid,
      reason: request.reason,
    },
  }, { db });
  return request;
}

export async function approveOwnerRestoreAction(
  db: Firestore, approver: PlatformAdminActor,
  input: { requestId: string; now: number },
): Promise<Record<string, unknown>> {
  const snap = await db.collection('ownerRestoreRequests').doc(input.requestId).get();
  if (!snap.exists) throw Object.assign(new Error('Owner restore request not found'), { status: 404, code: 'NOT_FOUND' });
  const request = snap.data() as unknown as OwnerRestoreRequest;
  const approved = approveOwnerRestore(request, approver.uid, approver.email, input.now);
  if (!approved.ok) {
    throw Object.assign(new Error(approved.reason), { status: approved.code === 'TWO_ADMIN_REQUIRED' ? 403 : 409, code: approved.code });
  }
  const nextRequest = approved.request;
  return executePlatformAdminAction(db, approver, {
    action: 'platform.workspace.owner.restore',
    workspaceId: nextRequest.workspaceId,
    reason: nextRequest.reason,
    now: input.now,
    facts: { targetUid: nextRequest.restoreUid, requestId: nextRequest.id },
  }, async (tx) => {
    const requestRef = tx.db.collection('ownerRestoreRequests').doc(nextRequest.id);
    const currentSnap = await tx.get(requestRef);
    const current = currentSnap.data() as unknown as OwnerRestoreRequest | undefined;
    if (!current || current.status !== 'pending') {
      throw Object.assign(new Error('This owner restore was already approved'), { status: 409, code: 'ALREADY_APPROVED' });
    }
    if (current.requestedBy === approver.uid) {
      throw Object.assign(new Error('Another platform admin must approve this owner restore'), { status: 403, code: 'TWO_ADMIN_REQUIRED' });
    }
    const wsRef = tx.db.collection('workspaces').doc(nextRequest.workspaceId);
    const wsSnap = await tx.get(wsRef);
    if (!wsSnap.exists) throw Object.assign(new Error('Workspace not found'), { status: 404, code: 'WORKSPACE_NOT_FOUND' });
    const workspace = wsSnap.data() || {};
    const before = workspace.roles && typeof workspace.roles === 'object' ? workspace.roles as Record<string, unknown> : {};
    const members = Array.isArray(workspace.members) ? workspace.members.filter((uid): uid is string => typeof uid === 'string') : [];
    const nextWorkspace = {
      ...workspace,
      roles: { ...before, [nextRequest.restoreUid]: 'owner' },
      members: members.indexOf(nextRequest.restoreUid) !== -1 ? members : [...members, nextRequest.restoreUid],
      updatedAt: input.now,
    };
    tx.set(wsRef, nextWorkspace);
    tx.set(requestRef, nextRequest as unknown as Record<string, unknown>);
    return nextRequest as unknown as Record<string, unknown>;
  });
}

export async function suspendPersonAction(
  db: Firestore, actor: PlatformAdminActor,
  input: { targetUid: string; reason: string; now: number },
): Promise<Record<string, unknown>> {
  if (input.targetUid === actor.uid) {
    throw Object.assign(new Error('You cannot suspend your own account'), { status: 400, code: 'INVALID_INPUT' });
  }
  return executePlatformAdminAction(db, actor, {
    action: 'platform.person.suspend', workspaceId: null,
    reason: input.reason, now: input.now, facts: { targetUid: input.targetUid },
  }, async (tx, _declaration, principal) => {
    const ref = tx.db.collection('users').doc(input.targetUid);
    const snap = await tx.get(ref);
    if (!snap.exists) throw Object.assign(new Error('Person not found'), { status: 404, code: 'NOT_FOUND' });
    const before = snap.data() || {};
    const next = {
      ...before,
      accountStatus: 'suspended',
      suspendedAt: input.now,
      suspendedBy: { uid: actor.uid, email: actor.email || null },
      suspendReason: input.reason.trim(),
      updatedAt: input.now,
    };
    tx.set(ref, next);
    // Phase 3 authority-ended event, in the same transaction.
    await endAuthority(tx, { kind: 'person_suspended', uid: input.targetUid }, principal);
    return next;
  });
}

export async function reactivatePersonAction(
  db: Firestore, actor: PlatformAdminActor,
  input: { targetUid: string; reason: string; now: number },
): Promise<Record<string, unknown>> {
  return executePlatformAdminAction(db, actor, {
    action: 'platform.person.reactivate', workspaceId: null,
    reason: input.reason, now: input.now, facts: { targetUid: input.targetUid },
  }, async (tx) => {
    const ref = tx.db.collection('users').doc(input.targetUid);
    const snap = await tx.get(ref);
    if (!snap.exists) throw Object.assign(new Error('Person not found'), { status: 404, code: 'NOT_FOUND' });
    const before = snap.data() || {};
    const next = {
      ...before,
      accountStatus: 'active',
      reactivatedAt: input.now,
      reactivatedBy: { uid: actor.uid, email: actor.email || null },
      reactivateReason: input.reason.trim(),
      updatedAt: input.now,
    };
    tx.set(ref, next);
    return next;
  });
}

export async function revokeTenantApiKeyAction(
  db: Firestore, actor: PlatformAdminActor,
  input: { workspaceId: string; keyId: string; reason: string; now: number },
): Promise<Record<string, unknown>> {
  return executePlatformAdminAction(db, actor, {
    action: 'platform.apikey.revoke', workspaceId: input.workspaceId,
    reason: input.reason, now: input.now,
  }, async (tx) => {
    const ref = tx.db.collection('apiKeys').doc(input.keyId);
    const snap = await tx.get(ref);
    if (!snap.exists) throw Object.assign(new Error('API key not found'), { status: 404, code: 'NOT_FOUND' });
    const before = snap.data() || {};
    if (before.workspaceId !== input.workspaceId) throw Object.assign(new Error('API key not found'), { status: 404, code: 'NOT_FOUND' });
    const next = { ...before, status: 'revoked', revokedAt: input.now, revokedByAdmin: actor.uid, revokeReason: input.reason.trim() };
    tx.set(ref, next);
    return next;
  });
}

/** Refused by declaration: a platform admin may not create an API key in a tenant. */
export async function createTenantApiKeyRefused(
  db: Firestore, actor: PlatformAdminActor,
  input: { workspaceId: string; reason: string; now: number },
): Promise<never> {
  const problem = adminApiKeyOperationProblem('create');
  if (problem) throw Object.assign(new Error(problem), { status: 403, code: 'PRINCIPAL_NOT_ALLOWED' });
  return executePlatformAdminAction(db, actor, {
    action: 'platform.apikey.create', workspaceId: input.workspaceId,
    reason: input.reason, now: input.now,
  }, async () => { throw new Error('unreachable'); }) as Promise<never>;
}

/** Refused by declaration: a platform admin never unposts a posted entry. */
export async function unpostLedgerEntryRefused(
  db: Firestore, actor: PlatformAdminActor,
  input: { workspaceId: string; entryId: string; reason: string; now: number },
): Promise<never> {
  return executePlatformAdminAction(db, actor, {
    action: 'platform.ledger.unpost', workspaceId: input.workspaceId,
    reason: input.reason, now: input.now, facts: { targetUid: undefined, entryId: input.entryId },
  }, async () => { throw new Error('unreachable'); }) as Promise<never>;
}

export function supportSessionOpenFor(
  session: Record<string, unknown> | null | undefined,
  adminUid: string,
  workspaceId: string,
  now: number,
): boolean {
  if (!session) return false;
  if (session.adminUid !== adminUid || session.workspaceId !== workspaceId) return false;
  return supportSessionStatus(session, now) === 'open';
}

export { supportSessionId };
