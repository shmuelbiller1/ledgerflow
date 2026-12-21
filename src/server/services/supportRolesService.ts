/**
 * #1335 E6: durable platform support capability assignments + the server-side capability guard.
 *
 * Authority is the directory (`admins` index or `users.role === 'admin'`) for platform admins and
 * `platformStaffRoles` for support staff. A sign-in claim is never enough on its own, matching
 * `requireAdmin`; API-key sessions are refused for platform operations.
 */
import type express from 'express';
import type { Firestore, Transaction } from '../db/firestore';
import { getDb } from '../db/firestore';
import { authAdmin } from '../auth/supabaseAuth';
import type { AuthenticatedRequest } from '../http/serverKit';
import { writeServerAuditLog } from './auditLogService';
import {
  capabilitiesFor, isSupportRole, normalizeSupportRoles,
  type SupportCapability, type SupportRole,
} from '../../lib/supportRoles';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function httpError(status: number, message: string, code?: string): Error {
  return Object.assign(new Error(message), { status, ...(code ? { code } : {}) });
}

export interface StaffAssignment {
  uid: string;
  email: string;
  roles: SupportRole[];
  status: 'active' | 'revoked';
  reason: string;
  updatedAt: string;
  updatedBy: { uid: string; email: string };
  history: Array<{ at: string; by: { uid: string; email: string }; roles: SupportRole[]; reason: string; action: 'assigned' | 'revoked' }>;
}

export interface StaffActorAccess {
  platformAdmin: boolean;
  roles: SupportRole[];
  active: boolean;
  capabilities: SupportCapability[];
}

export interface StaffAccessRequest extends AuthenticatedRequest {
  staffAccess?: StaffActorAccess;
}

/** Directory admin authority (not the JWT claim alone). */
export async function isDirectoryPlatformAdmin(db: Firestore, uid: string): Promise<boolean> {
  const [adminDoc, profileDoc] = await Promise.all([
    db.collection('admins').doc(uid).get(),
    db.collection('users').doc(uid).get(),
  ]);
  return (adminDoc.exists && adminDoc.data()?.isAdmin === true)
    || (profileDoc.exists && profileDoc.data()?.role === 'admin');
}

/** Effective capabilities for one actor, read from the authoritative directory/staff records. */
export async function loadActorAccess(db: Firestore, uid: string): Promise<StaffActorAccess> {
  const platformAdmin = await isDirectoryPlatformAdmin(db, uid);
  if (platformAdmin) {
    const capabilities = capabilitiesFor({ platformAdmin: true });
    return { platformAdmin: true, roles: [], active: true, capabilities };
  }
  const snap = await db.collection('platformStaffRoles').doc(uid).get();
  const data = snap.exists ? (snap.data() || {}) : {};
  const active = data.status === 'active';
  const roles = Array.isArray(data.roles) ? data.roles.filter(isSupportRole) : [];
  return { platformAdmin: false, roles, active, capabilities: capabilitiesFor({ platformAdmin: false, roles, active }) };
}

/** Express guard for platform operations routes. Runs after `authenticate`. */
export function requireSupportCapability(capability: SupportCapability) {
  return async (req: express.Request, res: express.Response, next: express.NextFunction): Promise<void> => {
    const user = (req as Partial<StaffAccessRequest>).user;
    if (!user?.uid) {
      res.status(401).json({ status: 'error', message: 'Sign in first.' });
      return;
    }
    if (user.developerWorkspaceId || user.firebase?.sign_in_provider === 'api-key') {
      res.status(403).json({ status: 'error', code: 'PERSON_ONLY', message: 'API keys cannot use platform operations. Sign in as a person.' });
      return;
    }
    try {
      const access = await loadActorAccess(getDb(), user.uid);
      (req as StaffAccessRequest).staffAccess = access;
      if (!access.capabilities.includes(capability)) {
        res.status(403).json({
          status: 'error',
          code: 'SUPPORT_CAPABILITY_REQUIRED',
          requiredCapability: capability,
          message: 'Your platform role does not include this support capability.',
        });
        return;
      }
      next();
    } catch (err) {
      res.status(503).json({
        status: 'error',
        message: 'Platform permissions are unavailable right now; try again.',
        detail: err instanceof Error ? err.message : undefined,
      });
    }
  };
}

/** Current active assignment for one staff member, or null. */
export async function getStaffAssignment(db: Firestore, uid: string): Promise<StaffAssignment | null> {
  if (!UUID.test(uid)) return null;
  const snap = await db.collection('platformStaffRoles').doc(uid).get();
  if (!snap.exists) return null;
  const data = snap.data() || {};
  if (data.status !== 'active') return null;
  return {
    uid,
    email: String(data.email || ''),
    roles: Array.isArray(data.roles) ? data.roles.filter(isSupportRole) : [],
    status: 'active',
    reason: String(data.reason || ''),
    updatedAt: String(data.updatedAt || ''),
    updatedBy: (data.updatedBy as StaffAssignment['updatedBy']) || { uid: '', email: '' },
    history: Array.isArray(data.history) ? (data.history as StaffAssignment['history']) : [],
  };
}

