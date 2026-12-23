/**
 * #1335 E12: data-rights request handling.
 *
 * Requests are recorded with an audit trail. A personal-data export reuses the existing
 * `collectPersonalData` service and requires an explicit confirmation. Account deletion reuses the
 * existing `deleteAccount` service; it is platform-admin-only, requires an exact confirmation, and
 * refuses when another owner/member blocks it. Nothing here runs on production data by itself.
 */
import crypto from 'node:crypto';
import type { Firestore } from '../db/firestore';
import { authAdmin } from '../auth/supabaseAuth';
import { collectPersonalData } from './personalDataService';
import { AccountDeletionBlocked, deleteAccount } from './accountDeletionService';
import { writeServerAuditLog } from './auditLogService';

export const EXPORT_CONFIRMATION = 'EXPORT PERSONAL DATA';
export const DELETE_CONFIRMATION = 'DELETE ACCOUNT';
const REQUEST_TYPES = ['access', 'export', 'deletion', 'rectification'] as const;
const STATUSES = ['open', 'in_review', 'completed', 'rejected'] as const;
export const IDENTITY_METHODS = ['signed_in_session', 'verified_email', 'support_ticket'] as const;
type RequestType = (typeof REQUEST_TYPES)[number];
type RequestStatus = (typeof STATUSES)[number];
type IdentityMethod = (typeof IDENTITY_METHODS)[number];
const ID_SHAPE = /^[A-Za-z0-9_.:-]{1,200}$/;

function httpError(status: number, message: string, code?: string): Error {
  return Object.assign(new Error(message), { status, ...(code ? { code } : {}) });
}

export interface DataRightsIdentityVerification {
  method: IdentityMethod;
  /** How the operator checked the subject: session id, verified email or support ticket reference. */
  reference: string;
}

export interface DataRightsHistoryEntry {
  at: string; by: { uid: string; email: string }; status: RequestStatus; note: string;
}

export interface DataRightsRequest {
  id: string;
  subjectUid: string;
  subjectEmail: string;
  type: RequestType;
  status: RequestStatus;
  reason: string;
  note: string;
  identityVerification: DataRightsIdentityVerification;
  createdBy: { uid: string; email: string };
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
  history: DataRightsHistoryEntry[];
}

export async function listDataRightsRequests(
  db: Firestore,
  filters: { status?: string; subjectUid?: string; limit?: number } = {},
): Promise<DataRightsRequest[]> {
  if (filters.status && !(STATUSES as readonly string[]).includes(filters.status)) throw httpError(400, 'Invalid request status');
  if (filters.subjectUid && !ID_SHAPE.test(filters.subjectUid)) throw httpError(400, 'Invalid subject user id');
  const limit = Math.min(200, Math.max(1, Math.trunc(Number(filters.limit) || 100)));
  const col = db.collection('dataRightsRequests');
  const snap = filters.status && filters.subjectUid
    ? await col.where('status', '==', filters.status).where('subjectUid', '==', filters.subjectUid).limit(limit).get()
    : filters.status ? await col.where('status', '==', filters.status).limit(limit).get()
      : filters.subjectUid ? await col.where('subjectUid', '==', filters.subjectUid).limit(limit).get()
        : await col.limit(limit).get();
  return snap.docs.map(d => d.data() as DataRightsRequest)
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt))).slice(0, limit);
}

