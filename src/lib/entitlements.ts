import { planFor, type PlanId } from './plans';


export type PlatformGrantKind = 'complimentary' | 'tester';
export type PlatformGrantStatus = 'active' | 'revoked' | 'expired';
export type PlatformGrantLevel = 'full' | 'growth' | 'pro';
export type PlatformGrantScope = 'all_owned_workspaces' | 'selected_workspaces';

export interface PlatformGrantActor { uid: string; email: string }

export interface PlatformGrantRecord {
  id: string;
  uid: string;
  email?: string;
  kind: PlatformGrantKind;
  level?: PlatformGrantLevel;
  scope: PlatformGrantScope;
  workspaceIds?: string[];
  reason: string;
  purpose?: string;
  aiCredits?: number;
  grantedBy: PlatformGrantActor;
  grantedAt: string;
  expiresAt?: string | null;
  status: PlatformGrantStatus;
  revokedAt?: string | null;
  revokedBy?: PlatformGrantActor | null;
  revokeReason?: string | null;
}

export const MAX_GRANT_AI_CREDITS = 10_000_000;

export function grantAiCreditsForMonth(grants: PlatformGrantRecord[], now: Date): number {
  const month = now.toISOString().slice(0, 7);
  let total = 0;
  for (const g of grants) {
    if (!platformGrantActive(g, now)) continue;
    if (typeof g.aiCredits !== 'number' || !Number.isSafeInteger(g.aiCredits) || g.aiCredits < 1 || g.aiCredits > MAX_GRANT_AI_CREDITS) continue;
    if (String(g.grantedAt || '').slice(0, 7) !== month) continue;
    total += g.aiCredits;
  }
  return Math.min(MAX_GRANT_AI_CREDITS, total);
}

export function grantPlanLevel(level: PlatformGrantLevel | undefined): PlanId | null {
  if (level === 'full' || level === 'pro' || level === 'growth') return level === 'full' ? 'enterprise' : level;
  return null;
}

export function aiSpendBypassed(billingBypassed: boolean, tester: boolean): boolean {
  return billingBypassed && !tester;
}

export function platformGrantActive(grant: Pick<PlatformGrantRecord, 'status' | 'expiresAt'>, now: Date): boolean {
  if (grant.status !== 'active') return false;
  if (!grant.expiresAt) return true;
  const end = Date.parse(grant.expiresAt);
  return Number.isFinite(end) && end > now.getTime();
}

const PLAN_RANK: Record<string, number> = { free: 0, growth: 1, pro: 2, enterprise: 3 };

export function bestGrantPlan(grants: PlatformGrantRecord[]): PlanId | null {
  let best: PlanId | null = null;
  for (const g of grants) {
    if (g.kind !== 'complimentary') continue;
    const plan = grantPlanLevel(g.level);
    if (plan && (!best || PLAN_RANK[plan] > PLAN_RANK[best])) best = plan;
  }
  return best;
}

export function platformGrantCoversWorkspace(
  grant: PlatformGrantRecord,
  workspace: { uid?: unknown; id?: string },
  now: Date,
): boolean {
  if (!platformGrantActive(grant, now)) return false;
  if (grant.uid !== workspace.uid) return false;
  if (grant.scope === 'all_owned_workspaces') return true;
  return Array.isArray(grant.workspaceIds) && Boolean(workspace.id) && grant.workspaceIds.includes(String(workspace.id));
}


export interface PaidSubscriptionFacts {
  subscribed: boolean;
  subscriptionId: string | null;
  status: string | null;
  subscriptionPlan: string | null;
  planEndsAt: string | null;
  paymentStatus: string | null;
}

