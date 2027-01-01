/**
 * The one effective-entitlement model (issue #1335, A2–A7).
 *
 * Platform administration used to live in four overlapping places: the workspace `bypassBilling` /
 * `plan` fields written by GiveAccess, the `PUT /api/v1/admin/users/:userId` role route, Stripe
 * webhooks writing `plan`/`subscriptionStatus`, and per-user `customLimit` fields nothing enforced.
 * This module defines the concepts separately and resolves them into one answer per workspace, so
 * the admin screens, the customer billing screens and the server's capacity gates agree.
 *
 * ## The concepts (never conflate them)
 * 1. **Verified identity** — Supabase auth: email confirmation, ban/suspension, MFA, providers.
 * 2. **Platform admin privilege** — `users.role === 'admin'` + the `admins` index + the `admin`
 *    sign-in claim. Never implied by plan, tester status or workspace roles.
 * 3. **Workspace membership role** — owner/member roles inside one workspace (`workspaces.roles`).
 * 4. **Commercial paid subscription** — Stripe facts only: `stripeSubscriptionId`,
 *    `subscriptionStatus`, `subscriptionPlan`, `planEndsAt`, `paymentStatus`. Stripe is the
 *    authority for whether money is owed; an entitlement grant can never claim charges stopped.
 * 5. **Complimentary entitlement** — a durable `platformGrants` record (kind `complimentary` or
 *    `tester`) with actor, reason, scope, dates and revocation history (A5).
 * 6. **Operational suspension** — `users.accountStatus === 'suspended'`: blocks the person, never
 *    deletes books and never touches billing facts.
 * 7. **Usage/credit grants** — workspace `aiCreditsGranted(+Month)`, `computeCreditBalance`, and
 *    explicit per-workspace limit overrides (`maxSeats`, `maxEntities`, …).
 *
 * ## Precedence when resolving one workspace (A3)
 * 1. **Suspension first**: a suspended account has no access regardless of plan or grant. Billing
 *    facts are untouched (E3: suspension never deletes books as a side effect).
 * 2. **Stripe facts win for money**: `paid.*` reflects the stored Stripe state and is never
 *    overwritten by a grant (A7, C3).
 * 3. **An active covering grant wins for access**: `billingBypassed` is true while a complimentary
 *    or tester grant covering this workspace is active (not revoked, not expired). A complimentary
 *    grant also raises the plan meter to its level (`full` → enterprise); a tester grant leaves the
 *    plan meter alone and never implies admin rights.
 * 4. **Mirror fields must agree with grants**: `bypassBilling`, `bypassBillingGrantId` and
 *    `bypassBillingUntil` on the workspace are materialised copies the legacy gates read. When they
 *    disagree with the grant records the *grants* win and the disagreement is reported in
 *    `discrepancies` — surfaced, not hidden (C5).
 * 5. **Expiry and revocation**: `expiresAt <= now` or `status !== 'active'` makes a grant inert,
 *    whatever the mirror still says. With several grants, every covering active grant bypasses
 *    billing; the reported grant is the one that lasts longest (latest `expiresAt`, then newest).
 * 6. **Plan without a grant** comes from the workspace `plan` field — written by Stripe (paid) or
 *    by an explicit audited plan override; `planSource` says which.
 * 7. **No invented defaults**: a workspace with nothing set resolves to the Free plan with no
 *    bypass, exactly as the gates behave today.
 */
import { planFor, type PlanId } from './plans';

// ---------------------------------------------------------------------------
// Durable platform grants (collection: platformGrants)
// ---------------------------------------------------------------------------

/** What the grant gives: complimentary access is a gift of access; tester is a labelled cohort. */
export type PlatformGrantKind = 'complimentary' | 'tester';
/** `waiting`: given to an address that has no account yet (services/waitingGrants.ts); it gives nothing until then. */
export type PlatformGrantStatus = 'active' | 'revoked' | 'expired' | 'waiting';
/** The access level a complimentary grant maps to. `full` is the historical name for enterprise. */
export type PlatformGrantLevel = 'full' | 'growth' | 'pro';
export type PlatformGrantScope = 'all_owned_workspaces' | 'selected_workspaces';

