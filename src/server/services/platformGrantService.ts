import { createHash, randomBytes } from 'node:crypto';
import { getDb } from '../db/firestore';
import type { Firestore, Transaction, Query } from '../db/firestore';
import { writeAuditLogStrict } from '../http/serverKit';
import { deriveScopedOperationKey, executeIdempotent, requestPayloadHash } from '../utils/idempotency';
import {
  platformGrantActive,
  platformGrantCoversWorkspace,
  resolveEffectiveEntitlement,
  grantPlanLevel,
  type PlatformGrantActor,
  type PlatformGrantKind,
  type PlatformGrantLevel,
  type PlatformGrantRecord,
  type PlatformGrantScope,
} from '../../lib/entitlements';
import { sortLongestFirst, mirrorForOutcome } from './platformGrantMirror';
export { mirrorForOutcome } from './platformGrantMirror';

/**
 * Durable platform access grants (#1335 A5/C1): the one write path that gives or takes away
 * complimentary and tester access.
 *
 * A grant is the authority; the workspace fields (`bypassBilling`, `bypassBillingGrantId`,
 * `bypassBillingUntil`, `plan`, `planBeforeGrant`) are materialised copies the legacy gates read, so
 * every existing enforcement point keeps working while agreeing with the resolver
 * (src/lib/entitlements.ts). Stripe subscription facts are never touched here (A7).
 *
 * Every mutation is one transaction: grant row + covered workspace mirrors + audit rows commit
 * together or not at all (C5). Revocation and expiry recompute the mirrors from the remaining
 * active grants, so multiple grants and paid subscriptions fall back correctly (A3.5).
 * All reads happen before the first write (the transaction runner requires it).
 */

const GRANT_ID_PREFIX = 'grant_';

function httpError(status: number, message: string): Error {
  return Object.assign(new Error(message), { status });
}

function grantFromDoc(id: string, data: Record<string, unknown>): PlatformGrantRecord {
  return {
    id,
    uid: String(data.uid || ''),
    ...(typeof data.email === 'string' ? { email: data.email } : {}),
    kind: (data.kind === 'tester' ? 'tester' : 'complimentary') as PlatformGrantKind,
    ...(data.level === 'full' || data.level === 'growth' || data.level === 'pro'
      ? { level: data.level as PlatformGrantLevel }
      : {}),
    scope: (data.scope === 'selected_workspaces' ? 'selected_workspaces' : 'all_owned_workspaces') as PlatformGrantScope,
    ...(Array.isArray(data.workspaceIds) ? { workspaceIds: data.workspaceIds.map(String) } : {}),
    reason: String(data.reason || ''),
    ...(typeof data.purpose === 'string' ? { purpose: data.purpose } : {}),
    grantedBy: (data.grantedBy as PlatformGrantActor) || { uid: '', email: '' },
    grantedAt: String(data.grantedAt || ''),
    expiresAt: typeof data.expiresAt === 'string' ? data.expiresAt : null,
    status: (data.status === 'revoked' ? 'revoked' : data.status === 'expired' ? 'expired' : 'active'),
    revokedAt: typeof data.revokedAt === 'string' ? data.revokedAt : null,
    revokedBy: (data.revokedBy as PlatformGrantActor | undefined) || null,
    revokeReason: typeof data.revokeReason === 'string' ? data.revokeReason : null,
  };
}

type Snap = { docs: Array<{ id: string; data: () => Record<string, unknown> }> };

/** Run a query either on the plain database or inside a transaction (reads must use `t`). */
async function readQuery(db: Firestore, q: Query<unknown>, t?: Transaction): Promise<Snap> {
  return (t ? t.get(q as never) : q.get()) as Promise<Snap>;
}

/** Every grant record of one person, newest first. */
export async function grantsForUser(db: Firestore, uid: string, t?: Transaction): Promise<PlatformGrantRecord[]> {
  const snap = await readQuery(db, db.collection('platformGrants').where('uid', '==', uid), t);
  return snap.docs
    .map(d => grantFromDoc(d.id, d.data() || {}))
    .sort((a, b) => (b.grantedAt || '').localeCompare(a.grantedAt || ''));
}

/** The grants that currently decide access for one person (active and unexpired). */
export async function activeGrantsForUser(db: Firestore, uid: string, now = new Date(), t?: Transaction): Promise<PlatformGrantRecord[]> {
  const all = await grantsForUser(db, uid, t);
  return all.filter(g => platformGrantActive(g, now));
}

/**
 * THE ownership policy, defined once (review P1): a workspace belongs to its creator plus every
 * co-owner recorded in `roles`. Grant creation (`ownedWorkspaces`), grant enforcement
 * (`workspaceBillingBypassed`) and every mirror write must all use this same definition, so a
 * grant to a co-owner is honoured by the capacity gates exactly as a grant to the creator.
 */
export function workspaceOwnerUids(wsData: Record<string, unknown>): string[] {
  const uids = new Set<string>();
  const uid = typeof wsData.uid === 'string' ? wsData.uid : '';
  if (uid) uids.add(uid);
  const roles = wsData.roles as Record<string, unknown> | undefined;
  if (roles && typeof roles === 'object') {
    for (const [u, role] of Object.entries(roles)) if (role === 'owner' && u) uids.add(u);
  }
  return [...uids];
}

/**
 * Do the workspaces of this owner currently bypass billing? One indexed read of the person's
 * grants — the enforcement-side half of the resolver (A3.4), used by the capacity gates so a
 * workspace created after the grant is still covered (A4).
 */
