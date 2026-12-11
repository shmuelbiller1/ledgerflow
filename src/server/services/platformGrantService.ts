import { getDb } from '../db/firestore';
import type { Firestore, Transaction, Query } from '../db/firestore';
import { writeAuditLogStrict } from '../http/serverKit';
import {
  platformGrantActive,
  platformGrantCoversWorkspace,
  grantPlanLevel,
  bestGrantPlan,
  type PlatformGrantActor,
  type PlatformGrantKind,
  type PlatformGrantLevel,
  type PlatformGrantRecord,
  type PlatformGrantScope,
} from '../../lib/entitlements';
import { planFor, type PlanId } from '../../lib/plans';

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
  const untilRaw = typeof wsData.bypassBillingUntil === 'string' ? wsData.bypassBillingUntil : '';
  const until = untilRaw ? Date.parse(untilRaw) : null;
  const flagFresh = wsData.bypassBilling === true && (until === null || (Number.isFinite(until) && until > now.getTime()));
  const grantId = typeof wsData.bypassBillingGrantId === 'string' ? wsData.bypassBillingGrantId : '';
  if (flagFresh && !grantId) return true;
  // Same ownership definition as grant creation (review P1): creator AND co-owners.
  const owners = workspaceOwnerUids(wsData);
  if (!owners.length) return false;
  return Boolean(await activeCoveringGrant(db, owners, workspaceId || String(wsData.id || ''), now, t));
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

function sortLongestFirst(grants: PlatformGrantRecord[]): PlatformGrantRecord[] {
  return [...grants].sort((a, b) => {
    const ax = a.expiresAt ? Date.parse(a.expiresAt) : Number.POSITIVE_INFINITY;
    const bx = b.expiresAt ? Date.parse(b.expiresAt) : Number.POSITIVE_INFINITY;
    return bx - ax || (b.grantedAt || '').localeCompare(a.grantedAt || '');
  });
}

/**
 * THE mirror rule — one deterministic function for create, revoke and expiry (review P1):
 * the grants in `covering` remain active for this workspace (possibly none), and `endedPlan` is
 * the plan the grant that just ended contributed (null for tester grants and at creation).
 *
 * - **Bypass** follows the remaining grants (the longest-lasting decides the mirror id), or the
 *   preserved pre-#1335 flag when no grant remains.
 * - **Plan meter** becomes the strongest remaining complimentary plan. When none remains it is
 *   restored only if the ended grant still owned the meter: the current Stripe plan first
 *   (`subscriptionPlan` — never a stale snapshot over a newer webhook), else the recorded
 *   pre-grant baseline, else Free. A meter the grant never displaced is left alone, so an audited
 *   Pro override survives a tester grant's revocation.
 */