export interface PlatformGrantActor {
  uid: string;
  email: string;
  /** Optional request-directory state used only for a fresh admin check; never persisted as authority. */
  admin?: boolean;
  role?: string;
  platformAdminDirectoryChecked?: boolean;
  developerWorkspaceId?: string;
  usedApiKeyId?: string;
  assistantSandboxId?: string;
  agentGrantId?: string;
}

export interface PlatformGrantRecord {
  id: string;
  uid: string;
  /** Denormalised at grant time so the directory can search without a second lookup. */
  email?: string;
  kind: PlatformGrantKind;
  /** Complimentary grants only: which plan meter they raise. */
  level?: PlatformGrantLevel;
  scope: PlatformGrantScope;
  /** Present when scope is `selected_workspaces`. */
  workspaceIds?: string[];
  /** Why this grant exists — required, shown in the audit trail. */
  reason: string;
  /** Tester purpose / cohort note (E7); optional, never a substitute for `reason`. */
  purpose?: string;
  /** Explicit AI credits the admin chose for the grant month (B3). No price or cost policy is implied. */
  aiCredits?: number;
  grantedBy: PlatformGrantActor;
  grantedAt: string;
  /** ISO timestamp, or null for a grant with no expiry. */
  expiresAt?: string | null;
  status: PlatformGrantStatus;
  /** Waiting grants only: how many days it lasts once the person has an account. */
  durationDays?: number;
  revokedAt?: string | null;
  revokedBy?: PlatformGrantActor | null;
  revokeReason?: string | null;
}

/**
 * Safety ceiling for one explicit AI-credit grant (technical bound only, not a price or allowance
 * policy). Credits follow the existing one-month `aiCreditsGrantedMonth` rule: they count only in
 * the UTC month of `grantedAt`, while the grant is active, and never roll over.
 */
export const MAX_GRANT_AI_CREDITS = 10_000_000;

/** Credits granted by currently active grants for the UTC month of `now`. */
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

/** The plan meter a complimentary grant raises a workspace to. */
export function grantPlanLevel(level: PlatformGrantLevel | undefined): PlanId | null {
  if (level === 'full' || level === 'pro' || level === 'growth') return level === 'full' ? 'enterprise' : level;
  return null;
}

/**
 * A grant counts only while active and unexpired (A5: expiry is part of the record).
 * A malformed nonempty expiry is treated as **inactive**, never as "no expiry": a corrupted
 * legacy/imported record must not silently become indefinite access (review P2).
 */
/** Tester classification never waives hard external-AI spend controls, even while workspace billing is bypassed. */
export function aiSpendBypassed(billingBypassed: boolean, tester: boolean): boolean {
  return billingBypassed && !tester;
}

export function platformGrantActive(grant: Pick<PlatformGrantRecord, 'status' | 'expiresAt'>, now: Date): boolean {
  if (grant.status !== 'active') return false;
  if (!grant.expiresAt) return true;
  const end = Date.parse(grant.expiresAt);
  return Number.isFinite(end) && end > now.getTime();
}

/** Plan rank for choosing the strongest complimentary grant when several cover one workspace. */
const PLAN_RANK: Record<string, number> = { free: 0, growth: 1, pro: 2, enterprise: 3 };

/** The strongest plan meter among the given covering grants (null when none is complimentary). */
export function bestGrantPlan(grants: PlatformGrantRecord[]): PlanId | null {
  let best: PlanId | null = null;
  for (const g of grants) {
    if (g.kind !== 'complimentary') continue;
    const plan = grantPlanLevel(g.level);
    if (plan && (!best || PLAN_RANK[plan] > PLAN_RANK[best])) best = plan;
  }
  return best;
}

/** Does this grant cover that workspace of that owner? Future workspaces are covered by scope. */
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

// ---------------------------------------------------------------------------
// The resolver
// ---------------------------------------------------------------------------

/** The Stripe-side facts of one workspace, exactly as stored (A7). */
export interface PaidSubscriptionFacts {
  subscribed: boolean;
  subscriptionId: string | null;
  /** Stripe's status for the subscription (active, past_due, canceled, …). */
  status: string | null;
  /** The plan the subscription pays for, recorded by the webhook from the price (C3). */
  subscriptionPlan: string | null;
  planEndsAt: string | null;
  paymentStatus: string | null;
}

