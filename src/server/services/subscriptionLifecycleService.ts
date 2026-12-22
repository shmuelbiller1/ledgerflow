import type { Firestore, Transaction } from '../db/firestore';
import { currencyDigits } from '../../lib/currencyMinorUnits';
import { FieldValue } from '../db/firestore';
import { PLANS, planFor } from '../../lib/plans';
import { getShardedCounterValue } from './shardedCounterService';
import { getStripe } from './stripeService';

type Result = 'recorded' | 'already_processed' | 'not_found' | 'ignored';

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

export function subscribedPlan(sub: SubscriptionLike): string | null {
  const price = sub.items?.data?.[0]?.price;
  if (price && typeof price.unit_amount === 'number') {
    if (price.recurring?.interval && price.recurring.interval !== 'month') return null;
    if (price.currency?.toLowerCase() !== 'usd') return null;
    return PLANS.find(p => p.monthlyUsd > 0 && p.monthlyUsd * 10 ** currencyDigits('USD') === price.unit_amount)?.id ?? null;
  }
  const named = sub.metadata?.plan;
  return named && PLANS.some(p => p.id === named && p.monthlyUsd > 0) ? named : null;
}

async function currentSubscription(sub: SubscriptionLike): Promise<SubscriptionLike> {
  try {
    const latest = await getStripe().subscriptions.retrieve(sub.id);
    return latest as unknown as SubscriptionLike;
  } catch {
    return sub;
  }
}

export async function recordSubscriptionUpdated(db: Firestore, eventId: string, eventType: string, delivered: SubscriptionLike): Promise<Result> {
  const eventRef = db.collection('stripeProcessedEvents').doc(eventId);
  if ((await eventRef.get()).exists) return 'already_processed';
  const sub = await currentSubscription(delivered);
  return db.runTransaction(async t => {
    if ((await t.get(eventRef)).exists) return 'already_processed';
    const ws = await findWorkspace(db, t, sub.id, idOf(sub.customer));
    const stale = Boolean(ws && ws.data()?.stripeSubscriptionId !== sub.id);
    if (ws && !stale) {
      const periodEnd = isoFromUnix(sub.current_period_end ?? sub.items?.data?.[0]?.current_period_end);
      const endsAt = sub.cancel_at_period_end ? periodEnd : isoFromUnix(sub.cancel_at);
      const known = subscribedPlan(sub);
      t.set(ws.ref, {
        subscriptionStatus: String(sub.status || 'active'),
        planEndsAt: endsAt,
        ...(periodEnd ? { currentPeriodEnd: periodEnd } : {}),
        ...(sub.status === 'active' || sub.status === 'trialing' ? { paymentStatus: 'active' } : {}),
        ...(sub.status === 'past_due' || sub.status === 'unpaid' ? { paymentStatus: 'past_due' } : {}),
        ...(known ? { plan: known, subscriptionPlan: known } : {}),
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
  id?: string;
  customer?: string | { id: string } | null;
  subscription?: string | { id: string } | null;
  parent?: { subscription_details?: { subscription?: string | { id: string } | null } | null } | null;
  billing_reason?: string | null;
}

export async function recordSubscriptionRenewed(db: Firestore, eventId: string, eventType: string, invoice: PaidInvoiceLike): Promise<Result> {
  const eventRef = db.collection('stripeProcessedEvents').doc(eventId);
  const subscriptionId = idOf(invoice.subscription ?? invoice.parent?.subscription_details?.subscription);
  const renewing = invoice.billing_reason === 'subscription_cycle' && subscriptionId;
  const paidPlan = renewing && !(await eventRef.get()).exists ? subscribedPlan(await currentSubscription({ id: subscriptionId })) : null;
  return db.runTransaction(async t => {
    if ((await t.get(eventRef)).exists) return 'already_processed';
    if (invoice.billing_reason !== 'subscription_cycle' || !subscriptionId) {
      t.set(eventRef, { id: eventId, type: eventType, outcome: 'ignored', processedAt: FieldValue.serverTimestamp() });
      return 'ignored';
    }
    const claimRef = invoice.id ? db.collection('stripeProcessedEvents').doc(`renewal_${invoice.id}`) : null;
    const claimed = claimRef ? (await t.get(claimRef)).exists : false;
    const ws = await findWorkspace(db, t, subscriptionId, idOf(invoice.customer));
    const data = ws?.data() || {};
    const ours = ws && data.stripeSubscriptionId === subscriptionId;
    let added = 0;
    if (ws && ours && !claimed) {
      const plan = paidPlan ?? String(data.plan || '');
      const grant = planCredits(plan);
      const baseline = data.computeCreditBalance !== undefined ? Number(data.computeCreditBalance) : 0;
      const now = await getShardedCounterValue(db, ws.id, 'computeCreditBalance', baseline, t);
      if (claimRef) t.set(claimRef, { id: `renewal_${invoice.id}`, type: 'renewal_claim', workspaceId: ws.id, eventId, processedAt: FieldValue.serverTimestamp() });
      added = Math.max(0, grant - now);
      t.set(ws.ref, {
        ...(added > 0 ? { computeCreditBalance: FieldValue.increment(added) } : {}),
        paymentStatus: 'active',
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
