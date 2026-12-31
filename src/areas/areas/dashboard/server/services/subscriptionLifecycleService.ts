import type { Firestore, Transaction } from '../db/firestore';
import { FieldValue } from '../db/firestore';
import { PLANS, billingCycleOf, planFor, planPriceCents } from '../../lib/plans';
import { addMonthsYMD } from '../../lib/calendarDate';
import { booksAtRest } from '../../lib/scheduledWork';
import { logger } from '../utils/logger';
import { getShardedCounterValue } from './shardedCounterService';
import { getStripe } from './stripeService';

/**
 * The workspace's own plan after checkout, as Stripe tells us (owner, 4 Dec: "month to month like a
 * subscription, cancel and resume"):
 * - `customer.subscription.updated`: a cancel booked for the end of the paid month, taking it back
 *   (resume), the date the paid month ends, the subscription's status (active, past due…), and a plan
 *   changed in Stripe. The plan stays until Stripe ends the subscription (`customer.subscription.deleted`).
 * - `invoice.paid` for a monthly renewal: the plan's compute credits are topped up to the plan's amount
 *   (unused credits are not added on top; owner decision in docs/FOR_YOU.md "Plan renewal credits").
 * - a plan paid by the year is renewed by Stripe once a year, so the nightly run tops up its credits each month
 *   (`refillYearlyPlans`): the same credits as a plan paid by the month.
 * Each Stripe event is handled once (kept in `stripeProcessedEvents` with its outcome).
 */
type Result = 'recorded' | 'already_processed' | 'not_found' | 'ignored';

/** The compute credits a paid plan grants each month (the checkout grant, src/server/routes/stripeWebhookRoutes.ts). */
export function planCredits(plan: string | undefined | null): number {
  return planFor(plan).id === 'enterprise' ? 10_000_000 : 1_000_000;
}

const idOf = (v: string | { id: string } | null | undefined) => (typeof v === 'string' ? v : v?.id || '');
const isoFromUnix = (seconds: unknown) => (typeof seconds === 'number' && Number.isFinite(seconds) ? new Date(seconds * 1000).toISOString() : null);

async function findWorkspace(db: Firestore, t: Transaction, subscriptionId: string, customerId: string) {
  let found = subscriptionId ? await t.get(db.collection('workspaces').where('stripeSubscriptionId', '==', subscriptionId).limit(1)) : null;
  if ((!found || found.empty) && customerId) found = await t.get(db.collection('workspaces').where('stripeCustomerId', '==', customerId).limit(1));
  return found && !found.empty ? found.docs[0] : null;
}

export interface SubscriptionLike {
  id: string;
  customer?: string | { id: string } | null;
  status?: string | null;
  cancel_at_period_end?: boolean | null;
  cancel_at?: number | null;
  current_period_end?: number | null;
  items?: { data?: Array<{ current_period_end?: number | null; price?: { unit_amount?: number | null; currency?: string | null; recurring?: { interval?: string | null } | null } | null }> } | null;
  metadata?: Record<string, string> | null;
}

/**
 * The plan a subscription is really paying for (Codex on #1168): its price, not the checkout's `metadata.plan`,
 * which Stripe does not change when the plan is switched in the billing portal. A monthly or yearly price equal to a paid
 * plan's price is that plan; with no price on the subscription, the metadata; otherwise the plan is left as is.
 */
export function subscribedPlan(sub: SubscriptionLike): string | null {
  const price = sub.items?.data?.[0]?.price;
  if (price && typeof price.unit_amount === 'number') {
    const interval = price.recurring?.interval ?? 'month';
    if (interval !== 'month' && interval !== 'year') return null;
    // plan prices are in US dollars: the same number in another currency is not that plan
    if (price.currency?.toLowerCase() !== 'usd') return null;
    return PLANS.find(p => p.monthlyUsd > 0 && planPriceCents(p, interval) === price.unit_amount)?.id ?? null;
  }
  const named = sub.metadata?.plan;
  return named && PLANS.some(p => p.id === named && p.monthlyUsd > 0) ? named : null;
}

/**
 * Stripe does not deliver events in order (Codex on #1168): a cancel's event can arrive after the resume's.
 * The subscription as Stripe has it now is read instead of the event's snapshot; if Stripe cannot be reached,
 * the snapshot is used.
 */
async function currentSubscription(sub: SubscriptionLike): Promise<SubscriptionLike> {
  try {
    const latest = await getStripe().subscriptions.retrieve(sub.id);
    return latest as unknown as SubscriptionLike;
  } catch {
    return sub;
  }
}

