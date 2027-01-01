/**
 * FLO-Q (#1456): emergency access — the request, the second signature, the revocation and the listing.
 *
 * Split out of `floQualityService` for one reason: approval has to be a transaction that re-reads the
 * grant, validates it and writes the approval as one unit (a revoke that lands between the read and
 * the write must not be overwritten), and keeping that next to the storage code made the service too
 * large to review.
 */
import { randomUUID } from 'node:crypto';
import type { Firestore } from '../db/firestore';
import { writeServerAuditLog } from './auditLogService';
import {
  emergencyRequestProblems, emergencyState,
  type EmergencyGrant, type EmergencyReason, type EmergencyRequest,
} from '../../lib/floQuality/access';
import { FLO_COLLECTIONS, logFloAccess, stageFloAccess } from './floQualityService';
import { assertPlatformAdminAuthority } from '../../areas/platform/server/platformAdminDirectory';

/** The state a grant is in now; `active` only inside its approved window. */
export { emergencyState };

/**
 * Open a time-boxed, read-only emergency request. It starts *pending* and reveals nothing: a second,
 * different signed-in admin has to approve it (see `approveEmergencyGrant`). Nobody can name their own
 * approver, so one admin cannot manufacture the second signature. It never enables recording.
 */
export async function createEmergencyGrant(db: Firestore, input: EmergencyRequest & {
  actorUid: string; actorEmail: string;
}): Promise<EmergencyGrant> {
  const problems = emergencyRequestProblems({ ...input, userId: input.actorUid });
  if (problems.length) {
    throw Object.assign(new Error(problems.map(p => p.message).join(' ')), { status: 400, code: 'INVALID_EMERGENCY_REQUEST', problems });
  }
  // The HTTP route also checks the session, but this service is a trust boundary for direct
  // callers too. Verify the current directory grant rather than trusting an uid/email pair.
  await assertPlatformAdminAuthority(db, { uid: input.actorUid, email: input.actorEmail });
  const now = new Date();
  const id = `emergency-${randomUUID()}`;
  const grant: EmergencyGrant = {
    id, workspaceId: input.workspaceId, ...(input.resource ? { resource: input.resource } : {}),
    actorUid: input.actorUid, reason: input.reason as EmergencyReason, ticket: input.ticket.trim(),
    justification: input.justification.trim(), createdAt: now.toISOString(),
    // A placeholder window: the real one starts when the second admin approves.
    expiresAt: new Date(now.getTime() + input.minutes * 60_000).toISOString(), minutes: input.minutes,
    status: 'pending_approval', readOnly: true, exportsAllowed: false, mayEnableRecording: false, usedCount: 0,
  };
  await db.collection(FLO_COLLECTIONS.emergencyAccess).doc(id).set({ ...grant });
  await logFloAccess(db, {
    actorUid: input.actorUid, actorEmail: input.actorEmail, mode: 'emergency', action: 'create_emergency',
    workspaceId: input.workspaceId, grantId: id, purpose: `${input.ticket.trim()} (waiting for a second admin)`,
    ...(input.resource ? { resource: input.resource } : {}),
  });
  await writeServerAuditLog({
    workspaceId: input.workspaceId, uid: input.actorUid, email: input.actorEmail, action: 'flo.emergency_access_created',
    entityType: 'floQuality', entityId: id,
    details: { description: `Emergency Flo access requested for ${input.minutes} minutes; ticket ${input.ticket.trim()}`, before: null, after: { reason: input.reason, status: grant.status } },
  }, { db });
  return grant;
}

/**
 * The second signature. Only a signed-in admin who is *not* the requester can approve, and only their
 * own session supplies the identity — the requester never names the approver. Approval starts the
 * time-boxed window (`expiresAt` is recomputed from the approval moment) and is logged twice: the
 * hash-chained access history and the server audit log.
 *
 * The read and the write are one transaction. A revoke (or an expiry) that lands in between is seen by
 * the retried read and refused, so an approval can never resurrect a grant that was taken away. Both log lines are
 * part of it: when either cannot be written nothing is approved, and trying again approves and logs.
 */