export interface EffectiveEntitlement {
  suspended: boolean;
  accessEnabled: boolean;
  billingBypassed: boolean;
  effectivePlan: PlanId;
  planSource: 'paid_subscription' | 'platform_grant' | 'plan_override' | 'legacy_bypass' | 'default_free' | 'grant_baseline';
  tester: boolean;
  grant: { id: string; kind: PlatformGrantKind; level?: PlatformGrantLevel; expiresAt: string | null } | null;
  paid: PaidSubscriptionFacts;
  sources: string[];
  discrepancies: string[];
}

export interface EntitlementWorkspaceInput {
  id?: string;
  uid?: unknown;
  plan?: unknown;
  bypassBilling?: unknown;
  bypassBillingGrantId?: unknown;
  bypassBillingUntil?: unknown;
  planBeforeGrant?: unknown;
  stripeSubscriptionId?: unknown;
  subscriptionStatus?: unknown;
  subscriptionPlan?: unknown;
  planEndsAt?: unknown;
  legacyBypassBilling?: unknown;
  paymentStatus?: unknown;
  accountStatus?: unknown;
  ownerUids?: unknown[];
}

function str(v: unknown): string | null {
  return typeof v === 'string' && v ? v : null;
}

function paidFacts(ws: EntitlementWorkspaceInput): PaidSubscriptionFacts {
  const subscriptionId = str(ws.stripeSubscriptionId);
  return {
    subscribed: Boolean(subscriptionId),
    subscriptionId,
    status: str(ws.subscriptionStatus),
    subscriptionPlan: str(ws.subscriptionPlan),
    planEndsAt: str(ws.planEndsAt),
    paymentStatus: str(ws.paymentStatus),
  };
}