export async function ownerBillingBypassed(db: Firestore, ownerUid: string, now = new Date()): Promise<boolean> {
  if (!ownerUid) return false;
  const snap = await db.collection('platformGrants')
    .where('uid', '==', ownerUid)
    .where('status', '==', 'active')
    .get();
  return snap.docs.some(d => platformGrantActive(grantFromDoc(d.id, d.data() || {}), now));
}

/**
 * Every active grant of any current owner that covers this workspace, longest-lasting first —
 * the query half of the resolver (A3.4/A4). `ownerUids` must come from `workspaceOwnerUids`
 * (review P1: same ownership definition on both sides). Scope is checked against the workspace,
 * so a selected-workspace grant only covers the workspaces it names.
 */
export async function activeCoveringGrants(
  db: Firestore,
  ownerUids: string | string[],
  workspaceId: string,
  now = new Date(),
  t?: Transaction,
): Promise<PlatformGrantRecord[]> {
  const uids = [...new Set((Array.isArray(ownerUids) ? ownerUids : [ownerUids]).filter(Boolean))];
  if (!uids.length) return [];
  const snaps = await Promise.all(uids.map(uid => readQuery(db, db.collection('platformGrants')
    .where('uid', '==', uid)
    .where('status', '==', 'active'), t)));
  return snaps
    .flatMap(snap => snap.docs.map(d => grantFromDoc(d.id, d.data() || {})))
    .filter(g => platformGrantCoversWorkspace(g, { uid: g.uid, id: workspaceId }, now))
    .sort((a, b) => {
      const ax = a.expiresAt ? Date.parse(a.expiresAt) : Number.POSITIVE_INFINITY;
      const bx = b.expiresAt ? Date.parse(b.expiresAt) : Number.POSITIVE_INFINITY;
      return bx - ax || (b.grantedAt || '').localeCompare(a.grantedAt || '');
    });
}

/** The single grant that currently decides access, if any (the longest-lasting covering grant). */
export async function activeCoveringGrant(
  db: Firestore,
  ownerUids: string | string[],
  workspaceId: string,
  now = new Date(),
  t?: Transaction,
): Promise<PlatformGrantRecord | null> {
  const covering = await activeCoveringGrants(db, ownerUids, workspaceId, now, t);
  return covering[0] || null;
}

/**
 * The one enforcement state: the bypass answer together with the covering grants it was decided
 * from, so a caller that also needs the plan meter (capacity gates, assistant usage) pays for ONE
 * grants query instead of two (review P1: expiry must end the granted allowances, not only the
 * bypass).
 */
export async function workspaceGrantState(
  db: Firestore,
  wsData: Record<string, unknown>,
  workspaceId?: string,
  now = new Date(),
  t?: Transaction,
 ): Promise<{ bypassed: boolean; covering: PlatformGrantRecord[]; tester: boolean }> {
  const untilRaw = typeof wsData.bypassBillingUntil === 'string' ? wsData.bypassBillingUntil : '';
  const until = untilRaw ? Date.parse(untilRaw) : null;
  const flagFresh = wsData.bypassBilling === true && (until === null || (Number.isFinite(until) && until > now.getTime()));
  const grantId = typeof wsData.bypassBillingGrantId === 'string' ? wsData.bypassBillingGrantId : '';
  // A preserved legacy bypass is independent of any grant (review P2): it must answer in the LIVE
  // enforcement path the moment an overlaid grant expires, not only after the daily sweep clears
  // the mirror — the original indefinite access was never removed.
  const legacyPreserved = wsData.legacyBypassBilling === true;
  if (flagFresh && !grantId) return { bypassed: true, covering: [], tester: false };
  // Same ownership definition as grant creation (review P1): creator AND co-owners.
  const owners = workspaceOwnerUids(wsData);
  if (!owners.length) return { bypassed: legacyPreserved, covering: [], tester: false };
  const covering = await activeCoveringGrants(db, owners, workspaceId || String(wsData.id || ''), now, t);
  return { bypassed: legacyPreserved || covering.length > 0, covering, tester: covering.some(grant => grant.kind === 'tester') };
}

/**
 * THE enforcement answer to "does this workspace bypass billing?" (A3: frontend, backend and gates
 * agree). Fast path: the legacy `bypassBilling` flag with no grant behind it is trusted exactly as
 * today (existing rows keep working). Otherwise the owner's active covering grant decides — so a
 * revoked or expired grant stops bypassing even if a mirror write was missed, and a workspace
 * created after the grant is covered (A4).
 */
export async function workspaceBillingBypassed(
  db: Firestore,
  wsData: Record<string, unknown>,
  workspaceId?: string,
  now = new Date(),
  t?: Transaction,
): Promise<boolean> {
  return (await workspaceGrantState(db, wsData, workspaceId, now, t)).bypassed;
}

type OwnedWorkspace = { id: string; ref: ReturnType<ReturnType<Firestore['collection']>['doc']>; data: () => Record<string, unknown> };

/**
 * Workspaces a person owns: created by them, or co-owned through `roles` (same rule as ACC-1).
 * Reads go through `t` when called inside a transaction.
 */
async function ownedWorkspaces(db: Firestore, uid: string, t?: Transaction): Promise<OwnedWorkspace[]> {
  const [created, joined] = await Promise.all([
    readQuery(db, db.collection('workspaces').where('uid', '==', uid), t),
    readQuery(db, db.collection('workspaces').where('members', 'array-contains', uid), t),
  ]);
  const byId = new Map(created.docs.map(d => [d.id, d as unknown as OwnedWorkspace]));
  for (const d of joined.docs) {
    const roles = (d.data() || {}).roles as Record<string, unknown> | undefined;
    if (roles?.[uid] === 'owner') byId.set(d.id, d as unknown as OwnedWorkspace);
  }
  return [...byId.values()];
}

