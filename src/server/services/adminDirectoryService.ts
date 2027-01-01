import type { Firestore } from '../db/firestore';
import { FieldPath } from '../db/firestore';
import { listPlatformAdmins, adminIdentityStatus } from './adminIdentityService';
import { workspaceOwnerUids } from './platformGrantService';
import { resolveEffectiveEntitlement, platformGrantActive, grantPlanLevel, type PlatformGrantRecord } from '../../lib/entitlements';
import type { EffectiveEntitlement } from '../../lib/entitlements';
import type { PlanId } from '../../lib/plans';
import { isWorkspaceMember, workspaceRole } from '../../areas/platform/domain/workspaceMembership';
import { workspacesForPerson } from './workspaceOwners';

/**
 * The read side of the one admin directory (#1335 B1/B2/C1, E1/E2/E8/E9).
 *
 * Every row is assembled from the authoritative sources — `public.users` + `public.admins` (role),
 * `auth.users` (identity facts), `platformGrants` (durable access grants) and `workspaces` +
 * `workspaceMembers` (relationships and effective entitlements) — so the panel can show where each
 * value comes from and flag disagreements (drift) instead of hiding them. This view deliberately
 * carries no transactions, bank/tax data, tokens or private customer books (B2/D4): workspace rows
 * are relationships, plan, subscription pointers and entitlement state only.
 */

export type DirectoryAccountState = 'active' | 'suspended' | 'unprovisioned' | 'deleted';

export interface DirectoryAuthSummary {
  email: string | null;
  /** null when there is no auth row — "unavailable", never confused with "never" (E2). */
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
  /** profile row present? An auth identity without one is `unprovisioned` (E1). */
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
  /** B1: narrow "has a grant" to its kind — tester vs complimentary are different cohorts (A5/E7). */
  grantKind?: 'tester' | 'complimentary';
  plan?: PlanId;
  limit?: number;
  startAfter?: string;
}

export interface DirectoryPage {
  users: DirectoryUserRow[];
  /** Auth identities with no profile row, with explicit state instead of silent omission (E1). */
  orphaned: DirectoryUserRow[];
  nextStartAfter?: string;
}

