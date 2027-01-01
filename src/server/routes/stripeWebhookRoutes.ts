import express from "express";
import type { ServerContext } from "../http/serverKit";
import { errorMessage } from "../auth/requestUser";
import { getDb, FieldValue } from "../db/firestore";
import { checkoutSessionClaimId, getStripe, stripeId, type Stripe } from "../services/stripeService";
import { recordStripeInvoicePayment } from "../services/onlinePaymentService";
import { recordInvoicePaymentFailed, recordSubscriptionPaymentFailed } from "../services/paymentFailureService";
import { NO_EARLIER_SUBSCRIPTION, planCredits, recordSubscriptionRenewed, recordSubscriptionUpdated } from "../services/subscriptionLifecycleService";
import { refundSecondSubscription, reportFailedRefund, stillCharging } from "../services/secondSubscription";
import { logger } from "../utils/logger";
import { billingCycleOf } from "../../lib/plans";

/** Routes moved out of server.ts (F-01). Registered before the JSON body parser: Stripe signs the raw body. */
export function registerStripeWebhookRoutes(app: express.Express, _ctx: ServerContext): void {
  // Stripe Webhook needs raw body
  app.post('/api/webhook/stripe', express.raw({ type: 'application/json' }), async (req, res) => {
    try {
      const stripe = getStripe();
      const sig = req.headers['stripe-signature'];
      let event;

      const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET;
      if (!webhookSecret || !sig) {
        console.error('Missing Stripe webhook signature or STRIPE_WEBHOOK_SECRET configuration.');
        return res.status(400).send('Webhook Error: Missing signature or STRIPE_WEBHOOK_SECRET');
      }

      try {
        event = stripe.webhooks.constructEvent(req.body, sig, webhookSecret);
      } catch (err) {
        console.error('Webhook signature verification failed.', errorMessage(err));
        return res.status(400).send('Webhook Error: Invalid signature');
      }

      // Connected-account events belong to the signed-account webhook gateway (/api/webhooks/stripe).
      // The platform endpoint must not accept them under the platform account's authority.
      if (typeof event.account === 'string' && event.account.trim()) {
        return res.status(400).send('Webhook Error: Connected-account events use the workspace webhook endpoint');
      }

      const eventId = event.id;
      const db = getDb();
      const eventRef = db.collection('stripeProcessedEvents').doc(eventId);

      if (event.type === 'checkout.session.completed' || event.type === 'checkout.session.async_payment_succeeded') {
        const session = event.data.object as Stripe.Checkout.Session;
        const isPaid = session.payment_status === 'paid';
        
        // --- 1. A customer paid an invoice through its payment link (K-11) ---
        if (session.metadata?.invoiceId) {
          // The signature proves the platform sent this event; the stored invoice proves which
          // workspace the signed metadata belongs to. A mismatch books nothing.
          const invoiceId = String(session.metadata.invoiceId);
          const invoice = (await db.collection('invoices').doc(invoiceId).get()).data();
          const signedWorkspaceId = typeof session.metadata?.workspaceId === 'string' ? session.metadata.workspaceId : undefined;
          if (invoice && signedWorkspaceId && invoice.workspaceId !== signedWorkspaceId) {
            await eventRef.set({ id: eventId, type: event.type, outcome: 'invoice_workspace_mismatch', processedAt: FieldValue.serverTimestamp() });
            return res.status(400).send('Webhook Error: The paid invoice does not belong to the signed workspace');
          }
          const outcome = await recordStripeInvoicePayment(db, eventId, event.type, session);
          if (outcome.status === 'already_processed') {
            logger.info('Stripe webhook event already processed, skipping replay', { eventId });
            return res.json({ received: true, skipped: true });
          }
          logger.info('Stripe invoice payment', { eventId, outcome: outcome.status });
        }
        
        // --- 2. Subscription Upgrade & Credit Provisioning ---
        // A one-off payment (including an invoice or future AI pack) is never a subscription,
        // even if it carries plan metadata. Retain mode-less legacy subscription events.
        if (isPaid && session.mode !== 'payment' && !session.metadata?.invoiceId
            && (session.mode === 'subscription' || (!session.mode && session.metadata?.plan))) {
          const workspaceId = session.metadata?.workspaceId;
          const plan = session.metadata?.plan || 'pro';
          
          if (workspaceId) {
            const creditsToGrant = planCredits(plan);
            const wsRef = db.collection("workspaces").doc(workspaceId);
            
            const grant = (replaces?: string) => db.runTransaction(async (t) => {
              const eventSnap = await t.get(eventRef);
              if (eventSnap.exists) {
                return { alreadyProcessed: true };
              }

              // AUP-15: the same per-session claim the verify-session route takes; only the first grants
              const claimRef = db.collection('stripeProcessedEvents').doc(checkoutSessionClaimId(session.id));
              const claim = await t.get(claimRef);
              const sessionClaimed = claim.exists;
              if (claim.data()?.second) return { second: true };
              const wsSnap = await t.get(wsRef);
              if (!wsSnap.exists) {
                t.set(eventRef, { id: eventId, type: event.type, outcome: 'workspace_not_found', workspaceId, processedAt: FieldValue.serverTimestamp() });
                return { notFound: true };
              }
              const wsData = wsSnap.data() || {};
              const currentSubId = wsData.stripeSubscriptionId;
              const incomingSubId = stripeId(session.subscription);
              // granted earlier (by verify-session) and since ended or replaced: a late notice changes nothing
              if (sessionClaimed && incomingSubId && currentSubId !== incomingSubId) {
                t.set(eventRef, { id: eventId, type: event.type, outcome: 'already_granted', workspaceId, processedAt: FieldValue.serverTimestamp() });
                return { alreadyProcessed: true };
              }
              // another subscription is held: whether it still charges is asked outside the transaction
              if (currentSubId && incomingSubId && currentSubId !== incomingSubId && currentSubId !== replaces) return { held: String(currentSubId) };

              // Only increment compute credits if this is a fresh upgrade or distinct subscription
              const isNewSubscription = incomingSubId && incomingSubId !== currentSubId;
              const updatePayload: Record<string, unknown> = {
                plan: plan,
                // The Stripe-side fact is written with the meter (review P2): every other paid
                // writer stores both, so a checkout-initialized workspace can tell an active
                // subscription from a stored override.
                subscriptionPlan: plan,
                billingCycle: billingCycleOf(session.metadata?.period),
                computeLimit: creditsToGrant,
                stripeCustomerId: stripeId(session.customer),
                stripeSubscriptionId: incomingSubId,
                subscriptionStatus: 'active',
                planEndsAt: null,
                ...(isNewSubscription ? NO_EARLIER_SUBSCRIPTION : {}),
                lastUpgradedAt: new Date().toISOString()
              };

              if (!sessionClaimed && (isNewSubscription || wsData.computeCreditBalance === undefined)) {
                updatePayload.computeCreditBalance = FieldValue.increment(creditsToGrant);
              }
              if (!sessionClaimed) t.set(claimRef, { sessionId: session.id, workspaceId, source: 'webhook', eventId, claimedAt: FieldValue.serverTimestamp() });

              t.set(wsRef, updatePayload, { merge: true });

              t.set(eventRef, {
                id: eventId,
                type: event.type,
                outcome: 'plan_updated',
                workspaceId,
                processedAt: FieldValue.serverTimestamp()
              });

              return { success: true };
            });

            let subResult: { alreadyProcessed?: boolean; success?: boolean; held?: string; second?: boolean; notFound?: boolean } = await grant();
            if (subResult.notFound) {
              return res.status(400).send('Webhook Error: The signed workspace was not found');
            }
            if (subResult.held) {
              // two checkout tabs were both paid (#1513 LB-05): the plan already charging stays, the second is refunded.
              // If the one held has ended without its notice arriving, the new one takes its place.
              subResult = (await stillCharging(stripe, subResult.held)) ? { second: true } : await grant(subResult.held);
              if (subResult.held) throw new Error('The plan changed while this checkout was processed; Stripe will send it again');
            }
            if (subResult.second) {
              const refunded = await refundSecondSubscription(db, stripe, session, workspaceId);
              await eventRef.set({ id: eventId, type: event.type, outcome: refunded ? 'second_subscription_refunded' : 'old_checkout_ignored', workspaceId, processedAt: FieldValue.serverTimestamp() });
              return res.json({ received: true, refunded });
            }

            if (subResult.alreadyProcessed) {
              logger.info('Stripe webhook event already processed, skipping replay', { eventId });
              return res.json({ received: true, skipped: true });
            }
            
            logger.info('Workspace upgraded with compute credits', { workspaceId, plan, creditsGranted: creditsToGrant });
          }
        }
      } else if (event.type === 'customer.subscription.deleted') {
        const subscription = event.data.object as Stripe.Subscription;
        const customerId = stripeId(subscription.customer);
        const subscriptionId = subscription.id;
        
        await db.runTransaction(async (t) => {
          const eventSnap = await t.get(eventRef);
          if (eventSnap.exists) {
            return;
          }

          let wsSnap = await t.get(db.collection("workspaces").where("stripeSubscriptionId", "==", subscriptionId).limit(1));
          if (wsSnap.empty && customerId) {
            wsSnap = await t.get(db.collection("workspaces").where("stripeCustomerId", "==", customerId).limit(1));
          }
          // found by the customer while holding another subscription: the one that ended (a refunded second
          // one, or one replaced) is not the workspace's plan and takes nothing from it
          const held = wsSnap.empty ? null : wsSnap.docs[0].data()?.stripeSubscriptionId;
          const other = Boolean(held && held !== subscriptionId);

          if (!wsSnap.empty && !other) {
            const wsDoc = wsSnap.docs[0];
            const wsData = wsDoc.data() || {};
            t.set(wsDoc.ref, {
              plan: 'starter',
              billingCycle: 'free',
              stripeSubscriptionId: null,
              subscriptionStatus: 'canceled',
              // The Stripe-side plan fact goes with the subscription (review P2): leaving it
              // behind would let the grant resolver and the plan restore treat a canceled paid
              // plan as a current entitlement.
              subscriptionPlan: null,
              planEndsAt: null,
              ...NO_EARLIER_SUBSCRIPTION,
              // The grant baseline captured the entitlement this cancellation just removed (review
              // P1): leaving planBeforeGrant at 'pro' would restore Pro allowances once the grant
              // ends, though Stripe no longer bills for it. Downgrade it to the plan they now have,
              // which also lets the mirror's plan===planBeforeGrant rule clear it on the next run.
              ...(typeof wsData.planBeforeGrant === 'string' ? { planBeforeGrant: 'starter' } : {}),
              lastDowngradedAt: new Date().toISOString()
            }, { merge: true });
          }

          t.set(eventRef, {
            id: eventId,
            type: event.type,
            outcome: wsSnap.empty ? 'no_workspace' : other ? 'old_subscription' : 'plan_cancelled',
            ...(wsSnap.empty ? {} : { workspaceId: wsSnap.docs[0].id }),
            processedAt: FieldValue.serverTimestamp()
          });
        });
      } else if (event.type === 'refund.failed') {
        const found = await reportFailedRefund(db, event.data.object as Stripe.Refund);
        await eventRef.set({ id: eventId, type: event.type, outcome: found ? 'refund_failed' : 'ignored', processedAt: FieldValue.serverTimestamp() });
      } else if (event.type === 'customer.subscription.updated') {
        // cancel at the end of the paid month, resume, status, a plan changed in Stripe
        const outcome = await recordSubscriptionUpdated(db, eventId, event.type, event.data.object as unknown as Parameters<typeof recordSubscriptionUpdated>[3]);
        if (outcome === 'already_processed') return res.json({ received: true, skipped: true });
      } else if (event.type === 'invoice.paid') {
        // a monthly renewal tops the plan's credits up again
        const outcome = await recordSubscriptionRenewed(db, eventId, event.type, event.data.object as unknown as Parameters<typeof recordSubscriptionRenewed>[3]);
        if (outcome === 'already_processed') return res.json({ received: true, skipped: true });
      } else if (event.type === 'checkout.session.async_payment_failed' && (event.data.object as Stripe.Checkout.Session).metadata?.invoiceId) {
        // S-05: a customer's bank payment for an invoice did not go through
        const outcome = await recordInvoicePaymentFailed(db, eventId, event.type, event.data.object as Stripe.Checkout.Session);
        if (outcome === 'already_processed') return res.json({ received: true, skipped: true });
      } else if (event.type === 'invoice.payment_failed') {
        // S-16: the workspace's own plan could not be charged
        const outcome = await recordSubscriptionPaymentFailed(db, eventId, event.type, event.data.object as unknown as Parameters<typeof recordSubscriptionPaymentFailed>[3]);
        if (outcome === 'already_processed') return res.json({ received: true, skipped: true });
      } else {
        // Record event idempotency for other unhandled types
        await eventRef.set({
          id: eventId,
          type: event.type,
          outcome: 'ignored',
          processedAt: FieldValue.serverTimestamp()
        }, { merge: true });
      }

      res.json({received: true});
    } catch (err) {
      console.error(err);
      res.status(500).send('Internal Server Error');
    }
  });
}