function coveredWorkspaces(
  owned: OwnedWorkspace[],
  scope: PlatformGrantScope,
  workspaceIds: string[] | undefined,
): { covered: OwnedWorkspace[]; rejected: string[] } {
  if (scope === 'all_owned_workspaces') return { covered: owned, rejected: [] };
  const wanted = new Set((workspaceIds || []).map(String));
  const ownedIds = new Set(owned.map(w => w.id));
  const rejected = [...wanted].filter(id => !ownedIds.has(id));
  return { covered: owned.filter(w => wanted.has(w.id)), rejected };
}


export interface CreateGrantInput {
  uid: string;
  email: string;
  kind: PlatformGrantKind;
  level?: PlatformGrantLevel;
  scope?: PlatformGrantScope;
  workspaceIds?: string[];
  reason: string;
  purpose?: string;
  expiresAt?: string | null;
  /**
   * The requested expiry POLICY, kept separate from the computed `expiresAt` (review P2): the
   * route derives `expiresAt` from `now + durationDays`, which shifts on every retry, so the
   * idempotency fingerprint hashes this stable value instead — a replay that changes the expiry
   * policy is a different request and must be refused, not silently answered with the original.
   */
  durationDays?: number | null;
  /**
   * Stable operation identity for this create (review P2): the client generates one id per form
   * submission and reuses it on retry, so a lost response replays the committed grant instead of
   * creating a duplicate. Absent: no deduplication, every call is a new operation.
   */
  operationId?: string;
}

export interface CreateGrantResult {
  grant: PlatformGrantRecord;
  workspaces: { id: string; name: string }[];
  /** True when the person owns nothing yet: the grant still covers future owned workspaces (A4). */
  coversFutureWorkspaces: boolean;
  /** Selected workspaces that are not owned by this person — reported, never silently skipped (C5). */
  rejectedWorkspaceIds: string[];
  stillBilled: string[];
}

/**
 * Grant complimentary or tester access. One transaction: the grant row, every covered workspace's
 * mirrors, and one audit row per workspace (plus the grant row itself) commit together.
 *
 * `input.operationId` gives the request a STABLE operation identity (review P2): a retry after a
 * lost response replays the original committed grant instead of creating a second active one, and
 * the same id with a different actor or payload is refused (409). Without an id the call behaves
 * exactly as before — genuinely separate operations always get distinct ids.
 */
export async function createPlatformGrant(
  db: Firestore,
  actor: PlatformGrantActor,
  input: CreateGrantInput,
): Promise<CreateGrantResult> {
  const reason = String(input.reason || '').trim();
  if (!reason) throw httpError(400, 'A reason is required for every access grant');
  if (input.kind === 'complimentary' && !input.level) {
    throw httpError(400, 'Choose which plan level the complimentary grant gives');
  }
  if (input.expiresAt) {
    const end = Date.parse(input.expiresAt);
    if (!Number.isFinite(end)) throw httpError(400, 'Expiry must be a valid date');
    if (end <= Date.now()) throw httpError(400, 'Expiry must be in the future');
  }
  const scope: PlatformGrantScope = input.scope || 'all_owned_workspaces';
  if (scope === 'selected_workspaces' && !(input.workspaceIds || []).length) {
    throw httpError(400, 'Select at least one workspace for a scoped grant');
  }

  // Validate the scope against the owned set before touching anything (A4, C5); the transaction
  // re-reads it, so a selection that goes stale in between is still rejected.
  const owned = await ownedWorkspaces(db, input.uid);
  const { rejected } = coveredWorkspaces(owned, scope, input.workspaceIds);
  if (scope === 'selected_workspaces' && rejected.length) {
    throw httpError(400, `Not owned by this person: ${rejected.join(', ')}`);
  }
  if (scope === 'selected_workspaces' && coveredWorkspaces(owned, scope, input.workspaceIds).covered.length === 0) {
    throw httpError(409, 'This person owns none of the selected workspaces; nothing was changed');
  }

  const operationId = typeof input.operationId === 'string' && input.operationId.trim() ? input.operationId.trim() : '';
  if (operationId) {
    // The hash covers only stable fields: never the expiry derived from `durationDays` at the
    // route (it shifts with every retry), but the expiry POLICY itself — `durationDays` when one
    // was requested, the explicit `expiresAt` otherwise — so materially different access requests
    // cannot be accepted as equivalent replays (review P2: a permanent grant replayed with a
    // finite expiry must be refused, not silently kept permanent).
    const payloadHash = createHash('sha256').update(JSON.stringify({
      uid: input.uid, kind: input.kind, level: input.level ?? null, scope,
      workspaceIds: scope === 'selected_workspaces' ? (input.workspaceIds || []).map(String) : null,
      reason, purpose: input.purpose ? String(input.purpose) : null,
      durationDays: input.durationDays ?? null,
      expiresAt: input.durationDays ? null : (input.expiresAt ?? null),
    })).digest('hex');
    return executeIdempotent(
      deriveScopedOperationKey('system', 'PLATFORM_GRANT_CREATE', operationId),
      { actor: actor.uid, workspaceId: 'system', operationType: 'PLATFORM_GRANT_CREATE', payloadHash, db },
      t => stagePlatformGrant(db, t, actor, input, scope, reason),
    );
  }
  return db.runTransaction(t => stagePlatformGrant(db, t, actor, input, scope, reason));
}

