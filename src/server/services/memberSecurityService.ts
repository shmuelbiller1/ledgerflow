/**
 * Authoritative workspace member security snapshot (`#945` / `S-21`).
 *
 * Supplies `AccessReviewPanel` and the Audit Evidence Pack with server-verified
 * `lastSignInAt`, `mfaEnrolled`, and `email` per workspace member so access reviews
 * do not misreport older sign-ins when `auditLogs` exceeds the browser's 500-entry
 * window, and so owners/accountants can see cross-member two-step enrollment status.
 */
import { accessPeople } from '../../lib/accessReview';
import { HttpError, type RequestUser } from '../auth/requestUser';
import { isWorkspaceMemberData, type Firestore } from '../db/firestore';
import { roleInWorkspace } from '../middleware/requireLedgerWriter';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ACCESS_REVIEW_ROLES = new Set(['owner', 'accountant']);

export interface MemberSecuritySnapshot {
  uid: string;
  email: string | null;
  lastSignInAt: string | null;
  mfaEnrolled: boolean | null;
}

interface AuthSchemaCapabilities {
  hasAuthUsers: boolean;
  hasLastSignInAt: boolean;
  hasMfaFactors: boolean;
}

let cachedAuthCaps: Promise<AuthSchemaCapabilities> | null = null;

function inspectAuthSchema(db: Firestore): Promise<AuthSchemaCapabilities> {
  if (!db.pool || typeof db.pool.query !== 'function') {
    return Promise.resolve({ hasAuthUsers: false, hasLastSignInAt: false, hasMfaFactors: false });
  }
  cachedAuthCaps ??= db.pool
    .query<{ table_name: string; column_name: string }>(
      `select table_name, column_name
         from information_schema.columns
        where table_schema = 'auth'
          and table_name in ('users', 'mfa_factors')`,
    )
    .then(res => {
      const userCols = new Set(res.rows.filter(r => r.table_name === 'users').map(r => r.column_name));
      const mfaCols = new Set(res.rows.filter(r => r.table_name === 'mfa_factors').map(r => r.column_name));
      return {
        hasAuthUsers: userCols.has('id'),
        hasLastSignInAt: userCols.has('last_sign_in_at'),
        hasMfaFactors: mfaCols.has('user_id') && mfaCols.has('status'),
      };
    })
    .catch(() => {
      cachedAuthCaps = null;
      return { hasAuthUsers: false, hasLastSignInAt: false, hasMfaFactors: false };
    });
  return cachedAuthCaps;
}

function toIsoOrNull(value: unknown): string | null {
  if (!value) return null;
  const parsed = value instanceof Date ? value : new Date(String(value));
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

function newerIso(a: string | null, b: string | null): string | null {
  if (!a) return b;
  if (!b) return a;
  return Date.parse(b) > Date.parse(a) ? b : a;
}

export async function getWorkspaceMemberSecurity(
  db: Firestore,
  workspaceId: string,
  caller: RequestUser,
): Promise<Record<string, MemberSecuritySnapshot>> {
  const trimmedWsId = String(workspaceId || '').trim();
  if (!trimmedWsId) {
    throw new HttpError('Workspace ID is required', 400);
  }

  const wsSnap = await db.collection('workspaces').doc(trimmedWsId).get();
  if (!wsSnap.exists) {
    throw new HttpError('Workspace not found', 404);
  }
  const wsData = wsSnap.data() || {};
  if (!isWorkspaceMemberData(wsData, caller, trimmedWsId)) {
    throw new HttpError('Forbidden', 403);
  }
  const callerRole = roleInWorkspace(wsData, caller.uid);
  if (!caller.admin && !ACCESS_REVIEW_ROLES.has(callerRole)) {
    throw new HttpError('Only owners and accountants may inspect workspace member security', 403);
  }

  const ownerUid = typeof wsData.uid === 'string' ? wsData.uid : '';
  const members = Array.isArray(wsData.members)
    ? wsData.members.filter((m): m is string => typeof m === 'string')
    : [];
  const roles: Record<string, string> = {};
  if (wsData.roles && typeof wsData.roles === 'object') {
    for (const [k, v] of Object.entries(wsData.roles as Record<string, unknown>)) {
      if (typeof v === 'string') roles[k] = v;
    }
  }

  const uids = accessPeople({ ownerUid, members, roles });
  const snapshots: Record<string, MemberSecuritySnapshot> = {};
  for (const uid of uids) {
    snapshots[uid] = { uid, email: null, lastSignInAt: null, mfaEnrolled: null };
  }
  if (uids.length === 0) return snapshots;

  const caps = await inspectAuthSchema(db);
  const uuidUids = uids.filter(uid => UUID_RE.test(uid));

  if (caps.hasAuthUsers && uuidUids.length > 0) {
    const selectLast = caps.hasLastSignInAt ? ', u.last_sign_in_at' : '';
    const userRes = await db.pool.query<{ id: string; email?: string | null; last_sign_in_at?: unknown }>(
      `select u.id::text as id, u.email${selectLast}
         from auth.users u
        where u.id = any($1::uuid[])`,
      [uuidUids],
    );
    for (const row of userRes.rows) {
      const snap = snapshots[row.id];
      if (!snap) continue;
      if (typeof row.email === 'string' && row.email.trim()) {
        snap.email = row.email.trim();
      }
      if (caps.hasLastSignInAt) {
        snap.lastSignInAt = newerIso(snap.lastSignInAt, toIsoOrNull(row.last_sign_in_at));
      }
      if (caps.hasMfaFactors) {
        snap.mfaEnrolled = false;
      }
    }

    if (caps.hasMfaFactors) {
      const mfaRes = await db.pool.query<{ user_id: string }>(
        `select distinct f.user_id::text as user_id
           from auth.mfa_factors f
          where f.user_id = any($1::uuid[])
            and f.status = 'verified'`,
        [uuidUids],
      );
      for (const row of mfaRes.rows) {
        const snap = snapshots[row.user_id];
        if (snap) snap.mfaEnrolled = true;
      }
    }
  }

  // Also check full server-side `loginAudits` (unbounded by the browser's 500-row `auditLogs` cap)
  await Promise.all(
    uids.map(async uid => {
      try {
        const latestLogin = await db
          .collection('loginAudits')
          .where('uid', '==', uid)
          .where('event', '==', 'login')
          .orderBy('timestamp', 'desc')
          .limit(1)
          .get();
        if (!latestLogin.empty) {
          const data = latestLogin.docs[0].data();
          const snap = snapshots[uid];
          if (snap) {
            snap.lastSignInAt = newerIso(snap.lastSignInAt, toIsoOrNull(data.timestamp));
            if (!snap.email && typeof data.email === 'string' && data.email.trim()) {
              snap.email = data.email.trim();
            }
          }
        }
      } catch {
        // Best-effort enrichment if loginAudits is unavailable in a minimal test harness.
      }
    }),
  );

  return snapshots;
}
