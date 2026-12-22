import { createHash, randomBytes } from 'node:crypto';
import { getDb } from '../db/firestore';
import type { Firestore, Transaction, Query } from '../db/firestore';
import { writeAuditLogStrict } from '../http/serverKit';
import { deriveScopedOperationKey, executeIdempotent, requestPayloadHash } from '../utils/idempotency';
import {
  platformGrantActive,
  platformGrantCoversWorkspace,
  grantPlanLevel,
  type PlatformGrantActor,
  type PlatformGrantKind,
  type PlatformGrantLevel,
  type PlatformGrantRecord,
  type PlatformGrantScope,
} from '../../lib/entitlements';
import { sortLongestFirst, mirrorForOutcome } from './platformGrantMirror';
import { aiCreditsMirrorUpdate, validateGrantAiCredits } from './platformGrantCredits';
export { mirrorForOutcome } from './platformGrantMirror';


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
    ...(typeof data.aiCredits === 'number' && Number.isSafeInteger(data.aiCredits) && data.aiCredits > 0 ? { aiCredits: data.aiCredits } : {}),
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

async function readQuery(db: Firestore, q: Query<unknown>, t?: Transaction): Promise<Snap> {
  return (t ? t.get(q as never) : q.get()) as Promise<Snap>;
}

export async function grantsForUser(db: Firestore, uid: string, t?: Transaction): Promise<PlatformGrantRecord[]> {
  const snap = await readQuery(db, db.collection('platformGrants').where('uid', '==', uid), t);
  return snap.docs
    .map(d => grantFromDoc(d.id, d.data() || {}))
    .sort((a, b) => (b.grantedAt || '').localeCompare(a.grantedAt || ''));
}

export async function activeGrantsForUser(db: Firestore, uid: string, now = new Date(), t?: Transaction): Promise<PlatformGrantRecord[]> {
  const all = await grantsForUser(db, uid, t);
  return all.filter(g => platformGrantActive(g, now));
}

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

export async function ownerBillingBypassed(db: Firestore, ownerUid: string, now = new Date()): Promise<boolean> {
  if (!ownerUid) return false;
  const snap = await db.collection('platformGrants')
    .where('uid', '==', ownerUid)
    .where('status', '==', 'active')
    .get();
  return snap.docs.some(d => platformGrantActive(grantFromDoc(d.id, d.data() || {}), now));
}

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
  const legacyPreserved = wsData.legacyBypassBilling === true;
  if (flagFresh && !grantId) return { bypassed: true, covering: [], tester: false };
  const owners = workspaceOwnerUids(wsData);
  if (!owners.length) return { bypassed: legacyPreserved, covering: [], tester: false };
  const covering = await activeCoveringGrants(db, owners, workspaceId || String(wsData.id || ''), now, t);
  return { bypassed: legacyPreserved || covering.length > 0, covering, tester: covering.some(grant => grant.kind === 'tester') };
}

export async function workspaceBillingBypassed(
  db: Firestore,
  wsData: Record<string, unknown>,
  workspaceId?: string,
  now = new Date(),
  t?: Transaction,
): Promise<boolean> {
  return (await workspaceGrantState(db, wsData, workspaceId, now, t)).bypassed;
}

export type OwnedWorkspace = { id: string; ref: ReturnType<ReturnType<Firestore['collection']>['doc']>; data: () => Record<string, unknown> };

