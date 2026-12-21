import type { Firestore } from '../db/firestore';
import {
  resolveEffectiveEntitlement,
  type PlatformGrantKind,
  type PlatformGrantLevel,
  type PlatformGrantRecord,
  type PlatformGrantScope,
} from '../../lib/entitlements';
import {
  coveredWorkspaces,
  grantsForUser,
  ownedWorkspaces,
  workspaceOwnerUids,
} from './platformGrantService';

function httpError(status: number, message: string): Error {
  const err = new Error(message) as Error & { status?: number };
  err.status = status;
  return err;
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