/**
 * The transaction body of `createPlatformGrant`, exposed so a route can run it inside
 * `executeIdempotent` while the plain entry point wraps it directly — one reviewed write path
 * (C1), with or without a stable operation id.
 */
export async function stagePlatformGrant(
  db: Firestore,
  t: Transaction,
  actor: PlatformGrantActor,
  input: CreateGrantInput,
  scope: PlatformGrantScope,
  reason: string,
): Promise<CreateGrantResult> {
  const now = new Date();
  const nowIso = now.toISOString();
  // CodeQL (js/unsafe-random): identifiers generated here must come from the CSPRNG even though
  // this id is a document key rather than a secret — unpredictable ids are the house rule.
  const grantId = `${GRANT_ID_PREFIX}${now.getTime().toString(36)}_${randomBytes(6).toString('hex')}`;
  const grant: PlatformGrantRecord = {
    id: grantId,
    uid: input.uid,
    email: input.email,
    kind: input.kind,
    ...(input.kind === 'complimentary' ? { level: input.level } : {}),
    scope,
    ...(scope === 'selected_workspaces' ? { workspaceIds: (input.workspaceIds || []).map(String) } : {}),
    reason,
    ...(input.purpose ? { purpose: String(input.purpose) } : {}),
    grantedBy: actor,
    grantedAt: nowIso,
    expiresAt: input.expiresAt ?? null,
    status: 'active',
  };

  const result: CreateGrantResult = {
    grant,
    workspaces: [],
    coversFutureWorkspaces: false,
    rejectedWorkspaceIds: [],
    stillBilled: [],
  };

  {
    result.workspaces = [];
    result.stillBilled = [];
    // reads first: the grant row must not exist — then the ownership decision is RE-READ inside
    // the transaction, so a selection that went stale between the pre-check and here (an owner
    // demoting a co-owner, a transfer) is rejected on every attempt (review P1).
    const existing = await t.get(db.collection('platformGrants').doc(grantId));
    if (existing.exists) throw httpError(409, 'Grant already recorded');
    const ownedNow = await ownedWorkspaces(db, input.uid, t);
    const { covered: coveredNow, rejected: rejectedNow } = coveredWorkspaces(ownedNow, scope, input.workspaceIds);
    if (scope === 'selected_workspaces' && rejectedNow.length) {
      throw httpError(400, `Not owned by this person: ${rejectedNow.join(', ')}`);
    }
    if (scope === 'selected_workspaces' && coveredNow.length === 0) {
      throw httpError(409, 'This person owns none of the selected workspaces; nothing was changed');
    }
    result.rejectedWorkspaceIds = rejectedNow;
    result.coversFutureWorkspaces = scope === 'all_owned_workspaces' && coveredNow.length === 0;
    const snaps = await Promise.all(coveredNow.map(w => t.get(w.ref)));
    // Owner-complete covering for every workspace, read BEFORE the first write (Firestore
    // transactions demand all reads first): a co-owner's already-covering grant must decide the
    // mirror here too, so a second grant never downgrades a workspace the other owner covers.
    const coveringPerWs = await Promise.all(snaps.map(async (snap, i) => {
      if (!snap.exists) return [];
      return activeCoveringGrants(db, workspaceOwnerUids(snap.data()!), coveredNow[i].id, now, t);
    }));

    t.set(db.collection('platformGrants').doc(grantId), { ...grant });
    for (const [i, snap] of snaps.entries()) {
      if (!snap.exists) continue;
      const doc = coveredNow[i];
      const before = snap.data()!;
      // One deterministic mirror from ALL covering grants — the new one plus every owner's
      // (review P2), so it resolves exactly like the resolver.
      const coveringNow = [...coveringPerWs[i].filter(g => g.id !== grantId), grant];
      const update = mirrorForOutcome(before, coveringNow, null, nowIso);
      if (before.bypassBilling === true && !before.bypassBillingGrantId && before.legacyBypassBilling !== true) {
        // Preserve a pre-#1335 bypass across this grant's lifecycle (review): revoking the grant
        // must not silently take away access no grant ever gave.
        update.legacyBypassBilling = true;
      }
      t.update(doc.ref, update);
      await writeAuditLogStrict(actor.uid, actor.email, 'ADMIN_ACCESS_GIVEN',
        `Gave ${input.kind === 'tester' ? 'tester' : `complimentary (${input.level})`} access to ${input.email}: ${reason}`,
        doc.id, before, { ...before, ...update }, t);
      result.workspaces.push({ id: doc.id, name: String(before.name || doc.id) });
      if (before.stripeSubscriptionId) result.stillBilled.push(String(before.name || doc.id));
    }
    await writeAuditLogStrict(actor.uid, actor.email, 'PLATFORM_GRANT_CREATED',
      `${input.kind} grant for ${input.email}: ${reason}`, 'system',
      null, { grantId, uid: input.uid, kind: input.kind, level: input.level ?? null, scope,
        workspaceIds: grant.workspaceIds ?? null, expiresAt: grant.expiresAt ?? null }, t);
  }
  return result;
}

/**
 * B3 preview: what a proposed grant would change, without writing anything (read-only).
 * Runs the SAME resolver and ownership rule as creation and enforcement, so the admin sees the
 * before/after effective state per owned workspace, rejected selections, future-workspace coverage
 * and retained Stripe subscriptions before confirming (C5: no silent success, no hidden scope).
 */
export interface PreviewGrantInput {
  uid: string;
  email: string;
  kind: PlatformGrantKind;
  level?: PlatformGrantLevel;
  scope?: PlatformGrantScope;
  workspaceIds?: string[];
  expiresAt?: string | null;
  durationDays?: number | null;
}