export async function createDataRightsRequest(
  db: Firestore, actor: { uid: string; email: string },
  input: { subjectUid: string; type: string; reason: string; note?: string; identityVerification: DataRightsIdentityVerification },
): Promise<DataRightsRequest> {
  const subjectUid = String(input.subjectUid || '').trim();
  if (!ID_SHAPE.test(subjectUid)) throw httpError(400, 'Invalid subject user id');
  if (!(REQUEST_TYPES as readonly string[]).includes(input.type)) throw httpError(400, 'Choose a valid request type');
  const reason = String(input.reason || '').trim();
  if (reason.length < 8) throw httpError(400, 'A reason of at least 8 characters is required');
  if (reason.length > 500) throw httpError(400, 'The reason is too long');
  const note = String(input.note || '').trim();
  if (note.length > 2000) throw httpError(400, 'The note can be at most 2000 characters');
  const verificationMethod = String(input.identityVerification?.method || '').trim();
  if (!(IDENTITY_METHODS as readonly string[]).includes(verificationMethod)) {
    throw httpError(400, 'Record how the subject’s identity was verified');
  }
  const verificationReference = String(input.identityVerification?.reference || '').trim();
  if (!verificationReference || verificationReference.length > 200) {
    throw httpError(400, 'Add a reference of 1 to 200 characters for the identity verification');
  }
  const identityVerification: DataRightsIdentityVerification = {
    method: verificationMethod as IdentityMethod,
    reference: verificationReference,
  };
  const now = new Date().toISOString();
  const id = `dr_${crypto.randomUUID()}`;
  // The verification record and its audit entry commit together: a failed audit write must not
  // leave an actionable request (with the operator's identity verification) without a trail.
  return db.runTransaction(async tx => {
    const profile = await tx.get(db.collection('users').doc(subjectUid));
    if (!profile.exists) throw httpError(404, 'No account uses this user id');
    const subjectEmail = String(profile.data()?.email || '').toLowerCase();
    const duplicate = await tx.get(db.collection('dataRightsRequests').where('subjectUid', '==', subjectUid).where('type', '==', input.type).limit(10));
    if (duplicate.docs.some(d => ['open', 'in_review'].includes(String((d.data() as DataRightsRequest).status)))) {
      throw httpError(409, 'There is already an open request of this type for this person');
    }
    const record: DataRightsRequest = {
      id, subjectUid, subjectEmail, type: input.type as RequestType, status: 'open',
      reason, note, identityVerification, createdBy: { uid: actor.uid, email: actor.email },
      createdAt: now, updatedAt: now, completedAt: null,
      history: [{ at: now, by: { uid: actor.uid, email: actor.email }, status: 'open', note: `${reason} [identity verified: ${identityVerification.method}]` }],
    };
    tx.set(db.collection('dataRightsRequests').doc(id), record);
    await writeServerAuditLog({
      workspaceId: 'system', uid: actor.uid, email: actor.email,
      action: 'DATA_RIGHTS_REQUEST_CREATED', entityType: 'dataRightsRequests', entityId: id,
      details: {
        description: `Opened a ${record.type} data-rights request for ${subjectUid}: ${reason}`,
        requestId: id, subjectUid, type: record.type,
        identityVerificationMethod: identityVerification.method, identityVerificationReference: identityVerification.reference,
      },
    }, { db, tx });
    return record;
  });
}

export async function updateDataRightsRequest(
  db: Firestore, actor: { uid: string; email: string },
  requestId: string, input: { status: string; reason: string; note?: string },
): Promise<DataRightsRequest> {
  if (!/^dr_[A-Za-z0-9_-]{8,100}$/.test(requestId)) throw httpError(400, 'Invalid request id');
  if (!(STATUSES as readonly string[]).includes(input.status)) throw httpError(400, 'Choose a valid request status');
  const reason = String(input.reason || '').trim();
  if (reason.length < 8) throw httpError(400, 'A reason of at least 8 characters is required');
  const note = String(input.note || '').trim();
  if (note.length > 2000) throw httpError(400, 'The note can be at most 2000 characters');
  const ref = db.collection('dataRightsRequests').doc(requestId);
  const snap = await ref.get();
  if (!snap.exists) throw httpError(404, 'Request not found');
  const current = snap.data() as DataRightsRequest;
  if (current.status === 'completed' || current.status === 'rejected') throw httpError(409, 'This request is already closed');
  const nextStatus = input.status as RequestStatus;
  const now = new Date().toISOString();
  const historyEntry: DataRightsHistoryEntry = { at: now, by: { uid: actor.uid, email: actor.email }, status: nextStatus, note: reason };
  const next: DataRightsRequest = {
    ...current, status: nextStatus, note: note || current.note, updatedAt: now,
    completedAt: nextStatus === 'completed' || nextStatus === 'rejected' ? now : null,
    history: [...(current.history || []), historyEntry].slice(-50),
  };
  await ref.set(next);
  await writeServerAuditLog({
    workspaceId: 'system', uid: actor.uid, email: actor.email,
    action: 'DATA_RIGHTS_REQUEST_UPDATED', entityType: 'dataRightsRequests', entityId: requestId,
    details: { description: `Data-rights request ${requestId} moved to ${nextStatus}: ${reason}`, requestId, status: nextStatus, reason },
  }, { db });
  return next;
}

