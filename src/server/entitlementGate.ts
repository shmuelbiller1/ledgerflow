/**
 * The one "may this save bypass billing?" answer, resolved **inside a transaction** (QT1 × #1335 A3).
 *
 * ## Why this exists
 * The capacity gates ask two different questions, and they must ask them the same way:
 *
 *  - **Admission** (before the request runs: the middleware, the API authenticator, the usage screens) decides
 *    whether to refuse a caller early. Reading outside a transaction is fine there — nothing is being written
 *    and a stale answer only changes how friendly the refusal is.
 *  - **Admission at the commit boundary** (the quota slot, #1337/QT1) decides whether *this* journal entry is
 *    charged, at the moment it is written. There the answer must come from the same snapshot as the entry, or a
 *    grant revoked between the middleware and the save is honoured by one and ignored by the other.
 *
 * Before this module the commit-boundary gate read `workspaces.bypassBilling` directly. That mirror is not the
 * authority: #1335 *materialises* it on covered workspaces when a grant is created, so it is simply absent on a
 * workspace created **after** the grant (`all_owned_workspaces` covers it — A4), and it can be stale when a grant
 * is revoked between a manager's read and a worker's commit. A gate that reads the mirror refuses (or charges)
 * a paid workspace whose grant is live, and lets a workspace through that has lost its access.
 *
 * ## The contract (kept by #1339's `workspaceBillingBypassed`, and by the fallback below)
 * 1. `bypassBilling === true`, **no** `bypassBillingGrantId`, and no expired `bypassBillingUntil` ⇒ true.
 *    This is the pre-#1335 flag and it keeps working exactly as it always did.
 * 2. Otherwise an active covering grant decides, for the workspace's owners (creator + co-owners, the same
 *    ownership rule that wrote the mirror). A revoked or expired grant never bypasses, whatever the mirror says.
 * 3. Inside a transaction the grant read *is* a transactional read — the database snapshot decides, not a cache.
 * 4. No grant, no legacy flag ⇒ false: the ordinary, paid case.
 *
 * `ENTITLEMENT_CONTRACT_VERSION` names this contract so the integration with #1339 can be checked in CI rather
 * than argued about in review: `src/tests/qt1-entitlement-contract.test.ts` asserts that whenever both
 * implementations are present they give the same answer, and that this one keeps the four rules above.
 */
import type { Firestore } from './db/firestore';

/**
 * Bumped when the rules above change. `../lib/entitlements.ts` (#1339) is the other half of the same contract;
 * when it is in the tree the contract test compares the two resolvers directly.
 */
export const ENTITLEMENT_CONTRACT_VERSION = 1;

/** The grant fields the commit-boundary gate needs. A subset of #1339's `PlatformGrantRecord`. */
export interface GrantLike {
  id: string;
  uid: string;
  status: string;
  expiresAt?: string | null;
  scope?: string;
  workspaceIds?: string[];
}

/** The workspace fields the answer depends on. */
type WorkspaceLike = Record<string, unknown>;

const str = (value: unknown): string => (typeof value === 'string' ? value : '');

/** An active grant: `status === 'active'` and an expiry that is in the future (a malformed one is inert). */
export function activeGrant(grant: GrantLike, now: Date): boolean {
  if (grant.status !== 'active') return false;
  if (!grant.expiresAt) return true;
  const end = Date.parse(grant.expiresAt);
  return Number.isFinite(end) && end > now.getTime();
}

/** Whether one active grant covers one workspace (same rule #1339 wrote the mirror with). */
export function grantCovers(grant: GrantLike, workspace: { uid?: unknown; id?: string }, now: Date): boolean {
  if (!activeGrant(grant, now)) return false;
  if (grant.uid !== workspace.uid) return false;
  if (grant.scope !== 'selected_workspaces') return true;
  return Array.isArray(grant.workspaceIds) && Boolean(workspace.id) && grant.workspaceIds.includes(String(workspace.id));
}

/** The owners whose grants can cover a workspace: its creator and its co-owners. */
export function ownerUids(workspace: WorkspaceLike): string[] {
  const uids = new Set<string>();
  const uid = str(workspace.uid);
  if (uid) uids.add(uid);
  const roles = workspace.roles as Record<string, unknown> | undefined;
  if (roles && typeof roles === 'object') {
    for (const [person, role] of Object.entries(roles)) if (role === 'owner' && person) uids.add(person);
  }
  return [...uids];
}

