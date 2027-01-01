/**
 * Read and enforcement queries for durable platform access grants: who owns a workspace, which
 * active grants cover it, and whether billing is bypassed. All reads use the same ownership rule
 * as grant creation.
 */
import type { Firestore, Transaction } from '../../../server/db/firestore';
import {
  platformGrantActive,
  platformGrantCoversWorkspace,
  type PlatformGrantActor,
  type PlatformGrantRecord,
  type PlatformGrantScope,
} from '../../../lib/entitlements';
import { grantFromDoc, readQuery } from '../../../server/services/platformGrantRecords';
import { workspaceRole } from '../domain/workspaceMembership';
import { workspaceOwnerIds } from '../domain/workspaceRoster';
import { workspacesForPerson, type WorkspaceRecord } from '../../../server/services/workspaceOwners';
import { assertPlatformAdminAuthority } from './platformAdminDirectory';

/** Recheck a verified HTTP administrator in the same transaction as the grant mutation/replay. */
export async function assertPlatformGrantActorAuthority(
  db: Firestore,
  actor: PlatformGrantActor,
  t?: Transaction,
): Promise<void> {
  await assertPlatformAdminAuthority(db, actor, t);
}

/** Keep request-only directory claims out of durable grant/audit projections. */
export function actorForRecord(actor: PlatformGrantActor): PlatformGrantActor {
  return { uid: actor.uid, email: actor.email };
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
 * THE ownership policy, defined once (review P1): the creator and explicit workspace owners.
 * Grant creation (`ownedWorkspaces`), grant enforcement
 * (`workspaceBillingBypassed`) and every mirror write must all use this same definition, so a
 * grant to a co-owner is honoured by the capacity gates exactly as a grant to the creator.
 */
export function workspaceOwnerUids(wsData: Record<string, unknown>): string[] {
  return workspaceOwnerIds(wsData);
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

export type OwnedWorkspace = WorkspaceRecord;

/**
 * Workspaces a person owns under the one canonical rule: creator, a current role owner, or an
 * explicit additional owner. Reads go through `t` when called inside a transaction.
 */
export async function ownedWorkspaces(db: Firestore, uid: string, t?: Transaction): Promise<OwnedWorkspace[]> {
  const workspaces = await workspacesForPerson(db, uid, t);
  return workspaces.filter(workspace => workspaceRole(workspace.data(), uid) === 'owner');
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

