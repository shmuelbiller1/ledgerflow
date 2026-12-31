import { createHmac, timingSafeEqual } from 'node:crypto';
import type { Firestore } from '../db/firestore';
import {
  grantAiCreditsForMonth,
  platformGrantActive,
  platformGrantCoversWorkspace,
  resolveEffectiveEntitlement,
  type PlatformGrantKind,
  type PlatformGrantLevel,
  type PlatformGrantRecord,
  type PlatformGrantScope,
} from '../../lib/entitlements';
import { validateGrantAiCredits } from './platformGrantCredits';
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
  /** Explicit AI credits for the grant month (B3); validated, never priced here. */
  aiCredits?: number;
}

export interface GrantPreviewWorkspace {
  id: string;
  name: string;
  before: { effectivePlan: string; planSource: string; billingBypassed: boolean; tester: boolean; aiCreditsGranted: number };
  after: { effectivePlan: string; planSource: string; billingBypassed: boolean; tester: boolean; aiCreditsGranted: number };
  stillBilled: boolean;
}

export interface PreviewGrantResult {
  ok: boolean;
  /** Server-issued proof that this exact preview input was seen; required by the create route. */
  previewId: string;
  blockingReason: string | null;
  coversFutureWorkspaces: boolean;
  rejectedWorkspaceIds: string[];
  stillBilled: string[];
  workspaces: GrantPreviewWorkspace[];
  expiresAt: string | null;
  /** The explicit AI-credit amount and the month it applies to (one month, no rollover). */
  aiCredits: { grant: number; month: string; appliesTo: string };
}

/** The displayed before/after effects an administrator confirms in the preview. */
export type GrantPreviewEffects = Pick<
  PreviewGrantResult,
  'blockingReason' | 'coversFutureWorkspaces' | 'rejectedWorkspaceIds' | 'stillBilled' | 'workspaces' | 'aiCredits'
>;

function previewEffectsCanonical(effects: GrantPreviewEffects) {
  return {
    blockingReason: effects.blockingReason,
    coversFutureWorkspaces: effects.coversFutureWorkspaces,
    rejectedWorkspaceIds: [...effects.rejectedWorkspaceIds].map(String).sort((a, b) => a.localeCompare(b)),
    stillBilled: [...effects.stillBilled].map(String).sort((a, b) => a.localeCompare(b)),
    workspaces: effects.workspaces
      .map(w => ({
        id: w.id,
        name: w.name,
        before: w.before,
        after: w.after,
        stillBilled: w.stillBilled,
      }))
      .sort((a, b) => a.id.localeCompare(b.id)),
    aiCredits: { grant: effects.aiCredits.grant, month: effects.aiCredits.month },
  };
}

/** Stable token over the canonical preview input, its displayed effects, outcome and UTC credit month. */
export function grantPreviewToken(
  input: PreviewGrantInput,
  ok: boolean,
  month = new Date().toISOString().slice(0, 7),
  effects: GrantPreviewEffects | null = null,
): string {
  const canonical = {
    uid: input.uid,
    kind: input.kind,
    level: input.kind === 'complimentary' ? input.level ?? null : null,
    scope: input.scope || 'all_owned_workspaces',
    workspaceIds: (input.scope || 'all_owned_workspaces') === 'selected_workspaces'
      ? [...(input.workspaceIds || [])].map(String).sort((a, b) => a.localeCompare(b))
      : [],
    durationDays: input.durationDays ?? null,
    expiresAt: input.durationDays ? null : (input.expiresAt ?? null),
    aiCredits: input.aiCredits ?? null,
    creditMonth: month,
    ok,
    effects: effects ? previewEffectsCanonical(effects) : null,
  };
  const secret = process.env.SYSTEM_SALT;
  if (!secret) throw new Error('SYSTEM_SALT is required to mint grant preview tokens');
  return createHmac('sha256', secret).update(JSON.stringify(canonical), 'utf8').digest('hex');
}

/** Constant-time comparison of a caller-supplied previewId with the expected token. */
export function grantPreviewTokenMatches(
  input: PreviewGrantInput,
  ok: boolean,
  previewId: string,
  month = new Date().toISOString().slice(0, 7),
  effects: GrantPreviewEffects | null = null,
): boolean {
  const expected = grantPreviewToken(input, ok, month, effects);
  const a = Buffer.from(previewId, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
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
  const aiCredits = validateGrantAiCredits(input.aiCredits);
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
    ...(aiCredits !== undefined ? { aiCredits } : {}),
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
    const covers = (g: PlatformGrantRecord) => platformGrantActive(g, now) && owners.includes(g.uid)
      && platformGrantCoversWorkspace(g, { uid: g.uid, id: w.id }, now);
    const beforeCredits = grantAiCreditsForMonth(ownerGrants.filter(covers), now);
    const afterCredits = grantAiCreditsForMonth([...ownerGrants.filter(covers), provisional], now);
    workspaces.push({
      id: w.id,
      name,
      before: { effectivePlan: before.effectivePlan, planSource: before.planSource, billingBypassed: before.billingBypassed, tester: before.tester, aiCreditsGranted: beforeCredits },
      after: { effectivePlan: after.effectivePlan, planSource: after.planSource, billingBypassed: after.billingBypassed, tester: after.tester, aiCreditsGranted: afterCredits },
      stillBilled: Boolean(wsData.stripeSubscriptionId),
    });
  }
  const ok = blockingReason === null;
  const month = now.toISOString().slice(0, 7);
  const aiCreditsSummary: PreviewGrantResult['aiCredits'] = {
    grant: aiCredits ?? 0,
    month,
    appliesTo: 'each covered workspace in the grant month; not rolled over',
  };
  const effects: GrantPreviewEffects = {
    blockingReason,
    coversFutureWorkspaces: scope === 'all_owned_workspaces',
    rejectedWorkspaceIds: rejected,
    stillBilled,
    workspaces,
    aiCredits: aiCreditsSummary,
  };
  return {
    ok,
    previewId: grantPreviewToken(input, ok, month, effects),
    blockingReason,
    coversFutureWorkspaces: effects.coversFutureWorkspaces,
    rejectedWorkspaceIds: rejected,
    stillBilled,
    workspaces,
    expiresAt: computedExpiry,
    aiCredits: aiCreditsSummary,
  };
}