export function resolveEffectiveEntitlement(
  ws: EntitlementWorkspaceInput,
  ownerGrants: PlatformGrantRecord[],
  now: Date = new Date(),
): EffectiveEntitlement {
  const paid = paidFacts(ws);
  const sources: string[] = [];
  const discrepancies: string[] = [];

  const suspended = ws.accountStatus === 'suspended';
  if (suspended) sources.push('account suspended by a platform operator');

  const ownerSet = (Array.isArray(ws.ownerUids) && ws.ownerUids.length
    ? ws.ownerUids.filter((u): u is string => typeof u === 'string' && Boolean(u))
    : [str(ws.uid)].filter((u): u is string => Boolean(u)));
  const covering = ownerGrants
    .filter(g => ownerSet.includes(g.uid) && platformGrantCoversWorkspace(g, { uid: g.uid, id: ws.id }, now))
    .sort((a, b) => {
      const ax = a.expiresAt ? Date.parse(a.expiresAt) : Number.POSITIVE_INFINITY;
      const bx = b.expiresAt ? Date.parse(b.expiresAt) : Number.POSITIVE_INFINITY;
      return bx - ax || (b.grantedAt || '').localeCompare(a.grantedAt || '');
    });
  const grant = covering[0] || null;

  for (const g of ownerGrants) {
    if (g.status === 'active' && g.expiresAt && !Number.isFinite(Date.parse(g.expiresAt))) {
      discrepancies.push(`grant ${g.id} has a malformed expiry (${g.expiresAt}) and is treated as inactive`);
    }
  }

  const mirrorSaysBypass = ws.bypassBilling === true;
  const mirrorGrantId = str(ws.bypassBillingGrantId);
  const mirrorUntil = str(ws.bypassBillingUntil);
  const mirrorExpired = Boolean(mirrorUntil && Date.parse(mirrorUntil) <= now.getTime());
  if (mirrorGrantId) {
    const mirrored = ownerGrants.find(g => g.id === mirrorGrantId);
    if (!mirrored) {
      discrepancies.push(`workspace bypass flag points at grant ${mirrorGrantId}, which no longer exists`);
    } else if (!platformGrantActive(mirrored, now)) {
      discrepancies.push(`workspace bypass flag follows grant ${mirrorGrantId}, which is ${mirrored.status}`);
    } else if (mirrorExpired) {
      discrepancies.push(`workspace bypass flag expired at ${mirrorUntil} but was not cleared`);
    }
  } else if (mirrorSaysBypass && ownerGrants.length === 0) {
    discrepancies.push('workspace has legacy bypassBilling with no grant record (pre-#1335 access)');
  }

  if (grant) {
    if (!mirrorSaysBypass) {
      discrepancies.push(`active grant ${grant.id} covers this workspace but the bypass mirror is off`);
    } else if (!mirrorGrantId) {
      discrepancies.push(`bypass mirror is on without the grant id of the deciding grant ${grant.id}`);
    } else if (mirrorGrantId !== grant.id) {
      discrepancies.push(`bypass mirror follows grant ${mirrorGrantId} while grant ${grant.id} decides access`);
    } else {
      const expectedUntil = grant.expiresAt ?? null;
      if ((mirrorUntil || null) !== expectedUntil) {
        discrepancies.push(`bypass mirror expires at ${mirrorUntil || 'never'} but grant ${grant.id} ends at ${expectedUntil || 'never'}`);
      }
    }
  }

  const billingBypassed = grant ? true
    : ((mirrorSaysBypass && !mirrorExpired && !mirrorGrantId) || ws.legacyBypassBilling === true);
  const tester = covering.some(g => g.kind === 'tester');

  let effectivePlan: PlanId;
  let planSource: EffectiveEntitlement['planSource'];
  const grantPlan = bestGrantPlan(covering);
  const storedPlan = planFor(str(ws.plan) || undefined).id;
  if (grantPlan) {
    effectivePlan = grantPlan;
    planSource = 'platform_grant';
    const sourceGrant = covering.find(g => g.kind === 'complimentary' && grantPlanLevel(g.level) === grantPlan);
    sources.push(`complimentary grant ${sourceGrant?.id ?? grant?.id ?? 'unknown'} (${grantPlan})`);
  } else if (grant) {
    effectivePlan = storedPlan;
    planSource = 'platform_grant';
    sources.push(`tester grant ${grant!.id} (plan meter unchanged)`);
  } else if (mirrorSaysBypass && !mirrorExpired && !mirrorGrantId) {
    effectivePlan = storedPlan;
    planSource = 'legacy_bypass';
    sources.push('legacy bypassBilling flag (no grant record)');
  } else if (paid.subscribed && paid.subscriptionPlan && storedPlan === planFor(paid.subscriptionPlan).id) {
    effectivePlan = storedPlan;
    planSource = 'paid_subscription';
    sources.push(`Stripe subscription ${paid.subscriptionId} (${paid.status || 'unknown'})`);
  } else if (str(ws.planBeforeGrant)) {
    const stripePlan = paid.subscribed ? paid.subscriptionPlan : null;
    const baseline = String(ws.planBeforeGrant);
    effectivePlan = planFor(stripePlan || baseline).id;
    planSource = 'grant_baseline';
    sources.push(stripePlan
      ? `stale grant mirror released to Stripe plan ${stripePlan} (baseline ${baseline})`
      : `stale grant mirror released to baseline ${baseline}`);
  } else if (storedPlan !== 'free') {
    effectivePlan = storedPlan;
    planSource = paid.subscribed ? 'paid_subscription' : 'plan_override';
    sources.push(paid.subscribed ? `plan from Stripe (${paid.status || 'unknown'})` : 'stored plan value');
  } else {
    effectivePlan = 'free';
    planSource = 'default_free';
    sources.push('free plan (no subscription, no grant)');
  }
  if (paid.subscribed && billingBypassed) {
    sources.push('still billed: the Stripe subscription is retained while complimentary access applies (A7)');
  }

  return {
    suspended,
    accessEnabled: !suspended,
    billingBypassed,
    effectivePlan,
    planSource,
    tester,
    grant: grant
      ? { id: grant.id, kind: grant.kind, ...(grant.level ? { level: grant.level } : {}), expiresAt: grant.expiresAt ?? null }
      : null,
    paid,
    sources,
    discrepancies,
  };
}