export interface GrantPreviewWorkspace {
  id: string;
  name: string;
  before: { effectivePlan: string; planSource: string; billingBypassed: boolean; tester: boolean };
  after: { effectivePlan: string; planSource: string; billingBypassed: boolean; tester: boolean };
  stillBilled: boolean;
}

export interface PreviewGrantResult {
  ok: boolean;
  blockingReason: string | null;
  coversFutureWorkspaces: boolean;
  rejectedWorkspaceIds: string[];
  stillBilled: string[];
  workspaces: GrantPreviewWorkspace[];
  expiresAt: string | null;
}

export async function previewPlatformGrant(
  db: Firestore,
  input: PreviewGrantInput,
  now = new Date(),
): Promise<PreviewGrantResult> {
  const scope: PlatformGrantScope = input.scope || 'all_owned_workspaces';
  if (input.kind === 'complimentary' && !input.level) {
    throw httpError(400, 'Choose which plan level the complimentary grant gives');
  }
  if (input.expiresAt) {
    const end = Date.parse(input.expiresAt);
    if (!Number.isFinite(end)) throw httpError(400, 'Expiry must be a valid date');
    if (end <= now.getTime()) throw httpError(400, 'Expiry must be in the future');
  }
  const computedExpiry = input.durationDays
    ? new Date(now.getTime() + input.durationDays * 86_400_000).toISOString()
    : (input.expiresAt ?? null);
  const owned = await ownedWorkspaces(db, input.uid);
  const { covered, rejected } = coveredWorkspaces(owned, scope, input.workspaceIds);
  const blockingReason = scope === 'selected_workspaces'
    ? (rejected.length
      ? `Not owned by this person: ${rejected.join(', ')}`
      : covered.length === 0 ? 'This person owns none of the selected workspaces; creating this grant would change nothing' : null)
    : null;
  const provisional: PlatformGrantRecord = {
    id: 'grant_preview',
    uid: input.uid,
    email: input.email,
    kind: input.kind,
    ...(input.kind === 'complimentary' ? { level: input.level } : {}),
    scope,
    ...(scope === 'selected_workspaces' ? { workspaceIds: (input.workspaceIds || []).map(String) } : {}),
    reason: 'preview',
    grantedBy: { uid: 'preview', email: '' },
    grantedAt: now.toISOString(),
    expiresAt: computedExpiry,
    status: 'active',
  };
  const workspaces: GrantPreviewWorkspace[] = [];
  const stillBilled: string[] = [];
  for (const w of covered) {
    const snap = await db.collection('workspaces').doc(w.id).get();
    const wsData = (snap.data() || {}) as Record<string, unknown>;
    const owners = workspaceOwnerUids(wsData);
    const ownerGrants = (await Promise.all(owners.map(uid => grantsForUser(db, uid)))).flat();
    const before = resolveEffectiveEntitlement(
      { ...wsData, id: w.id, ownerUids: owners, plan: String(wsData.plan ?? 'free').toLowerCase() },
      ownerGrants,
      now,
    );
    const after = resolveEffectiveEntitlement(
      { ...wsData, id: w.id, ownerUids: owners, plan: String(wsData.plan ?? 'free').toLowerCase() },
      [...ownerGrants, provisional],
      now,
    );
    const name = String(wsData.name || w.id);
    if (wsData.stripeSubscriptionId) stillBilled.push(name);
    workspaces.push({
      id: w.id,
      name,
      before: { effectivePlan: before.effectivePlan, planSource: before.planSource, billingBypassed: before.billingBypassed, tester: before.tester },
      after: { effectivePlan: after.effectivePlan, planSource: after.planSource, billingBypassed: after.billingBypassed, tester: after.tester },
      stillBilled: Boolean(wsData.stripeSubscriptionId),
    });
  }
  // An earlier evaluation of the resolver ignored the scope if a grant already covered the workspace
  // indirectly; the explicit owned-provider list above is authoritative for what creation would touch.
  return {
    ok: blockingReason === null,
    blockingReason,
    coversFutureWorkspaces: scope === 'all_owned_workspaces',
    rejectedWorkspaceIds: rejected,
    stillBilled,
    workspaces,
    expiresAt: computedExpiry,
  };
}

export interface RevokeGrantResult {
  grant: PlatformGrantRecord;
  workspaces: { id: string; name: string }[];
  /** Another active grant still covers these workspaces, so their bypass stays on. */
  stillBypassed: string[];
}

/**
 * Revoke a grant (or sweep an expired one): the record flips status and every covered workspace's
 * mirrors are recomputed from the person's remaining active grants — paid facts untouched (A7).
 *
 * `onHandled: 'skip'` makes an already-ended grant (or one an extension pulled out from under the
 * sweep) a safe `null` no-op instead of a 409, so one concurrent operation cannot abort a sweep
 * (review P1). Explicit revocation keeps throwing.
 */