/** Row shape of a workspace as the directory may see it: relationship + commercial facts only. */
export interface DirectoryWorkspaceRow {
  id: string;
  name: string;
  /** owner (created or co-owned) or member — the person's relationship (E8). */
  relationship: 'owner' | 'member';
  role: string | null;
  plan: string | null;
  /** The plan a grant would restore on revocation, when an override is holding it (A7). */
  planBeforeGrant: string | null;
  billingBypassed: boolean;
  /** The one resolved answer with its provenance (A3/B2): plan meter, tester label, sources. */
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
  /** machine-readable disagreement between sources */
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

/** Auth-side facts for a page of ids, in two parameterised queries (E1/E2). */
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

/** The directory row for one auth identity (used for both profiles and orphans). */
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

/**
 * One page of the complete directory (E1): stable keyset over `users.id`, server-side email prefix
 * search, role/status/grant/plan filters, and auth identities with no profile row reported
 * separately with an explicit state. `limit` caps the page (100 max); the cursor names the last
 * profile id so the same request is repeatable and gap-free.
 */
export async function listDirectoryUsers(db: Firestore, query: DirectoryQuery = {}): Promise<DirectoryPage> {
  const limit = Math.min(Math.max(query.limit ?? 50, 1), 100);
  const search = query.search?.trim().toLowerCase() || '';
  // an id fragment (has a dash, hex only) narrows by uid in memory; anything else is an email prefix
  const searchIsId = search.includes('-') && /^[0-9a-f-]+$/.test(search);
  const admins = await listPlatformAdmins(db);
  const adminUids = new Set(admins.map(a => a.uid));

  // grants and plan-owning workspaces are small enough to resolve once, then filter pages against
  const now = new Date();
  // The plan filter must follow EFFECTIVE entitlements (review P2): a Free workspace whose
  // complimentary grant expired before the daily sweep still stores the stale grant plan while
  // enforcement already answers through `planBeforeGrant`. The mirror-state workspace set is
  // therefore fetched alongside the requested plan and each candidate is resolved, not trusted.
  // Complimentary grants may hold a stored mirror of any admitted grant level (full→enterprise,
  // growth→growth, pro→pro), so every one of those plans is a candidate while its mirror is stale
  // (review P2).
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
    // An expired grant keeps `status: 'active'` until the daily sweep (review P2): enforcement
    // already ignores it, so the directory must not report it as active access either.
    if (!platformGrantActive(g, now)) continue;
    const list = grantsByUid.get(g.uid) || [];
    list.push(g);
    grantsByUid.set(g.uid, list);
  }
  // A person may hold several simultaneous grants (review P2): the kind filter must match any
  // active grant, not only the newest one chosen as the row's summary.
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
        // effective = strongest active covering grant of ANY current owner, else the recorded
        // baseline while the mirror is stale, else the stored plan — the same order the
        // entitlement resolver answers with, so the filter can contradict neither.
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
    // a full complimentary grant presents as enterprise on every workspace it covers (A3)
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
  // One continuation cursor for both sources (review P2): `<profileId|'~'>|<orphanCreatedAt,orphanId|'~'>` —
  // `~` marks that source exhausted. A legacy plain-id or timestamp-only cursor still parses.
  // The orphan key includes the id so accounts created in the same transaction page stably.
  const [cursorProfileRaw, cursorOrphanRaw] = (query.startAfter || '').split('|');
  const orphanDone = cursorOrphanRaw === '~';
  const [orphanTimeRaw, orphanUidRaw] = (cursorOrphanRaw && cursorOrphanRaw !== '~' ? cursorOrphanRaw : '').split(',');
  const orphanCursorTime = orphanTimeRaw || null;
  const orphanCursorUid = orphanUidRaw || null;
  let cursor = cursorProfileRaw === '~' ? '' : (cursorProfileRaw || '');
  let exhausted = cursorProfileRaw === '~';
  let lastId = cursor;
  // fill one page even when filters reject rows inside a fetched batch (keyset stays on users.id)
  for (let round = 0; round < 8 && rows.length < limit && !exhausted; round++) {
    let q = db.collection('users').orderBy(FieldPath.documentId()).limit(limit * 2);
    if (search && !searchIsId) {
      q = q.where('email', '>=', search).where('email', '<=', `${search}\uf8ff`) as typeof q;
    }
    if (cursor) q = q.startAfter(cursor) as typeof q;
    const snap = await q.get();
    if (snap.empty) { exhausted = true; break; }
    let usedWholeBatch = true;
    // Auth-derived state (banned/deleted) is resolved for the WHOLE batch BEFORE `matches`
    // runs (review P2): relabeling after filtering left a Supabase-banned account invisible to
    // the Suspended filter while the Active filter returned it — rejected rows can never be
    // recovered by a later fill.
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
    // a short batch whose rows were all consumed is the end; a batch we stopped inside is not
    if (snap.docs.length < limit * 2 && usedWholeBatch) exhausted = true;
  }

  // Page rows already carry their batch auth (E2); this backfills only a rare miss.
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

  // Orphaned auth identities: present, explicitly labelled, never silently created (E1). The
  // search predicate is pushed INTO the query before the limit (review P2: filtering after
  // `limit 25` made any orphan older than the newest 25 unsearchable), and the batch continues
  // on later pages through the orphan half of the cursor instead of only riding the first page.
  const orphaned: DirectoryUserRow[] = [];
  const orphanLimit = Math.min(limit, 25);
  let orphanCursorNext = '~';
  if (!orphanDone) {
    const orphanSnap = await db.pool.query<{
      uid: string; email: string | null; created_at: string;
    }>(
      `select a.id::text as uid, a.email,
              to_char(a.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as created_at
         from auth.users a
         left join ${db.tableSource('users')} u on u.id = a.id::text
        where u.id is null and a.deleted_at is null
          and ($2::timestamptz is null
               or a.created_at < $2::timestamptz
               or (a.created_at = $2::timestamptz and a.id < coalesce($4::uuid, 'ffffffff-ffff-ffff-ffff-ffffffffffff'::uuid)))
          and ($3::text is null
               or position(lower($3) in lower(coalesce(a.email, ''))) > 0
               or position(lower($3) in a.id::text) > 0)
        order by a.created_at desc, a.id desc
        limit $1`,
      [orphanLimit, orphanCursorTime, search || null, orphanCursorUid]);
    const orphanSummaries = await authSummaries(db, orphanSnap.rows.map(r => r.uid));
    for (const r of orphanSnap.rows) {
      // An orphan can still hold an active grant (review P2): a tester/complimentary grant may
      // arrive before the first workspace, so the orphan's summary comes from the SAME active-grant
      // index the profile rows use — otherwise grant=active misses them while their detail page
      // shows the grant.
      const orphanGrants = (grantsByUid.get(r.uid) || []).slice()
        .sort((a, b) => (b.grantedAt || '').localeCompare(a.grantedAt || ''));
      const row = buildRow(null, orphanSummaries.get(r.uid), false, orphanGrants[0] ? grantSummary(orphanGrants[0]) : null);
      row.uid = r.uid;
      row.email = r.email;
      if (matches(row)) orphaned.push(row);
    }
    // A full batch means more orphans remain: watermark on the oldest row returned so the next
    // page picks up exactly where this one stopped, with no repeats and nothing skipped.
    const lastOrphan = orphanSnap.rows[orphanSnap.rows.length - 1];
    orphanCursorNext = orphanSnap.rows.length >= orphanLimit && lastOrphan
      ? `${lastOrphan.created_at},${lastOrphan.uid}`
      : '~';
  }