/** Run the existing personal-data export after exact confirmation and close the request. */
export async function runDataRightsExport(
  db: Firestore, actor: { uid: string; email: string },
  requestId: string, confirmation: string,
): Promise<{ request: DataRightsRequest; data: Record<string, unknown> }> {
  if (confirmation !== EXPORT_CONFIRMATION) throw httpError(400, `Type "${EXPORT_CONFIRMATION}" to confirm the export`);
  if (!/^dr_[A-Za-z0-9_-]{8,100}$/.test(requestId)) throw httpError(400, 'Invalid request id');
  const ref = db.collection('dataRightsRequests').doc(requestId);
  const snap = await ref.get();
  if (!snap.exists) throw httpError(404, 'Request not found');
  const current = snap.data() as DataRightsRequest;
  if (current.type !== 'export' && current.type !== 'access') throw httpError(400, 'Only an export or access request can run a data export');
  if (current.status === 'completed' || current.status === 'rejected') throw httpError(409, 'This request is already closed');
  const data = await collectPersonalData(db, { uid: current.subjectUid, email: current.subjectEmail });
  const now = new Date().toISOString();
  const exportEntry: DataRightsHistoryEntry = { at: now, by: { uid: actor.uid, email: actor.email }, status: 'completed', note: 'Personal-data export run' };
  const next: DataRightsRequest = {
    ...current, status: 'completed', updatedAt: now, completedAt: now,
    history: [...(current.history || []), exportEntry].slice(-50),
  };
  await ref.set(next);
  await writeServerAuditLog({
    workspaceId: 'system', uid: actor.uid, email: actor.email,
    action: 'DATA_RIGHTS_EXPORT_RUN', entityType: 'dataRightsRequests', entityId: requestId,
    details: { description: `Ran the personal-data export for ${current.subjectUid} from request ${requestId}`, requestId, subjectUid: current.subjectUid },
  }, { db });
  return { request: next, data };
}

/** Deletion runs the existing audited account deletion service. Confirmation is checked first. */
export async function executeDataRightsDeletion(
  db: Firestore, actor: { uid: string; email: string }, requestId: string, confirmation: string,
  deps: { deleteSignIn?: (uid: string) => Promise<void> } = {},
): Promise<{ request: DataRightsRequest; scheduledForDeletion: string[]; left: string[] }> {
  if (confirmation !== DELETE_CONFIRMATION) throw httpError(400, `Type "${DELETE_CONFIRMATION}" to confirm the account deletion`);
  if (!/^dr_[A-Za-z0-9_-]{8,100}$/.test(requestId)) throw httpError(400, 'Invalid request id');
  const ref = db.collection('dataRightsRequests').doc(requestId);
  const snap = await ref.get();
  if (!snap.exists) throw httpError(404, 'Request not found');
  const current = snap.data() as DataRightsRequest;
  if (current.type !== 'deletion') throw httpError(400, 'Only a deletion request can delete an account');
  if (current.status === 'completed' || current.status === 'rejected') throw httpError(409, 'This request is already closed');
  const deleteSignIn = deps.deleteSignIn || ((uid: string) => authAdmin.deleteUser(uid));
  let result: { scheduledForDeletion: string[]; left: string[] };
  try {
    result = await deleteAccount(db, { uid: current.subjectUid, email: current.subjectEmail }, deleteSignIn);
  } catch (err) {
    if (err instanceof AccountDeletionBlocked) {
      throw httpError(409, err.message, 'ACCOUNT_DELETION_BLOCKED');
    }
    throw err;
  }
  const now = new Date().toISOString();
  const deletionEntry: DataRightsHistoryEntry = { at: now, by: { uid: actor.uid, email: actor.email }, status: 'completed', note: 'Account deletion executed' };
  const next: DataRightsRequest = {
    ...current, status: 'completed', updatedAt: now, completedAt: now,
    history: [...(current.history || []), deletionEntry].slice(-50),
  };
  await ref.set(next);
  await writeServerAuditLog({
    workspaceId: 'system', uid: actor.uid, email: actor.email,
    action: 'DATA_RIGHTS_ACCOUNT_DELETED', entityType: 'dataRightsRequests', entityId: requestId,
    details: {
      description: `Executed the account deletion for ${current.subjectUid} from request ${requestId}`,
      requestId, subjectUid: current.subjectUid,
      scheduledForDeletion: result.scheduledForDeletion, left: result.left,
    },
  }, { db });
  return { request: next, ...result };
}