async function endGrant(
  db: Firestore,
  actor: PlatformGrantActor | null,
  grantId: string,
  mode: 'revoked' | 'expired',
  reason: string,
  now: Date,
  onHandled: 'throw' | 'skip' = 'throw',
  operationId?: string,
): Promise<RevokeGrantResult | null> {
  const nowIso = now.toISOString();
  const mutation = async (t: Transaction): Promise<RevokeGrantResult | null> => {
    // reads first: the grant, the owned set, the remaining active grants, then the workspace rows
    const ref = db.collection('platformGrants').doc(grantId);
    const snap = await t.get(ref);
    if (!snap.exists) {
      if (onHandled === 'skip') return null;
      throw httpError(404, 'No such access grant');
    }
    const grant = grantFromDoc(snap.id, snap.data() || {});
    if (grant.status !== 'active') {
      if (onHandled === 'skip') return null;
      throw httpError(409, `This grant is already ${grant.status}`);
    }
    if (mode === 'expired') {
      // Recheck the expiry under the transaction (review P1): an operator may have extended this
      // grant after the sweep snapshotted it — a grant that is no longer due is left alone.
      const end = grant.expiresAt ? Date.parse(grant.expiresAt) : Number.NaN;
      if (!grant.expiresAt || !Number.isFinite(end) || end > now.getTime()) return null;
    }

    const owned = await ownedWorkspaces(db, grant.uid, t);
    const { covered } = coveredWorkspaces(owned, grant.scope, grant.workspaceIds);
    const snaps = await Promise.all(covered.map(w => t.get(w.ref)));
    // Owner-complete remaining covering per workspace, all read BEFORE the first write
    // (Firestore transactions demand all reads first) — exactly what the live resolver queries,
    // so a co-owner's still-covering grant keeps the mirror bypassed after this grant ends.
    const coveringPerWs = await Promise.all(snaps.map(async (snap2, i) => {
      if (!snap2.exists) return [];
      const owners = workspaceOwnerUids(snap2.data()!);
      return (await activeCoveringGrants(db, owners, covered[i].id, now, t))
        .filter(g => g.id !== grantId);
    }));

    const update: Record<string, unknown> = { status: mode, updatedAt: nowIso };
    if (mode === 'revoked') {
      update.revokedAt = nowIso;
      update.revokedBy = actor;
      update.revokeReason = reason;
    }
    t.update(ref, update);
    // The committed record — including the revocation metadata — is what the caller receives
    // (review: no stale `revokedAt`/`revokedBy` until a reload).
    const after: PlatformGrantRecord = {
      ...grant,
      status: mode,
      ...(mode === 'revoked' ? { revokedAt: nowIso, revokedBy: actor, revokeReason: reason } : {}),
    };
    const endedPlan = grant.kind === 'complimentary' ? grantPlanLevel(grant.level) : null;

    const outcome: RevokeGrantResult = { grant: after, workspaces: [], stillBypassed: [] };
    for (const [i, snap2] of snaps.entries()) {
      if (!snap2.exists) continue;
      const doc = covered[i];
      const before = snap2.data()!;
      if (before.bypassBilling !== true && before.bypassBillingGrantId === undefined) continue;
      const stillCovering = coveringPerWs[i];
      // The same deterministic mirror rule as creation: bypass AND plan meter both recomputed
      // from the remaining grants (review P1: a remaining tester must not keep the ended
      // complimentary grant's Enterprise meter).
      const update2 = mirrorForOutcome(before, stillCovering, endedPlan, nowIso);
      t.update(doc.ref, update2);
      await writeAuditLogStrict(actor?.uid || 'system', actor?.email || '', 'PLATFORM_GRANT_REVOKED',
        `${mode === 'expired' ? 'Expired' : 'Revoked'} grant ${grantId} for ${grant.email || grant.uid}${reason ? `: ${reason}` : ''}`,
        doc.id, before, { ...before, ...update2 }, t);
      outcome.workspaces.push({ id: doc.id, name: String(before.name || doc.id) });
      if (stillCovering.length) outcome.stillBypassed.push(String(before.name || doc.id));
    }
    await writeAuditLogStrict(actor?.uid || 'system', actor?.email || '', 'PLATFORM_GRANT_REVOKED',
      `${mode === 'expired' ? 'Expired' : 'Revoked'} ${grant.kind} grant for ${grant.email || grant.uid}${reason ? `: ${reason}` : ''}`,
      'system', { grant }, { ...grant, status: mode, revokeReason: reason }, t);
    return outcome;
  };
  if (operationId?.trim()) {
    const operationType = mode === 'revoked' ? 'PLATFORM_GRANT_REVOKE' : 'PLATFORM_GRANT_EXPIRE';
    return executeIdempotent(
      deriveScopedOperationKey('system', operationType, operationId.trim()),
      {
        actor: actor?.uid || 'system', workspaceId: 'system', operationType, db,
        payloadHash: requestPayloadHash({ grantId, mode, reason }),
      },
      mutation,
    );
  }
  return db.runTransaction(mutation);
}

/** Revoke an active grant with a reason (B3: extend/expire/revoke are explicit, audited actions). */
export async function revokePlatformGrant(
  db: Firestore,
  actor: PlatformGrantActor,
  grantId: string,
  reason: string,
  operationId?: string,
): Promise<RevokeGrantResult> {
  const trimmed = String(reason || '').trim();
  if (!trimmed) throw httpError(400, 'A reason is required to revoke access');
  const result = await endGrant(db, actor, grantId, 'revoked', trimmed, new Date(), 'throw', operationId);
  // `onHandled: 'throw'` guarantees a result; the guard keeps the type honest.
  if (!result) throw httpError(409, 'This grant is already ended');
  return result;
}

