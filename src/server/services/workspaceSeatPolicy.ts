/**
 * CR5 (#1423) + #1335 B7: one seat-policy answer for every entry point.
 *
 * Invitations (`workspace.invite`), invitation acceptance (`invite.accept`), direct member adds
 * (`workspace.addmember` through the capacity gate and its commit-boundary check) and the usage /
 * billing screens all read the effective plan through `resolveEffectiveEntitlement`, the one seat
 * limit through `seatLimitFor`, and count the same occupied seats: every unique person in `members`
 * plus the creator (counted once), plus pending unexpired invitations.
 */
import { seatLimitFor, type PlanId } from '../../lib/plans';
import { resolveEffectiveEntitlement, type EffectiveEntitlement } from '../../lib/entitlements';
import { workspaceGrantState, workspaceOwnerUids } from './platformGrantService';
import type { Firestore, Transaction } from '../db/firestore';
import { workspaceMemberIds } from '../../areas/platform/domain/workspaceMembership';

export interface WorkspaceSeatPolicy {
  effective: EffectiveEntitlement;
  effectivePlan: PlanId;
  /** Effective limit: explicit `maxSeats`, else the effective plan's seats (Free 1). */
  maxSeats: number;
  /** Unique members plus the creator plus pending, unexpired invitations. */
  usedSeats: number;
  pendingInvites: number;
  /** True while an active covering grant (or preserved legacy bypass) waives the seat cap. */
  bypassed: boolean;
}

type Read = (query: ReturnType<ReturnType<Firestore['collection']>['where']>) => Promise<{
  docs: Array<{ id?: string; data(): unknown }>;
}>;

/**
 * Pending, unexpired invitations for one workspace. `excludeInviteId` leaves out the invitation
 * currently being accepted (its own pending row must not count against its own seat).
 */
export async function pendingInviteSeats(
  db: Firestore,
  workspaceId: string,
  read: Read,
  now = new Date(),
  excludeInviteId?: string,
): Promise<number> {
  const collection = db.collection('invites');
  // Minimal unit-test doubles only provide doc(); the real Firestore collection always has where().
  if (typeof (collection as unknown as { where?: unknown }).where !== 'function') return 0;
  const rows = await read(collection.where('workspaceId', '==', workspaceId));
  return rows.docs.filter(doc => {
    const invite = doc.data() as { id?: string; token?: string; status?: string; expiresAt?: string };
    if (excludeInviteId && (doc.id === excludeInviteId || invite.id === excludeInviteId || invite.token === excludeInviteId)) return false;
    return (invite.status ?? 'pending') === 'pending' && !(invite.expiresAt && Date.parse(invite.expiresAt) <= now.getTime());
  }).length;
}

/** Resolve the one seat-policy answer for a workspace. Pass `tx` to read inside a transaction. */
export async function resolveWorkspaceSeatPolicy(
  db: Firestore,
  workspaceId: string,
  wsData: Record<string, unknown>,
  now = new Date(),
  tx?: Transaction,
  excludeInviteId?: string,
): Promise<WorkspaceSeatPolicy> {
  const grantState = await workspaceGrantState(db, wsData, workspaceId, now, tx);
  const effective = resolveEffectiveEntitlement(
    { ...wsData, id: workspaceId, ownerUids: workspaceOwnerUids(wsData), plan: String(wsData.plan ?? 'free').toLowerCase() },
    grantState.covering,
    now,
  );
  const members = workspaceMemberIds(wsData);
  const pendingInvites = await pendingInviteSeats(
    db,
    workspaceId,
    (query) => tx ? tx.get(query) as never : query.get() as never,
    now,
    excludeInviteId,
  );
  return {
    effective,
    effectivePlan: effective.effectivePlan,
    maxSeats: seatLimitFor(effective.effectivePlan, wsData.maxSeats),
    usedSeats: new Set(members).size + pendingInvites,
    pendingInvites,
    bypassed: grantState.bypassed,
  };
}