/** Bounded list of active staff assignments. */
export async function listStaffAssignments(db: Firestore, limit = 100): Promise<StaffAssignment[]> {
  const safeLimit = Math.min(200, Math.max(1, Math.trunc(Number(limit) || 100)));
  const snap = await db.collection('platformStaffRoles').where('status', '==', 'active').limit(safeLimit).get();
  return snap.docs.map(doc => {
    const data = doc.data() || {};
    return {
      uid: doc.id,
      email: String(data.email || ''),
      roles: Array.isArray(data.roles) ? data.roles.filter(isSupportRole) : [],
      status: 'active' as const,
      reason: String(data.reason || ''),
      updatedAt: String(data.updatedAt || ''),
      updatedBy: (data.updatedBy as StaffAssignment['updatedBy']) || { uid: '', email: '' },
      history: Array.isArray(data.history) ? (data.history as StaffAssignment['history']) : [],
    };
  }).sort((a, b) => (a.email || a.uid).localeCompare(b.email || b.uid));
}

async function targetEmail(db: Firestore, uid: string): Promise<string> {
  const profile = await db.collection('users').doc(uid).get();
  const profileEmail = profile.exists ? String(profile.data()?.email || '') : '';
  if (profileEmail) return profileEmail;
  try {
    return (await authAdmin.getUser(uid)).email || '';
  } catch {
    return '';
  }
}

async function stageAssignment(
  db: Firestore, t: Transaction, actor: { uid: string; email: string }, targetUid: string,
  email: string, roles: SupportRole[], reason: string, action: 'assigned' | 'revoked',
): Promise<StaffAssignment> {
  const ref = db.collection('platformStaffRoles').doc(targetUid);
  const existing = (await t.get(ref)).data() || {};
  const now = new Date().toISOString();
  const history = [
    ...(Array.isArray(existing.history) ? (existing.history as StaffAssignment['history']) : []),
    { at: now, by: actor, roles, reason, action },
  ].slice(-20);
  const record: StaffAssignment = {
    uid: targetUid,
    email: email || String(existing.email || ''),
    roles,
    status: action === 'revoked' ? 'revoked' : 'active',
    reason,
    updatedAt: now,
    updatedBy: actor,
    history,
  };
  t.set(ref, record);
  await writeServerAuditLog({
    workspaceId: 'system', uid: actor.uid, email: actor.email,
    action: action === 'assigned' ? 'STAFF_ROLES_ASSIGNED' : 'STAFF_ROLES_REVOKED',
    entityType: 'platformStaff', entityId: targetUid,
    details: {
      description: action === 'assigned'
        ? `Assigned support roles (${roles.join(', ')}) to ${record.email || targetUid}: ${reason}`
        : `Revoked support roles from ${record.email || targetUid}: ${reason}`,
      before: { roles: Array.isArray(existing.roles) ? existing.roles : [], status: existing.status || 'none' },
      after: { roles, status: record.status },
    },
  }, { db, tx: t });
  return record;
}

/** Assign (replace) the active support roles of one person. Platform-admin route only. */
export async function assignSupportRoles(
  db: Firestore, actor: { uid: string; email: string }, targetUid: string, inputRoles: unknown, reasonRaw: string,
): Promise<StaffAssignment> {
  if (!UUID.test(targetUid)) throw httpError(400, 'Invalid user id');
  const reason = String(reasonRaw || '').trim();
  if (reason.length < 8) throw httpError(400, 'A reason of at least 8 characters is required');
  if (reason.length > 500) throw httpError(400, 'The reason is too long');
  let roles: SupportRole[];
  try {
    roles = normalizeSupportRoles(inputRoles);
  } catch (err) {
    throw httpError(400, err instanceof Error ? err.message : 'Invalid support roles');
  }
  const email = await targetEmail(db, targetUid);
  if (!email) throw httpError(404, 'No account uses this user id');
  return db.runTransaction(t => stageAssignment(db, t, actor, targetUid, email, roles, reason, 'assigned'));
}

/** Revoke all support roles from one person. Platform-admin route only. */
export async function revokeSupportRoles(
  db: Firestore, actor: { uid: string; email: string }, targetUid: string, reasonRaw: string,
): Promise<StaffAssignment> {
  if (!UUID.test(targetUid)) throw httpError(400, 'Invalid user id');
  const reason = String(reasonRaw || '').trim();
  if (reason.length < 8) throw httpError(400, 'A reason of at least 8 characters is required');
  const existing = await getStaffAssignment(db, targetUid);
  if (!existing) throw httpError(404, 'This person has no active support role assignment');
  return db.runTransaction(t => stageAssignment(db, t, actor, targetUid, existing.email, [], reason, 'revoked'));
}
