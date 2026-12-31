/**
 * Authoritative workspace member security snapshot (`#945` / `S-21`).
 */
import { accessPeople } from '../../lib/accessReview';
import { HttpError, type RequestUser } from '../auth/requestUser';
import { isWorkspaceMemberData, type Firestore } from '../db/firestore';
import { roleInWorkspace } from '../middleware/requireLedgerWriter';
import { hasPlatformAdminOverride } from '../../areas/platform/server/platformAdminDirectory';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ACCESS_ROLES = new Set(['owner', 'accountant']);

export interface MemberSecuritySnapshot {
  uid: string;
  email: string | null;
  lastSignInAt: string | null;
  mfaEnrolled: boolean | null;
}

interface AuthCaps {
  users: boolean;
  lastSign: boolean;
  mfa: boolean;
}

let cachedCaps: Promise<AuthCaps> | null = null;

function inspectAuthSchema(db: Firestore): Promise<AuthCaps> {
  if (typeof db.pool?.query !== 'function') return Promise.resolve({ users: false, lastSign: false, mfa: false });
  cachedCaps ??= db.pool
    .query<{ table_name: string; column_name: string }>(
      "select table_name, column_name from information_schema.columns where table_schema = 'auth' and table_name in ('users', 'mfa_factors')",
    )
    .then(res => {
      const u = new Set(res.rows.filter(r => r.table_name === 'users').map(r => r.column_name));
      const m = new Set(res.rows.filter(r => r.table_name === 'mfa_factors').map(r => r.column_name));
      return { users: u.has('id'), lastSign: u.has('last_sign_in_at'), mfa: m.has('user_id') && m.has('status') };
    })
    .catch(() => {
      cachedCaps = null;
      return { users: false, lastSign: false, mfa: false };
    });
  return cachedCaps;
}

function toIso(v: unknown): string | null {
  if (!v) return null;
  const d = v instanceof Date ? v : new Date(String(v));
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

function newer(a: string | null, b: string | null): string | null {
  return !a ? b : !b ? a : Date.parse(b) > Date.parse(a) ? b : a;
}

export async function getWorkspaceMemberSecurity(
  db: Firestore,
  workspaceId: string,
  caller: RequestUser,
): Promise<Record<string, MemberSecuritySnapshot>> {
  const wsId = String(workspaceId || '').trim();
  if (!wsId) throw new HttpError('Workspace ID is required', 400);

  const wsSnap = await db.collection('workspaces').doc(wsId).get();
  if (!wsSnap.exists) throw new HttpError('Workspace not found', 404);
  const wsData = wsSnap.data() || {};
  if (!isWorkspaceMemberData(wsData, caller, wsId)) throw new HttpError('Forbidden', 403);
  if (!hasPlatformAdminOverride(caller) && !ACCESS_ROLES.has(roleInWorkspace(wsData, caller.uid))) {
    throw new HttpError('Only owners and accountants may inspect workspace member security', 403);
  }

  const roles: Record<string, string> = {};
  if (wsData.roles && typeof wsData.roles === 'object') {
    for (const [k, v] of Object.entries(wsData.roles as Record<string, unknown>)) if (typeof v === 'string') roles[k] = v;
  }
  const uids = accessPeople({
    ownerUid: typeof wsData.uid === 'string' ? wsData.uid : '',
    members: Array.isArray(wsData.members) ? wsData.members.filter((m): m is string => typeof m === 'string') : undefined,
    roles,
    admins: wsData.admins && typeof wsData.admins === 'object' && !Array.isArray(wsData.admins)
      ? wsData.admins as Record<string, boolean>
      : undefined,
  });

  const out: Record<string, MemberSecuritySnapshot> = {};
  for (const uid of uids) out[uid] = { uid, email: null, lastSignInAt: null, mfaEnrolled: null };
  if (uids.length === 0) return out;

  const caps = await inspectAuthSchema(db);
  const uuids = uids.filter(u => UUID_RE.test(u));

  if (caps.users && uuids.length > 0) {
    const uRes = await db.pool.query<{ id: string; email?: string | null; last_sign_in_at?: unknown }>(
      `select u.id::text as id, u.email${caps.lastSign ? ', u.last_sign_in_at' : ''} from auth.users u where u.id = any($1::uuid[])`,
      [uuids],
    );
    for (const r of uRes.rows) {
      const s = out[r.id];
      if (!s) continue;
      if (typeof r.email === 'string' && r.email.trim()) s.email = r.email.trim();
      if (caps.lastSign) s.lastSignInAt = newer(s.lastSignInAt, toIso(r.last_sign_in_at));
      if (caps.mfa) s.mfaEnrolled = false;
    }
    if (caps.mfa) {
      const mRes = await db.pool.query<{ user_id: string }>(
        "select distinct f.user_id::text as user_id from auth.mfa_factors f where f.user_id = any($1::uuid[]) and f.status = 'verified'",
        [uuids],
      );
      for (const r of mRes.rows) if (out[r.user_id]) out[r.user_id].mfaEnrolled = true;
    }
  }

  await Promise.all(
    uids.map(async uid => {
      try {
        const snap = await db.collection('loginAudits').where('uid', '==', uid).where('event', '==', 'login').orderBy('timestamp', 'desc').limit(1).get();
        if (!snap.empty && out[uid]) {
          const d = snap.docs[0].data();
          out[uid].lastSignInAt = newer(out[uid].lastSignInAt, toIso(d.timestamp));
          if (!out[uid].email && typeof d.email === 'string' && d.email.trim()) out[uid].email = d.email.trim();
        }
      } catch {
        // ignore missing table in minimal harnesses
      }
    }),
  );

  return out;
}