/**
 * Rule 1 on its own: the pre-#1335 flag, with no grant behind it, decides without reading a grant record — so a
 * legacy bypass tenant pays for no extra read on every save, exactly as before #1335.
 */
export function legacyBypassDecides(workspace: WorkspaceLike, now: Date): boolean {
  // A pre-grant unlimited access preserved when a grant was issued (`legacyBypassBilling`) outlives that grant, as
  // `workspaceGrantState` and `resolveEffectiveEntitlement` already honor it; the commit gate must agree (Codex P1).
  if (workspace.legacyBypassBilling === true) return true;
  const until = str(workspace.bypassBillingUntil);
  const untilAt = until ? Date.parse(until) : null;
  const mirrorFresh = workspace.bypassBilling === true && (untilAt === null || (Number.isFinite(untilAt) && untilAt > now.getTime()));
  return mirrorFresh && !str(workspace.bypassBillingGrantId);
}

/**
 * The answer from a workspace document and any grants read for its owners — the pure half of the contract, so
 * both implementations can be compared without a database.
 */
export function billingBypassedFrom(workspace: WorkspaceLike, grants: readonly GrantLike[], now: Date): boolean {
  if (legacyBypassDecides(workspace, now)) return true;
  // Rule 2/4: otherwise the grants of the workspace's owners decide (a grant record outlives a missed mirror write
  // either way). Coverage is evaluated per owner — `grant.uid` must be that owner — which is exactly what #1339's
  // enforcement function `workspaceBillingBypassed` does: it reads each owner's grants and asks whether one covers
  // the workspace. (Its admin-side resolver compares grants to `workspace.uid` only, so it does not see a
  // co-owner's grant; the enforcement answer is the one a gate must follow, and the difference is reported on
  // #1339 rather than papered over by a third rule here.)
  const owners = ownerUids(workspace);
  const id = str(workspace.id) || undefined;
  return grants.some(grant => owners.includes(grant.uid) && grantCovers(grant, { uid: grant.uid, id }, now));
}

/**
 * The gate's answer, read inside `t` when a transaction is given so the snapshot that writes the entry is the
 * snapshot that decides whether it is charged.
 *
 * The query is deliberately by `uid` alone (not `status == 'active'`): the same predicate the resolver applies,
 * so a test can seed one grant per owner and the answer does not depend on which index the database chose.
 */
export async function billedWorkspaceBypass(
  db: Pick<Firestore, 'collection'>,
  workspace: WorkspaceLike,
  workspaceId?: string,
  now: Date = new Date(),
  /** The save's transaction: pass it so the grant read and the entry share one snapshot. */
  t?: unknown,
): Promise<boolean> {
  if (legacyBypassDecides(workspace, now)) return true;
  const owners = ownerUids(workspace);
  if (!owners.length) return false;
  const grants: GrantLike[] = [];
  for (const uid of owners) {
    // one query per owner: `in` over an array field would silently miss owners on some indexes
    const query = (db.collection('platformGrants') as unknown as {
      where(field: string, op: string, value: unknown): { get(): Promise<{ docs: Array<{ id: string; data(): Record<string, unknown> | undefined }> }> };
    }).where('uid', '==', uid);
    const snap = t
      ? await (t as { get<Q>(q: Q): Promise<{ docs: Array<{ id: string; data(): Record<string, unknown> | undefined }> }> }).get(query)
      : await query.get();
    for (const doc of snap.docs) {
      const data = doc.data() || {};
      grants.push({
        id: doc.id,
        uid: str(data.uid),
        status: str(data.status) || 'active',
        expiresAt: typeof data.expiresAt === 'string' ? data.expiresAt : null,
        scope: str(data.scope) || 'all_owned_workspaces',
        workspaceIds: Array.isArray(data.workspaceIds) ? data.workspaceIds.map(String) : undefined,
      });
    }
  }
  return billingBypassedFrom({ ...workspace, id: workspaceId ?? workspace.id }, grants, now);
}
