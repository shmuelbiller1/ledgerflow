import type { Firestore, Transaction } from '../db/firestore';
import { FieldValue } from '../db/firestore';
import { PLANS, planFor } from '../../lib/plans';
import { getShardedCounterValue } from './shardedCounterService';

/**
 * The workspace's own plan after checkout, as Stripe tells us (owner, 4 Dec: "month to month like a
 * subscription, cancel and resume"):
 * - `customer.subscription.updated`: a cancel booked for the end of the paid month, taking it back
 *   (resume), the date the paid month ends, the subscription's status (active, past due…), and a plan
 *   changed in Stripe. The plan stays until Stripe ends the subscription (`customer.subscription.deleted`).
 * - `invoice.paid` for a monthly renewal: the plan's compute credits are topped up to the plan's amount
 *   (unused credits are not added on top; owner decision in docs/FOR_YOU.md "Plan renewal credits").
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
  items?: { data?: Array<{ current_period_end?: number | null }> } | null;
  metadata?: Record<string, string> | null;
}

export async function recordSubscriptionUpdated(db: Firestore, eventId: string, eventType: string, sub: SubscriptionLike): Promise<Result> {
  const eventRef = db.collection('stripeProcessedEvents').doc(eventId);
  return db.runTransaction(async t => {
    if ((await t.get(eventRef)).exists) return 'already_processed';
    const ws = await findWorkspace(db, t, sub.id, idOf(sub.customer));
    // only the workspace's current subscription changes it: an ended or replaced one (found by the
    // customer) must not bring a plan back
    const stale = Boolean(ws && ws.data()?.stripeSubscriptionId !== sub.id);
    if (ws && !stale) {
      const periodEnd = isoFromUnix(sub.current_period_end ?? sub.items?.data?.[0]?.current_period_end);
      const endsAt = sub.cancel_at_period_end ? periodEnd : isoFromUnix(sub.cancel_at);
      const requested = sub.metadata?.plan;
      const known = requested && PLANS.some(p => p.id === requested && p.monthlyUsd > 0) ? requested : null;
      t.set(ws.ref, {
        subscriptionStatus: String(sub.status || 'active'),
        // a cancel booked for later: the plan stays until this date, then Stripe ends it
        planEndsAt: endsAt,
        ...(periodEnd ? { currentPeriodEnd: periodEnd } : {}),
        ...(sub.status === 'active' || sub.status === 'trialing' ? { paymentStatus: 'active' } : {}),
        ...(sub.status === 'past_due' || sub.status === 'unpaid' ? { paymentStatus: 'past_due' } : {}),
        ...(known ? { plan: known } : {}),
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

export interface PaidInvoiceLike {
  customer?: string | { id: string } | null;
  subscription?: string | { id: string } | null;
  parent?: { subscription_details?: { subscription?: string | { id: string } | null } | null } | null;
  billing_reason?: string | null;
}

export async function recordSubscriptionRenewed(db: Firestore, eventId: string, eventType: string, invoice: PaidInvoiceLike): Promise<Result> {
  const eventRef = db.collection('stripeProcessedEvents').doc(eventId);
  const subscriptionId = idOf(invoice.subscription ?? invoice.parent?.subscription_details?.subscription);
  return db.runTransaction(async t => {
    if ((await t.get(eventRef)).exists) return 'already_processed';
    // the first payment is the checkout, which grants already; only a monthly renewal tops up
    if (invoice.billing_reason !== 'subscription_cycle' || !subscriptionId) {
      t.set(eventRef, { id: eventId, type: eventType, outcome: 'ignored', processedAt: FieldValue.serverTimestamp() });
      return 'ignored';
    }
    const ws = await findWorkspace(db, t, subscriptionId, idOf(invoice.customer));
    const data = ws?.data() || {};
    const ours = ws && data.stripeSubscriptionId === subscriptionId;
    let added = 0;
    if (ws && ours) {
      const grant = planCredits(String(data.plan || ''));
      const baseline = data.computeCreditBalance !== undefined ? Number(data.computeCreditBalance) : 0;
      const now = await getShardedCounterValue(db, ws.id, 'computeCreditBalance', baseline, t);
      added = Math.max(0, grant - Math.max(0, now));
      t.set(ws.ref, {
        ...(added > 0 ? { computeCreditBalance: FieldValue.increment(added) } : {}),
        paymentStatus: 'active',
        lastRenewedAt: new Date().toISOString(),
      }, { merge: true });
    }
    t.set(eventRef, {
      id: eventId, type: eventType, outcome: ours ? 'plan_renewed' : 'no_workspace',
      ...(ws ? { workspaceId: ws.id } : {}),
      ...(ours ? { creditsAdded: added } : {}),
      processedAt: FieldValue.serverTimestamp(),
    });
    return ours ? 'recorded' : 'not_found';
  });
}
