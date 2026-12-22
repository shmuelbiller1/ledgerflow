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
 * already pays for; the second subscription is cancelled and what it took is refunded. Safe to run twice:
 * the webhook and verify-session can both get here, and Stripe retries a webhook that failed half way.
 */
export async function refundSecondSubscription(db: Firestore, stripe: Stripe, session: Stripe.Checkout.Session, workspaceId: string): Promise<boolean> {
  const subscriptionId = stripeId(session.subscription);
  if (!subscriptionId) return false;
  // an old checkout named again (its record gone, or typed into verify-session) was paid for and used: not refunded
  if (typeof session.created === 'number' && Date.now() / 1000 - session.created > REFUNDABLE_SECONDS) return false;
  const second = await stripe.subscriptions.retrieve(subscriptionId);
  if (second.status !== 'canceled') await stripe.subscriptions.cancel(subscriptionId);

  const invoiceId = stripeId((session as { invoice?: string | { id: string } | null }).invoice) ?? stripeId(second.latest_invoice);
  if (invoiceId) {
    const invoice = await stripe.invoices.retrieve(invoiceId) as unknown as { amount_paid?: number; payment_intent?: string | { id: string } | null; charge?: string | { id: string } | null };
    const paymentIntent = stripeId(invoice.payment_intent);
    const charge = stripeId(invoice.charge);
    if ((invoice.amount_paid ?? 0) > 0 && (paymentIntent || charge)) {
      try {
        await stripe.refunds.create(paymentIntent ? { payment_intent: paymentIntent } : { charge: charge! }, { idempotencyKey: `second_subscription_${session.id}` });
      } catch (err) {
        if ((err as { code?: string } | null)?.code !== 'charge_already_refunded') throw err;
      }
    }
  }

  // told once, however many times this runs
  const claim = db.collection('stripeProcessedEvents').doc(checkoutSessionClaimId(session.id));
  const first = await db.runTransaction(async t => {
    if ((await t.get(claim)).data()?.refunded) return false;
    t.set(claim, { sessionId: session.id, workspaceId, source: 'second-subscription', refunded: true, claimedAt: FieldValue.serverTimestamp() }, { merge: true });
    return true;
  });
  if (!first) return true;
  await writeServerAuditLog({
    workspaceId, uid: 'system', action: 'SECOND_SUBSCRIPTION_REFUNDED', entityType: 'workspace', entityId: workspaceId,
    details: { description: 'A second checkout was paid while a plan was already active: the second subscription was cancelled and refunded', sessionId: session.id, subscriptionId },
  }, { db });
  await notify(db, {
    workspaceId, kind: 'subscription.second_refunded', title: `A second ${BRAND_NAME} payment was refunded`,
    message: 'This workspace already pays for a plan, so the second subscription was cancelled and its payment refunded. Your plan did not change.',
    eventKey: `second-subscription:${session.id}`,
  });
  return true;
}
