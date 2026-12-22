import type { Firestore } from '../db/firestore';
import { FieldPath } from '../db/firestore';
import { listPlatformAdmins, adminIdentityStatus } from './adminIdentityService';
import { workspaceOwnerUids } from './platformGrantService';
import { resolveEffectiveEntitlement, platformGrantActive, grantPlanLevel, type PlatformGrantRecord } from '../../lib/entitlements';
import type { EffectiveEntitlement } from '../../lib/entitlements';
import type { PlanId } from '../../lib/plans';


export type DirectoryAccountState = 'active' | 'suspended' | 'unprovisioned' | 'deleted';

export interface DirectoryAuthSummary {
  email: string | null;
  lastSignInAt: string | null;
  emailVerified: boolean | null;
  provider: string | null;
  mfaEnrolled: boolean | null;
  createdAt: string | null;
  bannedUntil: string | null;
  deletedAt: string | null;
}

export interface DirectoryUserRow {
  uid: string;
  email: string | null;
  hasProfile: boolean;
  role: 'client' | 'admin';
  isAdmin: boolean;
  accountState: DirectoryAccountState;
  createdAt: string | null;
  updatedAt: string | null;
  auth: DirectoryAuthSummary;
  activeGrant: Pick<PlatformGrantRecord, 'id' | 'kind' | 'level' | 'expiresAt' | 'reason' | 'purpose' | 'grantedAt'> | null;
}

export interface DirectoryQuery {
  search?: string;
  role?: 'admin' | 'client';
  status?: 'active' | 'suspended';
  grant?: 'active' | 'none';
  grantKind?: 'tester' | 'complimentary';
  plan?: PlanId;
  limit?: number;
  startAfter?: string;
}

export interface DirectoryPage {
  users: DirectoryUserRow[];
  orphaned: DirectoryUserRow[];
  nextStartAfter?: string;
}

export interface DirectoryWorkspaceRow {
  id: string;
  name: string;
  relationship: 'owner' | 'member';
  role: string | null;
  plan: string | null;
  planBeforeGrant: string | null;
  billingBypassed: boolean;
  entitlement: Pick<EffectiveEntitlement,
    'effectivePlan' | 'planSource' | 'tester' | 'suspended' | 'accessEnabled' | 'grant' | 'sources' | 'discrepancies'>;
  bypassBillingFlag: boolean;
  bypassBillingUntil: string | null;
  coveringGrantId: string | null;
  coveringGrantExpiresAt: string | null;
  subscription: {
    stripeSubscriptionId: string | null;
    subscriptionStatus: string | null;
    paymentStatus: string | null;
    priceId: string | null;
  };
  limits: {
    computeCreditBalance: number | null;
    apiQuotaMonthlyLimitCents: number | null;
    maxSeats: number | null;
    concurrentUserLimit: number | null;
  };
  createdAt: string | null;
  updatedAt: string | null;
}

export interface DirectoryDrift {
  code:
    | 'bypass_mirror_stale'
    | 'grant_not_mirrored'
    | 'stale_plan_override'
    | 'admin_index_vs_role'
    | 'admin_index_missing'
    | 'role_without_admin_index';
  workspaceId?: string;
  message: string;
}

export interface DirectoryUserDetail {
  user: DirectoryUserRow;
  identity: {
    claimSyncNeeded: boolean;
    claimAdmin: boolean | null;
    directoryAdmin: boolean;
    needsReview: boolean;
    notes: string[];
  };
  workspaces: DirectoryWorkspaceRow[];
  activeGrants: PlatformGrantRecord[];
  recentGrants: PlatformGrantRecord[];
  drift: DirectoryDrift[];
}

function str(v: unknown): string | null {
  return typeof v === 'string' && v ? v : null;
}