/** Replace a grant's expiry (extend, or bring it forward). Past expiries are refused, not swept here. */
export async function extendPlatformGrant(
  db: Firestore,
  actor: PlatformGrantActor,
  grantId: string,
  expiresAt: string | null,
  reason?: string,
  operationId?: string,
): Promise<PlatformGrantRecord> {
  const reasonSuffix = reason && String(reason).trim() ? ` (${String(reason).trim()})` : '';
  const now = new Date();
  const mutation = async (t: Transaction): Promise<PlatformGrantRecord> => {
    // The future-date rule applies to new executions only: a committed extension replayed after
    // its requested expiry has passed must still return its recorded success (review P2).
    const end = expiresAt ? Date.parse(expiresAt) : null;
    if (expiresAt && (!Number.isFinite(end) || end! <= Date.now())) {
      throw httpError(400, 'The new expiry must be a valid future date (or null for no expiry)');
    }
    const ref = db.collection('platformGrants').doc(grantId);
    const snap = await t.get(ref);
    if (!snap.exists) throw httpError(404, 'No such access grant');
    const grant = grantFromDoc(snap.id, snap.data() || {});
    if (grant.status !== 'active') throw httpError(409, `This grant is already ${grant.status}`);

    const owned = await ownedWorkspaces(db, grant.uid, t);
    const { covered } = coveredWorkspaces(owned, grant.scope, grant.workspaceIds);
    const snaps = await Promise.all(covered.map(w => t.get(w.ref)));
    // Owner-complete covering per workspace, read BEFORE the first write (Firestore transactions
    // demand all reads first) — the same set the resolver answers with (review P2).
    const coveringPerWs = await Promise.all(snaps.map(async (snap2, i) => {
      if (!snap2.exists) return [];
      return (await activeCoveringGrants(db, workspaceOwnerUids(snap2.data()!), covered[i].id, now, t))
        .filter(g => g.id !== grantId);
    }));

    const nowIso = new Date().toISOString();
    t.update(ref, { expiresAt, updatedAt: nowIso });
    const after: PlatformGrantRecord = { ...grant, expiresAt };
    // The extended grant may become (or stop being) the longest-lasting covering grant, so every
    // covered mirror is recomputed with the same deterministic rule instead of patching a date —
    // the mirror id/expiry must keep matching what the resolver reports. The extended grant is
    // pushed in by construction (it was active by status even if its old expiry already passed).
    for (const [i, snap2] of snaps.entries()) {
      if (!snap2.exists) continue;
      const doc = covered[i];
      const before = snap2.data()!;
      if (before.bypassBilling !== true && before.bypassBillingGrantId === undefined) continue;
      const covering = [...coveringPerWs[i], after];
      if (!covering.length && before.bypassBillingGrantId !== grantId) continue;
      const update2 = mirrorForOutcome(before, covering, null, nowIso);
      t.update(doc.ref, update2);
      await writeAuditLogStrict(actor.uid, actor.email, 'PLATFORM_GRANT_EXTENDED',
        `Extended grant ${grantId} for ${grant.email || grant.uid} to ${expiresAt || 'no expiry'}${reasonSuffix}`,
        doc.id, { ...before }, { ...before, ...update2 }, t);
    }
    await writeAuditLogStrict(actor.uid, actor.email, 'PLATFORM_GRANT_EXTENDED',
      `Extended grant ${grantId} for ${grant.email || grant.uid} to ${expiresAt || 'no expiry'}${reasonSuffix}`,
      'system', { expiresAt: grant.expiresAt ?? null }, { expiresAt }, t);
    return after;
  };
  if (operationId?.trim()) {
    return executeIdempotent(
      deriveScopedOperationKey('system', 'PLATFORM_GRANT_EXTEND', operationId.trim()),
      {
        actor: actor.uid, workspaceId: 'system', operationType: 'PLATFORM_GRANT_EXTEND', db,
        payloadHash: requestPayloadHash({ grantId, expiresAt, reason: reason?.trim() || null }),
      },
      mutation,
    );
  }
  return db.runTransaction(mutation);
}

/**
 * An explicit plan override (A2's "optional explicit overrides"): the legacy Give-access levels
 * `none` / `pro` / `growth` set the plan fields without granting complimentary access. Any active
 * grant would contradict the override, so it is revoked in the same transaction — one intention,
 * one outcome, no mixed signals (C1/C5).
 */