  // The people list is one directory. When profile rows are exhausted (or filtered out) the
  // orphan rows are also the page's people, so a continuation page is never empty while more
  // accounts remain. The UI de-duplicates when an orphan is present in both lists.
  if (rows.length === 0 && orphaned.length > 0) rows.push(...orphaned.slice(0, limit));

  const profilePart = exhausted ? '~' : lastId;
  const moreProfiles = profilePart !== '~';
  const moreOrphans = orphanCursorNext !== '~';
  return {
    users: rows,
    orphaned,
    // A continuation cursor whenever EITHER source is not exhausted — even if the scan budget
    // ran out before the filters filled this page (review P2: with only-suspended deep in a
    // large directory, an empty page without a cursor made the match unreachable).
    ...(moreProfiles || moreOrphans ? { nextStartAfter: `${profilePart}|${orphanCursorNext}` } : {}),
  };
}

/**
 * One person's full admin picture (B2/E7/E8/E9): identity, role drift, every owned or member
 * workspace with its relationship, commercial plan, subscription pointer, effective entitlements
 * and limits, the grants that produced them, and the disagreements between those sources.
 * No transactions, bank/tax data or private customer documents (B2/D4).
 */
export async function directoryUserDetail(db: Firestore, uid: string): Promise<DirectoryUserDetail | null> {
  const [profileSnap, admins, grantsSnap, personWorkspaces, summaries] = await Promise.all([
    db.collection('users').doc(uid).get(),
    listPlatformAdmins(db),
    db.collection('platformGrants').where('uid', '==', uid).get(),
    workspacesForPerson(db, uid),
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
  // An auth identity with no profile has no row uid to inherit (review P2): without the requested
  // uid the panel's Edit role would address an empty id. The list path does the same replacement.
  if (!user.uid) user.uid = uid;

  // every workspace the person belongs to (member or owner), one row each (E8)
  const wsById = new Map<string, { data: Record<string, unknown>; relationship: 'owner' | 'member' }>();
  for (const workspace of personWorkspaces) {
    wsById.set(workspace.id, { data: workspace.data(), relationship: workspaceRole(workspace.data(), uid) === 'owner' ? 'owner' : 'member' });
  }

  // The resolver (A3) needs the GRANTS OF EACH WORKSPACE'S OWNER: the target's own for their
  // workspaces, and every co-creator's — `workspaceOwnerUids` is the SAME ownership definition
  // enforcement uses (review P2: a grant to a roles-co-owner must decide here too).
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
    const currentRole = workspaceRole(data, uid);
    const relationship: 'owner' | 'member' = currentRole === 'owner' ? 'owner' : 'member';
    entry.relationship = relationship;
    const ownerUid = str(data.uid) || '';
    const role = currentRole === 'viewer' && !isWorkspaceMember(data, uid) ? null : currentRole;
    const grantId = str(data.bypassBillingGrantId);
    const flag = data.bypassBilling === true;
    const until = iso(data.bypassBillingUntil);
    const flagFresh = flag && (!until || Date.parse(until) > Date.now());

    // The one answer (A3): the same resolver the customer billing screens and the gates' contract
    // describe — sources and discrepancies travel with it so the panel can show where each value
    // came from (B2) instead of re-deriving entitlements here. Every current owner's grants travel
    // with the workspace's owner set, exactly as `workspaceBillingBypassed` queries them (review
    // P2: a co-owner's grant decides here as it does in enforcement).
    const wsOwnerUids = workspaceOwnerUids(data);
    const wsGrants = wsOwnerUids.flatMap(owner => ownerGrants.get(owner) || []);
    const entitlement = resolveEffectiveEntitlement(
      {
        ...data,
        id,
        // suspension of the owning person is only known for the person this page is about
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
    // the resolver's own mirror-versus-grant findings (C5) — surfaced, not hidden
    for (const discrepancy of entitlement.discrepancies) {
      if (/legacy bypass/.test(discrepancy)) continue; // pre-#1335 rows keep working by design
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

  // identity drift between the directory and the sign-in claim (C2)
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