export async function approveEmergencyGrant(db: Firestore, input: {
  id: string; approverUid: string; approverEmail: string;
}): Promise<EmergencyGrant> {
  const ref = db.collection(FLO_COLLECTIONS.emergencyAccess).doc(input.id);
  return db.runTransaction(async tx => {
    // Approve on the same transaction snapshot as the grant and both audit writes. A route
    // middleware check alone could be stale by the time this mutation commits.
    await assertPlatformAdminAuthority(db, { uid: input.approverUid, email: input.approverEmail }, tx);
    const snap = await tx.get(ref);
    if (!snap.exists) throw Object.assign(new Error('Grant not found'), { status: 404, code: 'GRANT_NOT_FOUND' });
    const grant = snap.data() as unknown as EmergencyGrant;
    if (grant.actorUid === input.approverUid) {
      throw Object.assign(new Error('A second admin must approve this access.'), { status: 403, code: 'APPROVER_MUST_DIFFER' });
    }
    const state = emergencyState(grant);
    if (state === 'revoked') throw Object.assign(new Error('This grant was revoked'), { status: 409, code: 'GRANT_REVOKED' });
    if (state === 'expired') throw Object.assign(new Error('This grant has expired; open a new one'), { status: 409, code: 'GRANT_EXPIRED' });
    // Approving twice keeps the first approval (and its window) rather than extending access, and is not logged twice.
    if (state === 'active') return { ...grant, status: 'active' as const };
    const now = new Date();
    const next = {
      ...grant,
      status: 'active' as const,
      approvedByUid: input.approverUid,
      approvedAt: now.toISOString(),
      expiresAt: new Date(now.getTime() + Number(grant.minutes ?? 0) * 60_000).toISOString(),
    };
    await stageFloAccess(db, tx, {
      actorUid: input.approverUid, actorEmail: input.approverEmail, mode: 'emergency', action: 'approve_emergency',
      workspaceId: grant.workspaceId, grantId: input.id, purpose: `approved ${grant.ticket}`,
      ...(grant.resource ? { resource: grant.resource } : {}),
    });
    tx.set(ref, next);
    await writeServerAuditLog({
      workspaceId: grant.workspaceId, uid: input.approverUid, email: input.approverEmail, action: 'flo.emergency_access_approved',
      entityType: 'floQuality', entityId: input.id,
      details: { description: `Emergency Flo access approved for ${grant.minutes} minutes; ticket ${grant.ticket}`, before: null, after: { approvedByUid: input.approverUid } },
    }, { db, tx });
    return next;
  });
}

export async function revokeEmergencyGrant(db: Firestore, input: {
  id: string; actorUid: string; actorEmail: string; reason?: string;
}): Promise<void> {
  await assertPlatformAdminAuthority(db, { uid: input.actorUid, email: input.actorEmail });
  const ref = db.collection(FLO_COLLECTIONS.emergencyAccess).doc(input.id);
  const snap = await ref.get();
  if (!snap.exists) throw Object.assign(new Error('Grant not found'), { status: 404 });
  const grant = snap.data() as unknown as EmergencyGrant;
  await ref.set({ status: 'revoked', revokedAt: new Date().toISOString(), revocationReason: input.reason ?? 'revoked by an admin', updatedAt: new Date().toISOString() }, { merge: true });
  await logFloAccess(db, {
    actorUid: input.actorUid, actorEmail: input.actorEmail, mode: 'emergency', action: 'revoke_emergency',
    workspaceId: grant.workspaceId, grantId: input.id, purpose: input.reason ?? 'revoked',
  });
}

export async function listEmergencyGrants(db: Firestore, workspaceId?: string): Promise<Array<Record<string, unknown>>> {
  const snap = workspaceId
    ? await db.collection(FLO_COLLECTIONS.emergencyAccess).where('workspaceId', '==', workspaceId).limit(200).get()
    : await db.collection(FLO_COLLECTIONS.emergencyAccess).limit(200).get();
  return snap.docs.map(doc => {
    const data = doc.data() as Record<string, unknown>;
    return { ...data, state: emergencyState(data as unknown as EmergencyGrant) };
  });
}