export async function applyPlanOverride(
  db: Firestore,
  actor: PlatformGrantActor,
  target: { uid: string; email: string },
  fields: { bypassBilling: boolean; plan: string },
  reason: string,
  operationId?: string,
): Promise<{ workspaces: { id: string; name: string }[]; revokedGrants: string[]; stillBilled: string[] }> {
  const now = new Date();
  const nowIso = now.toISOString();
  const mutation = async (t: Transaction) => {
    // reads first: the person's grants, their owned workspaces, then the workspace rows
    const grantsSnap = await readQuery(db, db.collection('platformGrants').where('uid', '==', target.uid), t);
    const active = grantsSnap.docs
      .map(d => grantFromDoc(d.id, d.data() || {}))
      .filter(g => platformGrantActive(g, now));
    const owned = await ownedWorkspaces(db, target.uid, t);
    const snaps = await Promise.all(owned.map(w => t.get(w.ref)));
    // Owner-complete covering for every workspace, read BEFORE the revoke writes (Firestore
    // transactions demand all reads first): only CO-OWNERS' grants can survive this override —
    // the target's own are revoked below (review P2: TeamSettings reads the stored mirror, so a
    // co-owner's active grant must keep the bypass on this row instead of being cleared).
    const coveringPerWs = await Promise.all(snaps.map(async (snap2, i) => {
      if (!snap2.exists) return [];
      const owners = workspaceOwnerUids(snap2.data()!).filter(o => o !== target.uid);
      return sortLongestFirst(await activeCoveringGrants(db, owners, owned[i].id, now, t));
    }));

    for (const g of active) {
      t.update(db.collection('platformGrants').doc(g.id), {
        status: 'revoked', revokedAt: nowIso, revokedBy: actor, revokeReason: reason, updatedAt: nowIso,
      });
      await writeAuditLogStrict(actor.uid, actor.email, 'PLATFORM_GRANT_REVOKED',
        `Revoked ${g.kind} grant ${g.id} for ${target.email}: ${reason}`, 'system',
        { grant: g }, { ...g, status: 'revoked', revokeReason: reason }, t);
    }

    const outcome = { workspaces: [] as { id: string; name: string }[], revokedGrants: active.map(g => g.id), stillBilled: [] as string[] };
    for (const [i, snap] of snaps.entries()) {
      if (!snap.exists) continue;
      const doc = owned[i];
      const before = snap.data()!;
      const lead = coveringPerWs[i][0] || null;
      const update = {
        ...fields,
        // The override decides this person's access, but a co-owner's still-covering grant keeps
        // the workspace mirror bypassed — the flag TeamSettings reads must stay truthful.
        bypassBilling: fields.bypassBilling || lead !== null,
        bypassBillingGrantId: lead?.id ?? null,
        bypassBillingUntil: lead?.expiresAt ?? null,
        planBeforeGrant: null,
        // An explicit override is an operator decision: it also clears a preserved legacy bypass.
        legacyBypassBilling: false,
        updatedAt: nowIso,
      };
      t.update(doc.ref, update);
      await writeAuditLogStrict(actor.uid, actor.email, 'ADMIN_ACCESS_GIVEN',
        `Gave ${fields.plan} access to ${target.email}: ${reason}`,
        doc.id, before, { ...before, ...update }, t);
      const name = String(before.name || doc.id);
      outcome.workspaces.push({ id: doc.id, name });
      if (before.stripeSubscriptionId) outcome.stillBilled.push(name);
    }
    return outcome;
  };
  if (operationId?.trim()) {
    return executeIdempotent(
      deriveScopedOperationKey('system', 'PLATFORM_PLAN_OVERRIDE', operationId.trim()),
      {
        actor: actor.uid, workspaceId: 'system', operationType: 'PLATFORM_PLAN_OVERRIDE', db,
        payloadHash: requestPayloadHash({ uid: target.uid, fields, reason }),
      },
      mutation,
    );
  }
  return db.runTransaction(mutation);
}

/**
 * Sweep grants whose expiry has passed: flip them to `expired` and recompute the mirrors, so a
 * timed grant really ends without an operator noticing (A5). Returns what changed; safe to run
 * often and from a cron (cronRoutes) — each expired grant is one transaction.
 *
 * The sweep is resilient by design (review P1): a grant another operator already revoked or
 * extended is reported in `skipped` and never aborts the rest, and an unexpected per-grant
 * failure lands in `failed` while the remaining due grants are still processed.
 */
export interface ExpireDueResult {
  expired: string[];
  workspaces: string[];
  /** No longer due when its transaction ran (extended or already ended concurrently). */
  skipped: string[];
  /** Unexpected per-grant failures; the sweep continued past them. */
  failed: { id: string; message: string }[];
}

export async function expireDuePlatformGrants(db: Firestore, now = new Date()): Promise<ExpireDueResult> {
  const snap = await db.collection('platformGrants').where('status', '==', 'active').get();
  const due = snap.docs
    .map(d => grantFromDoc(d.id, d.data() || {}))
    .filter(g => g.expiresAt && Date.parse(g.expiresAt) <= now.getTime());
  const result: ExpireDueResult = { expired: [], workspaces: [], skipped: [], failed: [] };
  for (const g of due) {
    try {
      const r = await endGrant(db, null, g.id, 'expired', 'expiry reached', now, 'skip');
      if (!r) {
        result.skipped.push(g.id);
        continue;
      }
      result.expired.push(g.id);
      result.workspaces.push(...r.workspaces.map(w => w.id));
    } catch (err) {
      result.failed.push({ id: g.id, message: err instanceof Error ? err.message : String(err) });
    }
  }
  return result;
}

/**
 * The daily registry job `platformGrantExpiry` (B3/D): expiry is already enforced live — every gate
 * checks the grant's own `expiresAt` — so this pass only ends the rows that ran out and restores
 * their plan mirrors, keeping the stored state in step with enforcement by the morning run.
 * Naturally idempotent: a second pass finds nothing due.
 */
export async function runDailyPlatformGrantExpiry(): Promise<ExpireDueResult> {
  const result = await expireDuePlatformGrants(getDb());
  if (result.failed.length) {
    // A pass that failed to end a due grant is NOT a successful job (review P2): runCron records it.
    const detail = result.failed.slice(0, 3).map(f => `${f.id}: ${f.message}`).join('; ');
    throw new Error(`platform grant expiry ended ${result.expired.length} grant(s) but ${result.failed.length} failed — ${detail}`);
  }
  return result;
}

/** Grant rows (all, or one person's), newest first — the admin list behind B3. */
export async function listPlatformGrants(db: Firestore, uid?: string): Promise<PlatformGrantRecord[]> {
  if (uid) return grantsForUser(db, uid);
  // Order by grant time BEFORE the limit: the adapter's default document-id order would silently
  // drop the newest grant once a person has more rows than the page size (review).
  const snap = await db.collection('platformGrants').orderBy('grantedAt', 'desc').limit(200).get();
  return snap.docs
    .map(d => grantFromDoc(d.id, d.data() || {}))
    .sort((a, b) => (b.grantedAt || '').localeCompare(a.grantedAt || ''));
}