/** What an earlier subscription left on the books: its end day and its late payment say nothing about the next one. */
export const NO_EARLIER_SUBSCRIPTION = { currentPeriodEnd: null, paymentStatus: null } as const;

export async function recordSubscriptionUpdated(db: Firestore, eventId: string, eventType: string, delivered: SubscriptionLike): Promise<Result> {
  const eventRef = db.collection('stripeProcessedEvents').doc(eventId);
  if ((await eventRef.get()).exists) return 'already_processed';
  const sub = await currentSubscription(delivered);
  return db.runTransaction(async t => {
    if ((await t.get(eventRef)).exists) return 'already_processed';
    const ws = await findWorkspace(db, t, sub.id, idOf(sub.customer));
    // only the workspace's current subscription changes it: an ended or replaced one (found by the
    // customer) must not bring a plan back
    const stale = Boolean(ws && ws.data()?.stripeSubscriptionId !== sub.id);
    if (ws && !stale) {
      const periodEnd = isoFromUnix(sub.current_period_end ?? sub.items?.data?.[0]?.current_period_end);
      const endsAt = sub.cancel_at_period_end ? periodEnd : isoFromUnix(sub.cancel_at);
      const known = subscribedPlan(sub);
      const interval = sub.items?.data?.[0]?.price?.recurring?.interval;
      t.set(ws.ref, {
        subscriptionStatus: String(sub.status || 'active'),
        // a cancel booked for later: the plan stays until this date, then Stripe ends it
        planEndsAt: endsAt,
        ...(periodEnd ? { currentPeriodEnd: periodEnd } : {}),
        ...(sub.status === 'active' || sub.status === 'trialing' ? { paymentStatus: 'active' } : {}),
        ...(sub.status === 'past_due' || sub.status === 'unpaid' ? { paymentStatus: 'past_due' } : {}),
        // `plan` is the effective meter; `subscriptionPlan` is the Stripe-side fact (never
        // written by grants), so entitlements can always tell the two apart (#1335 review).
        ...(known ? { plan: known, subscriptionPlan: known } : {}),
        // a switch between paying by the month and by the year
        ...(known && interval ? { billingCycle: billingCycleOf(interval) } : {}),
      }, { merge: true });
    }
    t.set(eventRef, {
      id: eventId, type: eventType,
      outcome: !ws ? 'no_workspace' : stale ? 'old_subscription' : sub.cancel_at_period_end || sub.cancel_at ? 'plan_ends_later' : 'plan_updated',
      ...(ws ? { workspaceId: ws.id } : {}),
      processedAt: FieldValue.serverTimestamp(),
    });
    return ws && !stale ? 'recorded' : 'not_found';
  });
}

/**
 * What tops the credits up to the plan's amount; unused credits are never added on top. The signed balance:
 * an overspent (negative) balance is still topped up to the plan amount (Codex on #1168).
 */
async function creditsMissing(db: Firestore, t: Transaction, workspaceId: string, data: Record<string, unknown>, plan: string): Promise<number> {
  const baseline = data.computeCreditBalance !== undefined ? Number(data.computeCreditBalance) : 0;
  return Math.max(0, planCredits(plan) - await getShardedCounterValue(db, workspaceId, 'computeCreditBalance', baseline, t));
}

/**
 * Whether a plan paid by the year is due its next month of credits on `today`: a month has begun, counted from the
 * day the year started, since the last top-up. The first month of each year is left to the checkout and to Stripe's own
 * renewal, whichever of its notices arrives first, so nobody is topped up twice for it.
 */
export function yearlyRefillDue(books: Record<string, unknown>, today: string): boolean {
  if (books.billingCycle !== 'yearly' || !books.stripeSubscriptionId || books.paymentStatus === 'past_due') return false;
  if (books.subscriptionStatus !== 'active' && books.subscriptionStatus !== 'trialing') return false;
  const day = (value: unknown) => (typeof value === 'string' ? value.slice(0, 10) : '');
  const paidUntil = day(books.currentPeriodEnd), upgraded = day(books.lastUpgradedAt), renewed = day(books.lastRenewedAt);
  const last = renewed > upgraded ? renewed : upgraded;
  if (!last || (paidUntil && paidUntil <= today)) return false;
  const yearly = paidUntil || upgraded || last;
  const anchor = Number(yearly.slice(8, 10));
  const thisMonth = addMonthsYMD(today, 0, anchor);
  const began = thisMonth <= today ? thisMonth : addMonthsYMD(today, -1, anchor);
  return last < began && began.slice(5, 7) !== yearly.slice(5, 7);
}

