import { FieldValue, type Firestore } from '../db/firestore';
import { writeServerAuditLog } from './auditLogService';
import { notify } from './notificationService';
import { checkoutSessionClaimId, stripeId, type Stripe } from './stripeService';
import { BRAND_NAME } from '../../config/brand';

/** The statuses in which Stripe is still charging a subscription. */
const CHARGING = new Set(['active', 'trialing', 'past_due']);
const isGone = (err: unknown) => (err as { code?: string } | null)?.code === 'resource_missing';

/** Whether the subscription the workspace holds is still charging. Stripe being unreachable throws. */
export async function stillCharging(stripe: Stripe, subscriptionId: string): Promise<boolean> {
  try {
    return CHARGING.has(String((await stripe.subscriptions.retrieve(subscriptionId)).status));
  } catch (err) {
    if (isGone(err)) return false;
    throw err;
  }
}

/** A checkout stays open a day and Stripe retries its notice for three: an older one is not a second tab. */
const REFUNDABLE_SECONDS = 7 * 86_400;

/**
 * Owner, 22 Dec (#1513 LB-05): two open checkout tabs can both be paid. The workspace keeps the plan it
 * already pays for; the second subscription is cancelled and what it took is refunded.
 *
 * The checkout's claim is marked `second` before Stripe is touched, so whatever happens next (a refund that
 * fails, a notice days late, the first plan ending meanwhile) this checkout is finished as a refund and is
 * never granted. A checkout whose claim has no mark was granted: it is never refunded here.
 */
export async function refundSecondSubscription(db: Firestore, stripe: Stripe, session: Stripe.Checkout.Session, workspaceId: string): Promise<boolean> {
  const subscriptionId = stripeId(session.subscription);
  if (!subscriptionId) return false;
  const claim = db.collection('stripeProcessedEvents').doc(checkoutSessionClaimId(session.id));
  // an old checkout named again (its record gone, or typed into verify-session) was paid for and used
  const old = typeof session.created === 'number' && Date.now() / 1000 - session.created > REFUNDABLE_SECONDS;
  const state = await db.runTransaction(async (t): Promise<'granted' | 'refunding' | 'refunded'> => {
    const data = (await t.get(claim)).data();
    if (data) return data.second === 'refunding' || data.second === 'refunded' ? data.second : 'granted';
    if (old) return 'granted';
    t.set(claim, { sessionId: session.id, workspaceId, source: 'second-subscription', second: 'refunding', claimedAt: FieldValue.serverTimestamp() });
    return 'refunding';
  });
  if (state === 'granted') return false;
  if (state === 'refunding') {
    let refundId: string | undefined;
    const second = await stripe.subscriptions.retrieve(subscriptionId);
    if (second.status !== 'canceled') {
      // the webhook and verify-session can both be here: losing that race is not a failure
      try { await stripe.subscriptions.cancel(subscriptionId); }
      catch (err) { if ((await stripe.subscriptions.retrieve(subscriptionId)).status !== 'canceled') throw err; }
    }

    const invoiceId = stripeId((session as { invoice?: string | { id: string } | null }).invoice) ?? stripeId(second.latest_invoice);
    if (invoiceId) {
      const invoice = await stripe.invoices.retrieve(invoiceId) as unknown as { amount_paid?: number; payment_intent?: string | { id: string } | null; charge?: string | { id: string } | null };
      const paymentIntent = stripeId(invoice.payment_intent);
      const charge = stripeId(invoice.charge);
      if ((invoice.amount_paid ?? 0) > 0) {
        // money was taken and there is nothing to refund it by: fail, so it is not reported as refunded
        if (!paymentIntent && !charge) throw new Error(`Invoice ${invoiceId} was paid but names no payment to refund`);
        try {
          const refund = await stripe.refunds.create(
            // the refund names its workspace itself: a later failure can arrive before anything is saved here
            { ...(paymentIntent ? { payment_intent: paymentIntent } : { charge: charge! }), metadata: { secondSubscriptionWorkspaceId: workspaceId } },
            { idempotencyKey: `second_subscription_${session.id}` });
          if (refund.status === 'failed') throw new Error(`Refund ${refund.id} of invoice ${invoiceId} failed`);
          refundId = refund.id;
        } catch (err) {
          if ((err as { code?: string } | null)?.code !== 'charge_already_refunded') throw err;
        }
      }
    }

    // recorded and audited together, once
    await db.runTransaction(async t => {
      if ((await t.get(claim)).data()?.second === 'refunded') return;
      t.set(claim, { second: 'refunded', ...(refundId ? { refundId } : {}) }, { merge: true });
      await writeServerAuditLog({
        workspaceId, uid: 'system', action: 'SECOND_SUBSCRIPTION_REFUNDED', entityType: 'workspace', entityId: workspaceId,
        details: { description: 'A second checkout was paid while a plan was already active: the second subscription was cancelled and refunded', sessionId: session.id, subscriptionId },
      }, { db, tx: t });
    });
  }
  // on every pass, so a retry finishes a notice that failed; the key keeps it to one
  await notify(db, {
    workspaceId, kind: 'subscription.second_refunded', title: `A second ${BRAND_NAME} payment was refunded`,
    message: 'This workspace already pays for a plan, so the second subscription was cancelled and its payment sent back. It can take a few days to show on the card. Your plan did not change.',
    eventKey: `second-subscription:${session.id}`,
  });
  return true;
}

/** Stripe accepted a refund and later could not make it: the owner is told, since the money is still ours to return. */
export async function reportFailedRefund(db: Firestore, refund: { id: string; metadata?: Record<string, string> | null }): Promise<boolean> {
  const workspaceId = refund.metadata?.secondSubscriptionWorkspaceId;
  if (!workspaceId) return false;
  await writeServerAuditLog({
    workspaceId, uid: 'system', action: 'SECOND_SUBSCRIPTION_REFUND_FAILED', entityType: 'workspace', entityId: workspaceId,
    details: { description: 'Stripe could not complete the refund of a second subscription payment', refundId: refund.id },
  }, { db });
  await notify(db, {
    workspaceId, kind: 'subscription.second_refunded', title: `A ${BRAND_NAME} refund did not go through`,
    message: 'The refund of your second plan payment could not be completed by the card company. Contact support so it can be returned another way.',
    eventKey: `second-subscription-failed:${refund.id}`,
  });
  return true;
}