function num(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

function iso(v: unknown): string | null {
  if (typeof v !== 'string' || !v) return null;
  const t = Date.parse(v);
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
}

async function authSummaries(db: Firestore, uids: string[]): Promise<Map<string, DirectoryAuthSummary>> {
  const out = new Map<string, DirectoryAuthSummary>();
  if (!uids.length) return out;
  const ids = uids.filter(id => /^[0-9a-f-]{36}$/i.test(id));
  if (!ids.length) return out;
  const [users, mfa] = await Promise.all([
    db.pool.query<{
      uid: string; email: string | null; last_sign_in_at: Date | null; email_verified: boolean;
      provider: string | null; created_at: Date; banned_until: Date | null; deleted_at: Date | null;
    }>(
      `select id::text as uid, email,
              last_sign_in_at, (email_confirmed_at is not null) as email_verified,
              coalesce(raw_app_meta_data->>'provider', 'password') as provider,
              created_at, banned_until, deleted_at
         from auth.users where id = any($1::uuid[])`,
      [ids]),
    db.pool.query<{ uid: string }>(
      `select distinct user_id::text as uid from auth.mfa_factors
        where user_id = any($1::uuid[]) and status::text = 'verified'`,
      [ids]),
  ]);
  const mfaUids = new Set(mfa.rows.map(r => r.uid));
  for (const r of users.rows) {
    out.set(r.uid, {
      email: r.email,
      lastSignInAt: r.last_sign_in_at ? new Date(r.last_sign_in_at).toISOString() : null,
      emailVerified: r.email_verified,
      provider: r.provider,
      mfaEnrolled: mfaUids.has(r.uid),
      createdAt: new Date(r.created_at).toISOString(),
      bannedUntil: r.banned_until ? new Date(r.banned_until).toISOString() : null,
      deletedAt: r.deleted_at ? new Date(r.deleted_at).toISOString() : null,
    });
  }
  return out;
}

function buildRow(
  profile: { uid: string; data: Record<string, unknown> } | null,
  auth: DirectoryAuthSummary | undefined,
  isAdmin: boolean,
  activeGrant: DirectoryUserRow['activeGrant'],
): DirectoryUserRow {
  const uid = profile?.uid || '';
  const authAvailable = Boolean(auth && auth.createdAt);
  const deleted = authAvailable && auth!.deletedAt !== null;
  const suspended = (profile?.data?.accountStatus === 'suspended')
    || (authAvailable && auth!.bannedUntil !== null && Date.parse(auth!.bannedUntil!) > Date.now());
  const accountState: DirectoryAccountState = deleted ? 'deleted'
    : !profile ? 'unprovisioned'
    : suspended ? 'suspended'
    : 'active';
  return {
    uid,
    email: str(profile?.data?.email) || auth?.email || null,
    hasProfile: Boolean(profile),
    role: profile?.data?.role === 'admin' ? 'admin' : 'client',
    isAdmin,
    accountState,
    createdAt: iso(profile?.data?.createdAt) || (authAvailable ? auth!.createdAt : null),
    updatedAt: iso(profile?.data?.updatedAt),
    auth: auth || {
      email: null, lastSignInAt: null, emailVerified: null, provider: null, mfaEnrolled: null,
      createdAt: null, bannedUntil: null, deletedAt: null,
    },
    activeGrant,
  };
}

type GrantSummary = NonNullable<DirectoryUserRow['activeGrant']>;

function grantSummary(g: PlatformGrantRecord): GrantSummary {
  return {
    id: g.id, kind: g.kind, level: g.level, expiresAt: g.expiresAt ?? null,
    reason: g.reason, purpose: g.purpose, grantedAt: g.grantedAt,
  };
}

export async function listDirectoryUsers(db: Firestore, query: DirectoryQuery = {}): Promise<DirectoryPage> {
  const limit = Math.min(Math.max(query.limit ?? 50, 1), 100);
  const search = query.search?.trim().toLowerCase() || '';
  const searchIsId = search.includes('-') && /^[0-9a-f-]+$/.test(search);
  const admins = await listPlatformAdmins(db);
  const adminUids = new Set(admins.map(a => a.uid));

  const now = new Date();
  const planQueries = query.plan
    ? [...new Set([query.plan, 'enterprise', 'growth', 'pro'])]
    : [];
  const [grantSnap, ...planSnaps] = await Promise.all([
    db.collection('platformGrants').where('status', '==', 'active').get(),
    ...planQueries.map(p => db.collection('workspaces').where('plan', '==', p).get()),
  ]);
  const grantsByUid = new Map<string, PlatformGrantRecord[]>();
  for (const d of grantSnap.docs) {
    const g = d.data() as PlatformGrantRecord;
    if (!g || typeof g.uid !== 'string') continue;
    if (!platformGrantActive(g, now)) continue;
    const list = grantsByUid.get(g.uid) || [];
    list.push(g);
    grantsByUid.set(g.uid, list);
  }
  const activeGrantKinds = new Map<string, Set<string>>();
  for (const [uid, list] of grantsByUid) {
    activeGrantKinds.set(uid, new Set(list.map(g => g.kind)));
  }
  const planUids = new Set<string>();
  const PLAN_RANK: Record<string, number> = { pro: 1, growth: 2, enterprise: 3 };
  if (query.plan) {
    for (const planSnap of planSnaps) {
      for (const d of planSnap.docs) {
        const data = d.data() || {};
        const owner = str(data.uid);
        if (!owner) continue;
        let best: string | null = null;
        for (const o of workspaceOwnerUids(data)) {
          for (const g of grantsByUid.get(o) || []) {
            if (g.kind !== 'complimentary') continue;
            if (g.scope !== 'all_owned_workspaces' && !(g.workspaceIds || []).includes(d.id)) continue;
            const lvl = grantPlanLevel(g.level);
            if (lvl && (!best || (PLAN_RANK[lvl] || 0) > (PLAN_RANK[best] || 0))) best = lvl;
          }
        }
        const stored = str(data.plan) || 'free';
        const baseline = data.planBeforeGrant === undefined || data.planBeforeGrant === null
          ? null : String(data.planBeforeGrant);
        const effective = best ?? baseline ?? stored;
        if (effective === query.plan) planUids.add(owner);
      }
    }
    if (query.plan === 'enterprise') {
      for (const [uid, list] of grantsByUid) {
        if (list.some(g => g.kind === 'complimentary' && g.level === 'full')) planUids.add(uid);
      }
    }
  }

  const matches = (row: DirectoryUserRow): boolean => {
    if (search && !((row.email || '').toLowerCase().includes(search) || row.uid.toLowerCase().includes(search))) return false;
    if (query.role === 'admin' && !row.isAdmin) return false;
    if (query.role === 'client' && row.isAdmin) return false;
    if (query.status === 'active' && row.accountState !== 'active') return false;
    if (query.status === 'suspended' && row.accountState !== 'suspended') return false;
    if (query.grant === 'active' && !row.activeGrant) return false;
    if (query.grant === 'none' && row.activeGrant) return false;
    if (query.grantKind && !activeGrantKinds.get(row.uid)?.has(query.grantKind)) return false;
    if (query.plan && !planUids.has(row.uid)) return false;
    return true;
  };

  const rows: DirectoryUserRow[] = [];
  const [cursorProfileRaw, cursorOrphanRaw] = (query.startAfter || '').split('|');
  const orphanDone = cursorOrphanRaw === '~';
  let cursor = cursorProfileRaw === '~' ? '' : (cursorProfileRaw || '');
  let exhausted = cursorProfileRaw === '~';
  let lastId = cursor;
  for (let round = 0; round < 8 && rows.length < limit && !exhausted; round++) {
    let q = db.collection('users').orderBy(FieldPath.documentId()).limit(limit * 2);
    if (search && !searchIsId) {
      q = q.where('email', '>=', search).where('email', '<=', `${search}\uf8ff`) as typeof q;
    }
    if (cursor) q = q.startAfter(cursor) as typeof q;
    const snap = await q.get();
    if (snap.empty) { exhausted = true; break; }
    let usedWholeBatch = true;
    const batchAuth = await authSummaries(db, snap.docs.map(d => d.id));
    for (const d of snap.docs) {
      lastId = d.id;
      const data = d.data() || {};
      const uid = d.id;
      const userGrants = (grantsByUid.get(uid) || []).slice()
        .sort((a, b) => (b.grantedAt || '').localeCompare(a.grantedAt || ''));
      const row = buildRow(
        { uid, data },
        batchAuth.get(uid),
        adminUids.has(uid),
        userGrants[0] ? grantSummary(userGrants[0]) : null,
      );
      if (matches(row)) {
        rows.push(row);
        if (rows.length >= limit) { usedWholeBatch = false; break; }
      }
    }
    cursor = lastId;
    if (snap.docs.length < limit * 2 && usedWholeBatch) exhausted = true;
  }

  const missingAuth = rows.filter(r => !r.auth.createdAt);
  if (missingAuth.length) {
    const summaries = await authSummaries(db, missingAuth.map(r => r.uid));
    for (const row of missingAuth) {
      const auth = summaries.get(row.uid);
      if (auth) {
        row.auth = auth;
        if (auth.deletedAt) row.accountState = 'deleted';
        else if (row.accountState === 'active' && auth.bannedUntil && Date.parse(auth.bannedUntil) > Date.now()) {
          row.accountState = 'suspended';
        }
      }
    }
  }

  const orphaned: DirectoryUserRow[] = [];
  const orphanLimit = Math.min(limit, 25);
  let orphanCursorNext = '~';
  if (!orphanDone) {
    const orphanSnap = await db.pool.query<{
      uid: string; email: string | null; created_at: Date;
    }>(
      `select a.id::text as uid, a.email, a.created_at
         from auth.users a
         left join ${db.tableSource('users')} u on u.id = a.id::text
        where u.id is null and a.deleted_at is null
          and ($2::text is null or a.created_at < $2::timestamptz)
          and ($3::text is null
               or position(lower($3) in lower(coalesce(a.email, ''))) > 0
               or position(lower($3) in a.id::text) > 0)
        order by a.created_at desc
        limit $1`,
      [orphanLimit, cursorOrphanRaw || null, search || null]);
    const orphanSummaries = await authSummaries(db, orphanSnap.rows.map(r => r.uid));
    for (const r of orphanSnap.rows) {
      const orphanGrants = (grantsByUid.get(r.uid) || []).slice()
        .sort((a, b) => (b.grantedAt || '').localeCompare(a.grantedAt || ''));
      const row = buildRow(null, orphanSummaries.get(r.uid), false, orphanGrants[0] ? grantSummary(orphanGrants[0]) : null);
      row.uid = r.uid;
      row.email = r.email;
      if (matches(row)) orphaned.push(row);
    }
    orphanCursorNext = orphanSnap.rows.length >= orphanLimit
      ? new Date(orphanSnap.rows[orphanSnap.rows.length - 1]!.created_at).toISOString()
      : '~';
  }

  const profilePart = exhausted ? '~' : lastId;
  const moreProfiles = profilePart !== '~';
  const moreOrphans = orphanCursorNext !== '~';
  return {
    users: rows,
    orphaned,
    ...(moreProfiles || moreOrphans ? { nextStartAfter: `${profilePart}|${orphanCursorNext}` } : {}),
  };
}

export async function directoryUserDetail(db: Firestore, uid: string): Promise<DirectoryUserDetail | null> {
  const [profileSnap, admins, grantsSnap, joinedSnap, ownedSnap, summaries] = await Promise.all([
    db.collection('users').doc(uid).get(),
    listPlatformAdmins(db),
    db.collection('platformGrants').where('uid', '==', uid).get(),
    db.collection('workspaces').where('members', 'array-contains', uid).get(),
    db.collection('workspaces').where('uid', '==', uid).get(),
    authSummaries(db, [uid]),
  ]);
  const profileExists = profileSnap.exists;
  const auth = summaries.get(uid);
  if (!profileExists && !auth?.createdAt) return null;

  const isAdmin = admins.some(a => a.uid === uid);
  const allGrants = grantsSnap.docs
    .map(d => d.data() as PlatformGrantRecord)
    .filter(g => g && typeof g.grantedAt === 'string')
    .sort((a, b) => (b.grantedAt || '').localeCompare(a.grantedAt || ''));
  const activeGrants = allGrants.filter(g => platformGrantActive(g, new Date()));
  const activeSummaries = activeGrants.map(grantSummary);
  const user = buildRow(
    profileExists ? { uid, data: profileSnap.data() || {} } : null,
    auth,
    isAdmin,
    activeSummaries[0] || null,
  );
  if (!user.uid) user.uid = uid;

  const wsById = new Map<string, { data: Record<string, unknown>; relationship: 'owner' | 'member' }>();
  for (const d of joinedSnap.docs) wsById.set(d.id, { data: d.data() || {}, relationship: 'member' });
  for (const d of ownedSnap.docs) wsById.set(d.id, { data: d.data() || {}, relationship: 'owner' });

  const ownerUids = new Set<string>();
  for (const [, entry] of wsById) {
    for (const owner of workspaceOwnerUids(entry.data)) ownerUids.add(owner);
  }
  ownerUids.add(uid);
  const ownerGrants = new Map<string, PlatformGrantRecord[]>();
  const ownerList = [...ownerUids];
  for (let i = 0; i < ownerList.length; i += 100) {
    const chunk = ownerList.slice(i, i + 100);
    const snap = await db.collection('platformGrants').where('uid', 'in', chunk).get();
    for (const d of snap.docs) {
      const g = d.data() as PlatformGrantRecord;
      if (!g || typeof g.uid !== 'string') continue;
      const list = ownerGrants.get(g.uid) || [];
      list.push(g);
      ownerGrants.set(g.uid, list);
    }
  }
  const profileAccountStatus = profileExists ? str((profileSnap.data() || {}).accountStatus) : null;

  const workspaces: DirectoryWorkspaceRow[] = [];
  const drift: DirectoryDrift[] = [];
  for (const [id, entry] of wsById) {
    const data = entry.data;
    const roles = data.roles as Record<string, unknown> | undefined;
    const relationship: 'owner' | 'member' = data.uid === uid || roles?.[uid] === 'owner' ? 'owner' : 'member';
    entry.relationship = relationship;
    const ownerUid = str(data.uid) || '';
    const role = relationship === 'owner' ? 'owner' : null;
    const grantId = str(data.bypassBillingGrantId);
    const flag = data.bypassBilling === true;
    const until = iso(data.bypassBillingUntil);
    const flagFresh = flag && (!until || Date.parse(until) > Date.now());

    const wsOwnerUids = workspaceOwnerUids(data);
    const wsGrants = wsOwnerUids.flatMap(owner => ownerGrants.get(owner) || []);
    const entitlement = resolveEffectiveEntitlement(
      {
        ...data,
        id,
        accountStatus: ownerUid === uid ? profileAccountStatus : undefined,
        ownerUids: wsOwnerUids,
      },
      wsGrants,
      new Date(),
    );

    if (flagFresh && !entitlement.billingBypassed) {
      drift.push({
        code: 'bypass_mirror_stale', workspaceId: id,
        message: `Billing bypass is flagged${grantId ? ` from grant ${grantId}` : ''}, but enforcement no longer bypasses this workspace — the stale flag needs clearing.`,
      });
    }
    if (entitlement.billingBypassed && !flagFresh) {
      drift.push({
        code: 'grant_not_mirrored', workspaceId: id,
        message: `Enforcement bypasses billing for this workspace${entitlement.grant ? ` (grant ${entitlement.grant.id})` : ''} but the workspace flag does not show it — the mirror should be refreshed.`,
      });
    }
    if (str(data.planBeforeGrant) && !entitlement.grant) {
      drift.push({
        code: 'stale_plan_override', workspaceId: id,
        message: `planBeforeGrant is set (${data.planBeforeGrant}) with no active grant — enforcement already resolves ${entitlement.effectivePlan}; the sweep must release the stale mirror.`,
      });
    }
    for (const discrepancy of entitlement.discrepancies) {
      if (/legacy bypass/.test(discrepancy)) continue;
      drift.push({ code: 'bypass_mirror_stale', workspaceId: id, message: discrepancy });
    }

    workspaces.push({
      id,
      name: str(data.name) || 'Unnamed workspace',
      relationship,
      role,
      plan: str(data.plan),
      planBeforeGrant: str(data.planBeforeGrant),
      billingBypassed: entitlement.billingBypassed,
      entitlement: {
        effectivePlan: entitlement.effectivePlan,
        planSource: entitlement.planSource,
        tester: entitlement.tester,
        suspended: entitlement.suspended,
        accessEnabled: entitlement.accessEnabled,
        grant: entitlement.grant,
        sources: entitlement.sources,
        discrepancies: entitlement.discrepancies,
      },
      bypassBillingFlag: flag,
      bypassBillingUntil: until,
      coveringGrantId: entitlement.grant?.id || null,
      coveringGrantExpiresAt: entitlement.grant?.expiresAt ? iso(entitlement.grant.expiresAt) : null,
      subscription: {
        stripeSubscriptionId: str(data.stripeSubscriptionId),
        subscriptionStatus: str(data.subscriptionStatus),
        paymentStatus: str(data.paymentStatus),
        priceId: str(data.priceId),
      },
      limits: {
        computeCreditBalance: num(data.computeCreditBalance),
        apiQuotaMonthlyLimitCents: num(data.apiQuotaMonthlyLimitCents),
        maxSeats: num(data.maxSeats),
        concurrentUserLimit: num(data.concurrentUserLimit),
      },
      createdAt: iso(data.createdAt),
      updatedAt: iso(data.updatedAt),
    });
  }
  workspaces.sort((a, b) => a.name.localeCompare(b.name));

  const identity = await adminIdentityStatus(db, uid);
  const directoryAdmin = identity.role === 'admin' || identity.index;
  if (!identity.consistent) {
    drift.push({
      code: identity.role === 'admin' && !identity.index ? 'admin_index_missing'
        : identity.role !== 'admin' && identity.index ? 'role_without_admin_index'
        : 'admin_index_vs_role',
      message: `Platform-admin sources disagree (users.role=${String(identity.role)}, admins index=${identity.index}, sign-in claim=${identity.claim}).`,
    });
  }

  return {
    user,
    identity: {
      claimSyncNeeded: identity.claim !== directoryAdmin,
      claimAdmin: identity.claim,
      directoryAdmin,
      needsReview: !identity.consistent,
      notes: identity.consistent
        ? ['Directory and sign-in claim agree.']
        : ['Directory and sign-in claim disagree — run reconcile to repair the claim, or review the directory records.'],
    },
    workspaces,
    activeGrants,
    recentGrants: allGrants.slice(0, 10),
    drift,
  };
}