export async function ownedWorkspaces(db: Firestore, uid: string, t?: Transaction): Promise<OwnedWorkspace[]> {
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

export function coveredWorkspaces(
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
  aiCredits?: number;
  expiresAt?: string | null;
  durationDays?: number | null;
  operationId?: string;
}

export interface CreateGrantResult {
  grant: PlatformGrantRecord;
  workspaces: { id: string; name: string }[];
  coversFutureWorkspaces: boolean;
  rejectedWorkspaceIds: string[];
  stillBilled: string[];
}

export async function createPlatformGrant(
  db: Firestore,
  actor: PlatformGrantActor,
  input: CreateGrantInput,
): Promise<CreateGrantResult> {
  const reason = String(input.reason || '').trim();
  if (!reason) throw httpError(400, 'A reason is required for every access grant');
  const aiCredits = validateGrantAiCredits(input.aiCredits);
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
    const payloadHash = createHash('sha256').update(JSON.stringify({
      uid: input.uid, kind: input.kind, level: input.level ?? null, scope,
      workspaceIds: scope === 'selected_workspaces' ? (input.workspaceIds || []).map(String) : null,
      reason, purpose: input.purpose ? String(input.purpose) : null,
      aiCredits: aiCredits ?? null,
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
  const aiCredits = validateGrantAiCredits(input.aiCredits);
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
    ...(aiCredits !== undefined ? { aiCredits } : {}),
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
    const coveringPerWs = await Promise.all(snaps.map(async (snap, i) => {
      if (!snap.exists) return [];
      return activeCoveringGrants(db, workspaceOwnerUids(snap.data()!), coveredNow[i].id, now, t);
    }));

    t.set(db.collection('platformGrants').doc(grantId), { ...grant });
    for (const [i, snap] of snaps.entries()) {
      if (!snap.exists) continue;
      const doc = coveredNow[i];
      const before = snap.data()!;
      const coveringNow = [...coveringPerWs[i].filter(g => g.id !== grantId), grant];
      const update = mirrorForOutcome(before, coveringNow, null, nowIso);
      Object.assign(update, aiCreditsMirrorUpdate(before, coveringNow, now));
      if (before.bypassBilling === true && !before.bypassBillingGrantId && before.legacyBypassBilling !== true) {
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

export interface RevokeGrantResult {
  grant: PlatformGrantRecord;
  workspaces: { id: string; name: string }[];
  stillBypassed: string[];
}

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
      const end = grant.expiresAt ? Date.parse(grant.expiresAt) : Number.NaN;
      if (!grant.expiresAt || !Number.isFinite(end) || end > now.getTime()) return null;
    }

    const owned = await ownedWorkspaces(db, grant.uid, t);
    const { covered } = coveredWorkspaces(owned, grant.scope, grant.workspaceIds);
    const snaps = await Promise.all(covered.map(w => t.get(w.ref)));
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
      if (before.bypassBilling !== true && before.bypassBillingGrantId === undefined && before.aiCreditsGrantSource !== 'platform_grant' && grant.aiCredits === undefined) continue;
      const stillCovering = coveringPerWs[i];
      const update2 = mirrorForOutcome(before, stillCovering, endedPlan, nowIso);
      Object.assign(update2, aiCreditsMirrorUpdate(before, stillCovering, now, grant.aiCredits !== undefined));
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
  if (!result) throw httpError(409, 'This grant is already ended');
  return result;
}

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
    const coveringPerWs = await Promise.all(snaps.map(async (snap2, i) => {
      if (!snap2.exists) return [];
      return (await activeCoveringGrants(db, workspaceOwnerUids(snap2.data()!), covered[i].id, now, t))
        .filter(g => g.id !== grantId);
    }));

    const nowIso = new Date().toISOString();
    t.update(ref, { expiresAt, updatedAt: nowIso });
    const after: PlatformGrantRecord = { ...grant, expiresAt };
    for (const [i, snap2] of snaps.entries()) {
      if (!snap2.exists) continue;
      const doc = covered[i];
      const before = snap2.data()!;
      if (before.bypassBilling !== true && before.bypassBillingGrantId === undefined && before.aiCreditsGrantSource !== 'platform_grant' && grant.aiCredits === undefined) continue;
      const covering = [...coveringPerWs[i], after];
      if (!covering.length && before.bypassBillingGrantId !== grantId && before.aiCreditsGrantSource !== 'platform_grant') continue;
      const update2 = mirrorForOutcome(before, covering, null, nowIso);
      Object.assign(update2, aiCreditsMirrorUpdate(before, covering, now, grant.aiCredits !== undefined));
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
    const grantsSnap = await readQuery(db, db.collection('platformGrants').where('uid', '==', target.uid), t);
    const active = grantsSnap.docs
      .map(d => grantFromDoc(d.id, d.data() || {}))
      .filter(g => platformGrantActive(g, now));
    const owned = await ownedWorkspaces(db, target.uid, t);
    const snaps = await Promise.all(owned.map(w => t.get(w.ref)));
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
      const creditUpdate = aiCreditsMirrorUpdate(before, coveringPerWs[i], now, active.some(g => g.aiCredits !== undefined));
      const update = {
        ...fields,
        ...creditUpdate,
        bypassBilling: fields.bypassBilling || lead !== null,
        bypassBillingGrantId: lead?.id ?? null,
        bypassBillingUntil: lead?.expiresAt ?? null,
        planBeforeGrant: null,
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

export interface ExpireDueResult {
  expired: string[];
  workspaces: string[];
  skipped: string[];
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

export async function runDailyPlatformGrantExpiry(): Promise<ExpireDueResult> {
  const result = await expireDuePlatformGrants(getDb());
  if (result.failed.length) {
    const detail = result.failed.slice(0, 3).map(f => `${f.id}: ${f.message}`).join('; ');
    throw new Error(`platform grant expiry ended ${result.expired.length} grant(s) but ${result.failed.length} failed — ${detail}`);
  }
  return result;
}

export async function listPlatformGrants(db: Firestore, uid?: string): Promise<PlatformGrantRecord[]> {
  if (uid) return grantsForUser(db, uid);
  const snap = await db.collection('platformGrants').orderBy('grantedAt', 'desc').limit(200).get();
  return snap.docs
    .map(d => grantFromDoc(d.id, d.data() || {}))
    .sort((a, b) => (b.grantedAt || '').localeCompare(a.grantedAt || ''));
}