/** The nightly run: tops up the plans paid by the year whose next month began. Returns how many. */
export async function refillYearlyPlans(db: Firestore, now = new Date()): Promise<number> {
  const today = now.toISOString().slice(0, 10);
  const yearly = await db.collection('workspaces').where('billingCycle', '==', 'yearly').get();
  let refilled = 0;
  for (const { id, ref } of yearly.docs) {
    try {
      const done = await db.runTransaction(async t => {
        const data = (await t.get(ref)).data() || {};
        if (booksAtRest(data) || !yearlyRefillDue(data, today)) return false;
        const added = await creditsMissing(db, t, id, data, String(data.subscriptionPlan || data.plan || ''));
        t.set(ref, { ...(added > 0 ? { computeCreditBalance: FieldValue.increment(added) } : {}), lastRenewedAt: now.toISOString() }, { merge: true });
        return true;
      });
      if (done) refilled += 1;
    } catch (err) {
      // the others still get theirs; this one is due again tomorrow
      logger.error('Monthly credits of a yearly plan were not added', { workspaceId: id, error: err instanceof Error ? err.message : String(err) });
    }
  }
  return refilled;
}

export interface PaidInvoiceLike {
  id?: string;
  customer?: string | { id: string } | null;
  subscription?: string | { id: string } | null;
  parent?: { subscription_details?: { subscription?: string | { id: string } | null } | null } | null;
  billing_reason?: string | null;
}

export async function recordSubscriptionRenewed(db: Firestore, eventId: string, eventType: string, invoice: PaidInvoiceLike): Promise<Result> {
  const eventRef = db.collection('stripeProcessedEvents').doc(eventId);
  const subscriptionId = idOf(invoice.subscription ?? invoice.parent?.subscription_details?.subscription);
  // the plan just paid for, from Stripe, so a plan change that takes effect at this renewal is granted at its
  // new amount even when this event arrives before the subscription update (Codex on #1168)
  const renewing = invoice.billing_reason === 'subscription_cycle' && subscriptionId;
  const paidPlan = renewing && !(await eventRef.get()).exists ? subscribedPlan(await currentSubscription({ id: subscriptionId })) : null;
  return db.runTransaction(async t => {
    if ((await t.get(eventRef)).exists) return 'already_processed';
    // the first payment is the checkout, which grants already; only a renewal tops up
    if (invoice.billing_reason !== 'subscription_cycle' || !subscriptionId) {
      t.set(eventRef, { id: eventId, type: eventType, outcome: 'ignored', processedAt: FieldValue.serverTimestamp() });
      return 'ignored';
    }
    // Stripe can send two events for one invoice (Codex on #1168): the invoice's renewal is claimed once
    const claimRef = invoice.id ? db.collection('stripeProcessedEvents').doc(`renewal_${invoice.id}`) : null;
    const claimed = claimRef ? (await t.get(claimRef)).exists : false;
    const ws = await findWorkspace(db, t, subscriptionId, idOf(invoice.customer));
    const data = ws?.data() || {};
    const ours = ws && data.stripeSubscriptionId === subscriptionId;
    let added = 0;
    if (ws && ours && !claimed) {
      const plan = paidPlan ?? String(data.plan || '');
      added = await creditsMissing(db, t, ws.id, data, plan);
      // every read above, then the writes (the transaction requires that order)
      if (claimRef) t.set(claimRef, { id: `renewal_${invoice.id}`, type: 'renewal_claim', workspaceId: ws.id, eventId, processedAt: FieldValue.serverTimestamp() });
      t.set(ws.ref, {
        ...(added > 0 ? { computeCreditBalance: FieldValue.increment(added) } : {}),
        paymentStatus: 'active',
        // Stripe fact stored twice on purpose: `plan` is the meter, `subscriptionPlan` the source.
        ...(paidPlan ? { plan: paidPlan, subscriptionPlan: paidPlan } : {}),
        lastRenewedAt: new Date().toISOString(),
      }, { merge: true });
    }
    t.set(eventRef, {
      id: eventId, type: eventType, outcome: !ours ? 'no_workspace' : claimed ? 'renewal_already_granted' : 'plan_renewed',
      ...(ws ? { workspaceId: ws.id } : {}),
      ...(ours && !claimed ? { creditsAdded: added } : {}),
      processedAt: FieldValue.serverTimestamp(),
    });
    return !ours ? 'not_found' : claimed ? 'already_processed' : 'recorded';
  });
}
