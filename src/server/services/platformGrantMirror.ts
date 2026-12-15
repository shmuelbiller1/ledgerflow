/**
 * THE mirror rule as its own module: the single deterministic plan/bypass computation shared by
 * grant create, revoke, expiry and bootstrap (review P1 — one function, no drift), kept out of
 * the service file so each stays readable (quality ratchet).
 */
import { bestGrantPlan, type PlatformGrantRecord } from '../../lib/entitlements';
import { planFor, type PlanId } from '../../lib/plans';

export function sortLongestFirst(grants: PlatformGrantRecord[]): PlatformGrantRecord[] {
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
export function mirrorForOutcome(
  wsBefore: Record<string, unknown>,
  covering: PlatformGrantRecord[],
  endedPlan: PlanId | null,
  nowIso: string,
): Record<string, unknown> {
  const lead = sortLongestFirst(covering)[0] || null;
  const bestPlan = bestGrantPlan(covering);
  const storedPlan = planFor(typeof wsBefore.plan === 'string' && wsBefore.plan ? wsBefore.plan : undefined).id;
  // The commercial plan is a CURRENT subscription fact: `subscriptionPlan` only counts while the
  // workspace still points at a live Stripe subscription (review P2 — a canceled subscription
  // clears `stripeSubscriptionId` and `subscriptionPlan`, and without this check a stale copy
  // would resurrect the canceled paid plan the moment the grant ends).
  const commercial = typeof wsBefore.stripeSubscriptionId === 'string' && wsBefore.stripeSubscriptionId
    && typeof wsBefore.subscriptionPlan === 'string' && wsBefore.subscriptionPlan
    ? wsBefore.subscriptionPlan : null;
  const mirror: Record<string, unknown> = {
    bypassBilling: lead ? true : wsBefore.legacyBypassBilling === true,
    bypassBillingGrantId: lead?.id ?? null,
    bypassBillingUntil: lead?.expiresAt ?? null,
    updatedAt: nowIso,
  };
  // The grant only "owns" the meter when it actually displaced it — a recorded baseline is the
  // displacement marker (review P2: an Enterprise workspace that already sat on the grant's plan
  // never got a baseline, and treating value equality as ownership downgraded it to Free after a
  // full grant/revoke cycle).
  const meterOwnedByEnded = Boolean(endedPlan) && storedPlan === endedPlan
    && wsBefore.planBeforeGrant !== undefined && wsBefore.planBeforeGrant !== null;
  if (bestPlan) {
    if (storedPlan !== bestPlan) {
      // The baseline is recorded independently of the bypass flag, so a tester grant that already
      // set the flag cannot stop a complimentary grant from saving what was there (review P1).
      // A cleared `null` is a fresh baseline too — otherwise a second grant cycle restores Free
      // instead of the plan it displaced (review P2). When another active grant still owns the
      // meter `storedPlan === bestPlan` and this branch never runs, so an in-flight baseline is
      // never overwritten. Always record a VALUE (an absent plan is `free`) so "a grant displaced
      // this meter" stays detectable at read time after the sweep has missed this workspace.
      if (wsBefore.planBeforeGrant === undefined || wsBefore.planBeforeGrant === null) {
        mirror.planBeforeGrant = wsBefore.plan === undefined || wsBefore.plan === null
          ? 'free'
          : String(wsBefore.plan);
      }
      mirror.plan = bestPlan;
    }
  } else if (meterOwnedByEnded) {
    mirror.plan = commercial ?? (wsBefore.planBeforeGrant === undefined || wsBefore.planBeforeGrant === null
      ? 'free'
      : String(wsBefore.planBeforeGrant));
    mirror.planBeforeGrant = null;
  } else if (!lead && wsBefore.planBeforeGrant !== undefined) {
    // No grant remains and the ended grant never owned the meter — but the baseline is RETAINED,
    // not dropped (review P1: a tester revoked before the sweep must not erase the provenance of
    // a still-displaced meter; an expired complimentary grant is invisible to `covering` yet the
    // sweep still has to restore from this value). The resolver prefers Stripe's live plan, and
    // an explicit override clears the baseline itself, so a retained value is never resurrected
    // over a newer plan — only enforced until the sweep releases the mirror. A live Stripe plan
    // makes the snapshot irrelevant (the resolver prefers it), so that case still clears it.
    if (commercial || wsBefore.plan === wsBefore.planBeforeGrant) mirror.planBeforeGrant = null;
  }
  // A pre-#1335 bypass that a grant temporarily replaced survives the grant's lifecycle:
  // `legacyBypassBilling` is recorded when the grant is created and never cleared here.
  return mirror;
}