function mirrorForOutcome(
  wsBefore: Record<string, unknown>,
  covering: PlatformGrantRecord[],
  endedPlan: PlanId | null,
  nowIso: string,
): Record<string, unknown> {
  const lead = sortLongestFirst(covering)[0] || null;
  const bestPlan = bestGrantPlan(covering);
  const storedPlan = planFor(typeof wsBefore.plan === 'string' && wsBefore.plan ? wsBefore.plan : undefined).id;
  const commercial = typeof wsBefore.subscriptionPlan === 'string' && wsBefore.subscriptionPlan ? wsBefore.subscriptionPlan : null;
  const mirror: Record<string, unknown> = {
    bypassBilling: lead ? true : wsBefore.legacyBypassBilling === true,
    bypassBillingGrantId: lead?.id ?? null,
    bypassBillingUntil: lead?.expiresAt ?? null,
    updatedAt: nowIso,
  };
  const meterOwnedByEnded = Boolean(endedPlan) && storedPlan === endedPlan;
  if (bestPlan) {
    if (storedPlan !== bestPlan) {
      // The baseline is recorded independently of the bypass flag, so a tester grant that already
      // set the flag cannot stop a complimentary grant from saving what was there (review P1).
      if (wsBefore.planBeforeGrant === undefined) {
        mirror.planBeforeGrant = wsBefore.plan === undefined ? null : wsBefore.plan;
      }
      mirror.plan = bestPlan;
    }
  } else if (meterOwnedByEnded) {
    mirror.plan = commercial ?? (wsBefore.planBeforeGrant === undefined || wsBefore.planBeforeGrant === null
      ? 'free'
      : String(wsBefore.planBeforeGrant));
    mirror.planBeforeGrant = null;
  } else if (!lead && wsBefore.planBeforeGrant !== undefined) {
    // No grant remains and the ended grant no longer owns the meter: drop the stale snapshot
    // without restoring it over a newer plan (review P1: never resurrect an obsolete baseline).
    mirror.planBeforeGrant = null;
  }
  // A pre-#1335 bypass that a grant temporarily replaced survives the grant's lifecycle:
  // `legacyBypassBilling` is recorded when the grant is created and never cleared here.
  return mirror;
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

  const now = new Date();
  const nowIso = now.toISOString();
  const grantId = `${GRANT_ID_PREFIX}${now.getTime().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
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

  // Validate the scope against the owned set before touching anything (A4, C5).
  const owned = await ownedWorkspaces(db, input.uid);
  const { covered, rejected } = coveredWorkspaces(owned, scope, input.workspaceIds);
  if (scope === 'selected_workspaces' && rejected.length) {
    throw httpError(400, `Not owned by this person: ${rejected.join(', ')}`);
  }
  if (scope === 'selected_workspaces' && covered.length === 0) {
    throw httpError(409, 'This person owns none of the selected workspaces; nothing was changed');
  }

  const result: CreateGrantResult = {
    grant,
    workspaces: [],
    coversFutureWorkspaces: scope === 'all_owned_workspaces' && covered.length === 0,
    rejectedWorkspaceIds: rejected,
    stillBilled: [],
  };

  await db.runTransaction(async t => {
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
    const existingActive = (await activeGrantsForUser(db, input.uid, now, t)).filter(g => g.id !== grantId);
    const snaps = await Promise.all(coveredNow.map(w => t.get(w.ref)));

    t.set(db.collection('platformGrants').doc(grantId), { ...grant });
    for (const [i, snap] of snaps.entries()) {
      if (!snap.exists) continue;
      const doc = coveredNow[i];
      const before = snap.data()!;
      // One deterministic mirror from ALL covering grants (the new one plus everything already
      // active), so overlapping tester/complimentary grants resolve the same way as the resolver.
      const coveringNow = [
        ...existingActive.filter(g => platformGrantCoversWorkspace(g, { uid: g.uid, id: doc.id }, now)),
        grant,
      ];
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
  });
  return result;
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
): Promise<RevokeGrantResult | null> {
  const nowIso = now.toISOString();
  return db.runTransaction(async t => {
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
    const remaining = (await activeGrantsForUser(db, grant.uid, now, t)).filter(g => g.id !== grantId);
    const snaps = await Promise.all(covered.map(w => t.get(w.ref)));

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
      const stillCovering = remaining.filter(g => platformGrantCoversWorkspace(g, { uid: g.uid, id: doc.id }, now));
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
  });
}

/** Revoke an active grant with a reason (B3: extend/expire/revoke are explicit, audited actions). */
export async function revokePlatformGrant(
  db: Firestore,
  actor: PlatformGrantActor,
  grantId: string,
  reason: string,
): Promise<RevokeGrantResult> {
  const trimmed = String(reason || '').trim();
  if (!trimmed) throw httpError(400, 'A reason is required to revoke access');
  const result = await endGrant(db, actor, grantId, 'revoked', trimmed, new Date());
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
): Promise<PlatformGrantRecord> {
  const end = expiresAt ? Date.parse(expiresAt) : null;
  if (expiresAt && (!Number.isFinite(end) || end! <= Date.now())) {
    throw httpError(400, 'The new expiry must be a valid future date (or null for no expiry)');
  }
  const reasonSuffix = reason && String(reason).trim() ? ` (${String(reason).trim()})` : '';
  const now = new Date();
  return db.runTransaction(async t => {
    const ref = db.collection('platformGrants').doc(grantId);
    const snap = await t.get(ref);
    if (!snap.exists) throw httpError(404, 'No such access grant');
    const grant = grantFromDoc(snap.id, snap.data() || {});
    if (grant.status !== 'active') throw httpError(409, `This grant is already ${grant.status}`);

    const owned = await ownedWorkspaces(db, grant.uid, t);
    const { covered } = coveredWorkspaces(owned, grant.scope, grant.workspaceIds);
    const activeBefore = await activeGrantsForUser(db, grant.uid, now, t);
    const snaps = await Promise.all(covered.map(w => t.get(w.ref)));

    const nowIso = new Date().toISOString();
    t.update(ref, { expiresAt, updatedAt: nowIso });
    const after: PlatformGrantRecord = { ...grant, expiresAt };
    // The extended grant may become (or stop being) the longest-lasting covering grant, so every
    // covered mirror is recomputed with the same deterministic rule instead of patching a date —
    // the mirror id/expiry must keep matching what the resolver reports. The extended grant is
    // included by construction: it was active by status even if its old expiry already passed.
    const activeAfter = [...activeBefore.filter(g => g.id !== grantId), after];
    for (const [i, snap2] of snaps.entries()) {
      if (!snap2.exists) continue;
      const doc = covered[i];
      const before = snap2.data()!;
      if (before.bypassBilling !== true && before.bypassBillingGrantId === undefined) continue;
      const covering = activeAfter.filter(g => platformGrantCoversWorkspace(g, { uid: g.uid, id: doc.id }, now));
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
  });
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
): Promise<{ workspaces: { id: string; name: string }[]; revokedGrants: string[] }> {
  const now = new Date();
  const nowIso = now.toISOString();
  return db.runTransaction(async t => {
    // reads first: the person's grants, their owned workspaces, then the workspace rows
    const grantsSnap = await readQuery(db, db.collection('platformGrants').where('uid', '==', target.uid), t);
    const active = grantsSnap.docs
      .map(d => grantFromDoc(d.id, d.data() || {}))
      .filter(g => platformGrantActive(g, now));
    const owned = await ownedWorkspaces(db, target.uid, t);
    const snaps = await Promise.all(owned.map(w => t.get(w.ref)));

    for (const g of active) {
      t.update(db.collection('platformGrants').doc(g.id), {
        status: 'revoked', revokedAt: nowIso, revokedBy: actor, revokeReason: reason, updatedAt: nowIso,
      });
      await writeAuditLogStrict(actor.uid, actor.email, 'PLATFORM_GRANT_REVOKED',
        `Revoked ${g.kind} grant ${g.id} for ${target.email}: ${reason}`, 'system',
        { grant: g }, { ...g, status: 'revoked', revokeReason: reason }, t);
    }

    const outcome = { workspaces: [] as { id: string; name: string }[], revokedGrants: active.map(g => g.id) };
    for (const [i, snap] of snaps.entries()) {
      if (!snap.exists) continue;
      const doc = owned[i];
      const before = snap.data()!;
      const update = {
        ...fields,
        bypassBillingGrantId: null,
        bypassBillingUntil: null,
        planBeforeGrant: null,
        // An explicit override is an operator decision: it also clears a preserved legacy bypass.
        legacyBypassBilling: false,
        updatedAt: nowIso,
      };
      t.update(doc.ref, update);
      await writeAuditLogStrict(actor.uid, actor.email, 'ADMIN_ACCESS_GIVEN',
        `Gave ${fields.plan} access to ${target.email}: ${reason}`,
        doc.id, before, { ...before, ...update }, t);
      outcome.workspaces.push({ id: doc.id, name: String(before.name || doc.id) });
    }
    return outcome;
  });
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
  return expireDuePlatformGrants(getDb());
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