/** What one workspace actually is, after precedence (A3). */
export interface EffectiveEntitlement {
  /** Suspension blocks access; it says nothing about money (E3). */
  suspended: boolean;
  /** Whether ordinary access is allowed at all. */
  accessEnabled: boolean;
  /** No platform charges/seat/API/credit gates apply while true (the legacy `bypassBilling`). */
  billingBypassed: boolean;
  effectivePlan: PlanId;
  planSource: 'paid_subscription' | 'platform_grant' | 'plan_override' | 'legacy_bypass' | 'default_free' | 'grant_baseline';
  /** True while a covering tester grant is active (label only: never admin, never other books). */
  tester: boolean;
  /** The grant that decided access, if any. */
  grant: { id: string; kind: PlatformGrantKind; level?: PlatformGrantLevel; expiresAt: string | null } | null;
  paid: PaidSubscriptionFacts;
  /** Human-readable provenance for every value that has a source (B2 "show source of each"). */
  sources: string[];
  /** Mirror-versus-grant disagreements found while resolving (C5: reported, not hidden). */
  discrepancies: string[];
}

/** The workspace fields the resolver reads (a subset of the stored document). */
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
  /** Legacy pre-#1335 bypass preserved across a grant's life (review P2: honored until the sweep clears it). */
  legacyBypassBilling?: unknown;
  paymentStatus?: unknown;
  /** Operational suspension recorded on the owning person's profile (E3). */
  accountStatus?: unknown;
  /**
   * Every current owner of this workspace (creator plus co-owners from `roles`) — the SAME
   * ownership definition `workspaceOwnerUids` gives enforcement, so a co-owner's grant decides
   * here exactly as it does in `workspaceBillingBypassed` (review P2). Absent: the creator only.
   */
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
    // Only the field the Stripe lifecycle writes is authoritative: `plan` is the effective meter
    // and a grant may have raised it, so falling back to it would report the grant plan as Stripe's.
    subscriptionPlan: str(ws.subscriptionPlan),
    planEndsAt: str(ws.planEndsAt),
    paymentStatus: str(ws.paymentStatus),
  };
}

/**
 * Resolve one workspace. `ownerGrants` must be the grant records of the workspace's owner
 * (`ws.uid`); pass `[]` when unknown — the mirror fields are then the only evidence.
 */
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

  // The covering grants, longest-lasting first — each one of them bypasses billing (A3.5).
  // Ownership follows enforcement (review P2): every current owner counts, not just the creator.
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

  // A corrupted expiry is inert, but never silently (review P2): surface it.
  for (const g of ownerGrants) {
    if (g.status === 'active' && g.expiresAt && !Number.isFinite(Date.parse(g.expiresAt))) {
      discrepancies.push(`grant ${g.id} has a malformed expiry (${g.expiresAt}) and is treated as inactive`);
    }
  }

  // Mirror disagreement detection (C5): the stored bypass flag vs. the grant records.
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

  // The expected mirror is the deciding grant's: flag, id and expiry must all match it (C5).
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

  // A preserved legacy bypass is independent of the grant mirror: while the sweep has not cleared
  // the expired grant's mirror (or the until-date has passed), the legacy entitlement still stands
  // (review P2: the workspace must not lose its unlimited seats between expiry and the sweep).
  const billingBypassed = grant ? true
    : ((mirrorSaysBypass && !mirrorExpired && !mirrorGrantId) || ws.legacyBypassBilling === true);
  // The tester label follows every active covering grant, not just the one that decides access:
  // a permanent complimentary grant may win the tie-break while a tester grant still applies.
  const tester = covering.some(g => g.kind === 'tester');

  // Plan meter: the strongest complimentary grant raises it; otherwise the stored plan stands.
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
    // A baseline value is written only when a grant displaces the meter, and every grant-end path
    // clears it — so a value with no covering grant means the sweep has not released the mirror
    // yet (the grant expired before `platformGrantExpiry` ran). Enforce the plan the workspace
    // actually pays for: Stripe's plan first, else the recorded baseline — never the stale grant
    // plan (review P1: a Free workspace must not keep Enterprise capacity or its 125k AI credits).
    // The Stripe fact only counts while the subscription pointer is live (review P2): after a
    // cancellation `stripeSubscriptionId` is null and any leftover `subscriptionPlan` is stale.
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
