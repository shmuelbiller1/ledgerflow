import { errorMessage, requestUser, type RequestUser } from '../auth/requestUser';
import { NO_EARLIER_SUBSCRIPTION } from '../services/subscriptionLifecycleService';
import { billingCycleOf, planFor, planPriceCents, seatLimitFor, type PlanPeriod } from '../../lib/plans';
import { resolveEffectiveEntitlement } from '../../lib/entitlements';
import { workspaceGrantState, workspaceOwnerUids } from '../services/platformGrantService';
import express from "express";
import { getDb, validateWorkspaceMember, FieldValue } from "../db/firestore.ts";
import { checkoutIdempotencyKey, checkoutSessionClaimId, checkoutParamsFingerprint, getStripe, isIdempotencyInFlight, paymentsReady, stripeId } from "../services/stripeService.ts";
import { refundSecondSubscription, stillCharging } from "../services/secondSubscription.ts";
import { getTrustedAppUrl } from "../utils/urlHelper.ts";
import { roleInWorkspace } from "../middleware/requireLedgerWriter.ts";
import { getShardedCounterValue } from "../services/shardedCounterService.ts";
import { writeServerAuditLog } from "../services/auditLogService.ts";

import { legacyBillingRecordComputeCommand } from '../commands/billingCompute';
import { executeCommand } from '../utils/commandExecutor';
import { BRAND_NAME } from '../../config/brand';
import { hasPlatformAdminOverride } from '../../areas/platform/server/platformAdminDirectory';
export const billingRouter = express.Router();

const errorStatus = (err: unknown) => (errorMessage(err).startsWith('FORBIDDEN') ? 403 : errorMessage(err).startsWith('NOT_FOUND') ? 404 : 500);

/** The answer of every payment route until the card-payment key is added: plain words, no setting name. */
const refusePayments = (res: express.Response) =>
  res.status(503).json({ status: "error", code: "PAYMENTS_NOT_SET_UP", message: "Paid plans are not open yet. Nothing was charged and your books keep working as they are." });

/** Member check; with `roles`, the user must also hold one of them (billing changes are owner-only). */
async function authorizeWorkspace(req: express.Request, workspaceId: string, roles?: string[]) {
  const user = requestUser(req);
  const db = getDb();
  if (!workspaceId || typeof workspaceId !== 'string') {
    throw new Error("NOT_FOUND: Invalid workspace identifier provided.");
  }
  try {
    const { data, user: currentUser } = await validateWorkspaceMember(db, workspaceId, user);
    (req as express.Request & { user: RequestUser }).user = currentUser;
    if (roles && !hasPlatformAdminOverride(currentUser) && !roles.includes(roleInWorkspace(data, currentUser.uid))) {
      throw new Error(`FORBIDDEN: requires the ${roles.join(' or ')} role.`);
    }
    return data;
  } catch (err) {
    if (errorMessage(err).includes("Forbidden") || errorMessage(err).includes("not authorized") || errorMessage(err).includes("not a member")) {
      throw new Error("FORBIDDEN: User does not belong to this workspace.", { cause: err });
    }
    throw err;
  }
}

billingRouter.post("/checkout", async (req: express.Request, res: express.Response) => {
  try {
    const workspaceId = (req.body.workspaceId as string) || requestUser(req)?.developerWorkspaceId;
    if (!workspaceId) return res.status(400).json({ status: "error", message: "Missing workspaceId" });

    const workspace = await authorizeWorkspace(req, workspaceId, ['owner']);

    if (!paymentsReady()) return refusePayments(res);
    const stripe = getStripe();
    const { plan } = req.body;
    const period: unknown = req.body.period ?? 'month';
    if (period !== 'month' && period !== 'year') return res.status(400).json({ status: "error", message: "A plan is paid by the month or by the year" });
    const interval: PlanPeriod = period;
    // the price shown on both pricing pages (src/lib/plans.ts); the free plan has nothing to buy
    const chosen = planFor(plan);
    if (chosen.monthlyUsd <= 0) return res.status(400).json({ status: "error", message: "The free plan needs no checkout" });
    // a second checkout would start a second subscription while the first keeps charging (owner, 4 Dec):
    // a workspace that already pays changes or cancels its plan in Manage subscription
    if ((workspace as { stripeSubscriptionId?: unknown } | undefined)?.stripeSubscriptionId) {
      return res.status(409).json({ status: "error", code: "SUBSCRIPTION_EXISTS", message: "This workspace already pays for a plan. Change or cancel it in Manage subscription; a second plan is not started." });
    }
    const priceInfo = {
      price_data: {
        currency: 'usd',
        product_data: { name: `${BRAND_NAME} ${chosen.name}`, description: chosen.description },
        unit_amount: planPriceCents(chosen, interval),
        recurring: { interval },
      },
      quantity: 1,
    };

    // Use trusted app URL helper to prevent Host-header poisoning (#85-R, N6)
    const baseUrl = getTrustedAppUrl(req);

    const params = {
      payment_method_types: ['card'],
      line_items: [priceInfo],
      mode: 'subscription',
      success_url: `${baseUrl}/?checkout=success&session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${baseUrl}/?checkout=canceled`,
      metadata: {
        workspaceId,
        plan: chosen.id,
        period: interval
      },
      subscription_data: {
        metadata: {
          workspaceId,
          plan: chosen.id,
          period: interval
        }
      }
    } satisfies Parameters<typeof stripe.checkout.sessions.create>[0];
    const session = await stripe.checkout.sessions.create(params, {
      // INT-6: one key per workspace, plan, price and current subscription — a double click gets the same session,
      // not two subscriptions; after a subscription ends (its id cleared by the webhook) a new checkout gets a new key
      idempotencyKey: checkoutIdempotencyKey('subscription', workspaceId, chosen.id, priceInfo.price_data.unit_amount, String(workspace?.stripeSubscriptionId || 'none'), checkoutParamsFingerprint(params)),
    });

    res.json({ url: session.url });
  } catch (err) {
    if (isIdempotencyInFlight(err)) return res.status(409).json({ status: "error", message: "This checkout is already being opened. Wait a moment and try again." });
    console.error("[Stripe] Failed:", err);
    const checkoutStatus = errorStatus(err);
    res.status(checkoutStatus).json({ status: "error", message: checkoutStatus < 500 ? errorMessage(err) : "Could not start checkout" });
  }
});

billingRouter.post("/portal", async (req: express.Request, res: express.Response) => {
  try {
    const workspaceId = (req.body.workspaceId as string) || requestUser(req)?.developerWorkspaceId;
    if (!workspaceId) return res.status(400).json({ status: "error", message: "Missing workspaceId" });

    await authorizeWorkspace(req, workspaceId, ['owner']);

    const db = getDb();
    const wsDoc = await db.collection("workspaces").doc(workspaceId).get();
    const wsData = wsDoc.exists ? wsDoc.data() || {} : {};

    if (!paymentsReady()) return refusePayments(res);
    const stripe = getStripe();
    const baseUrl = getTrustedAppUrl(req);

    if (!wsData.stripeCustomerId) {
      return res.status(400).json({ status: "error", message: "No active Stripe customer found for this workspace" });
    }

    const session = await stripe.billingPortal.sessions.create({
      customer: wsData.stripeCustomerId,
      return_url: `${baseUrl}/`,
    });

    res.json({ url: session.url });
  } catch (err) {
    console.error("[Stripe Portal] Failed:", err);
    const portalStatus = errorStatus(err);
    res.status(portalStatus).json({ status: "error", message: portalStatus < 500 ? errorMessage(err) : "Could not open the billing portal" });
  }
});

billingRouter.post("/verify-session", async (req: express.Request, res: express.Response) => {
  try {
    const { session_id, workspaceId } = req.body;
    if (!session_id || !workspaceId) {
      return res.status(400).json({ status: "error", message: "Missing required parameters" });
    }

    await authorizeWorkspace(req, workspaceId, ['owner']);

    if (!paymentsReady()) return refusePayments(res);
    const stripe = getStripe();
    const session = await stripe.checkout.sessions.retrieve(session_id);

    // PR-032: a one-off invoice payment creates a paid session with this workspace's id but no plan.
    // Refuse a payment-mode session (an invoice payment) so a self-issued invoice payment cannot be
    // posted here to grant compute credits. Subscription sessions (and sessions with no mode, the
    // legacy shape) are still accepted.
    if (session.payment_status === 'paid'
        && session.metadata?.workspaceId === workspaceId
        && session.mode !== 'payment'
        && !session.metadata?.invoiceId) {
      const db = getDb();
      // AUP-15: one claim per checkout session, shared with the webhook (stripeWebhookRoutes.ts) and written
      // in the same transaction as the grant, so whichever arrives first grants once and the other only
      // confirms, and a failure between claim and grant cannot leave a claim with nothing granted.
      const targetPlan = planFor(session.metadata?.plan).id;
      const creditsToGrant = targetPlan === 'enterprise' ? 10000000 : 1000000;
      const incoming = stripeId(session.subscription);
      const grant = (replaces?: string) => db.runTransaction(async (t): Promise<{ claimed?: boolean; held?: string; second?: boolean }> => {
        const claimRef = db.collection('stripeProcessedEvents').doc(checkoutSessionClaimId(session.id));
        const claim = await t.get(claimRef);
        if (claim.exists) return claim.data()?.second ? { second: true } : { claimed: true };
        const current = (await t.get(db.collection("workspaces").doc(workspaceId))).data()?.stripeSubscriptionId;
        if (current && incoming && current !== incoming && current !== replaces) return { held: String(current) };
        t.set(claimRef, { sessionId: session.id, workspaceId, source: 'verify-session', claimedAt: FieldValue.serverTimestamp() });
        t.set(db.collection("workspaces").doc(workspaceId), {
          plan: targetPlan,
          billingCycle: billingCycleOf(session.metadata?.period),
          computeCreditBalance: FieldValue.increment(creditsToGrant),
          computeLimit: creditsToGrant,
          stripeCustomerId: session.customer || null,
          stripeSubscriptionId: session.subscription || null,
          ...(incoming !== current ? NO_EARLIER_SUBSCRIPTION : {}),
          lastUpgradedAt: new Date().toISOString()
        }, { merge: true });
        return {};
      });

      let outcome = await grant();
      if (outcome.held) {
        outcome = (await stillCharging(stripe, outcome.held)) ? { second: true } : await grant(outcome.held);
        if (outcome.held) throw new Error('The plan changed while this checkout was processed');
      }
      // #1513 LB-05: the second of two checkouts grants nothing and is paid back
      if (outcome.second) {
        const refunded = await refundSecondSubscription(db, stripe, session, workspaceId);
        return res.status(409).json(refunded
          ? { status: "error", code: "SECOND_SUBSCRIPTION_REFUNDED", message: "This workspace already pays for a plan, so this second payment was refunded. Your plan did not change." }
          : { status: "error", code: "CHECKOUT_TOO_OLD", message: "This checkout is old and your workspace already pays for a plan. Nothing changed." });
      }

      if (outcome.claimed) {
        return res.json({ status: "success", plan: targetPlan, message: "Session already verified" });
      }

      await writeServerAuditLog({
        workspaceId,
        uid: requestUser(req).uid,
        email: requestUser(req).email,
        action: 'WORKSPACE_PLAN_UPGRADED',
        entityType: 'workspace',
        entityId: workspaceId,
        details: { description: `Upgraded workspace plan to ${targetPlan}`, plan: targetPlan, sessionId: session.id },
      }, { db });
      return res.json({ status: "success", plan: targetPlan });
    } else {
       return res.status(400).json({ status: "incomplete", message: "Session not paid or metadata mismatch" });
    }
  } catch (err) {
     console.error("[Stripe Verify] Error:", err);
     res.status(errorStatus(err)).json({ status: "error", message: errorStatus(err) === 403 ? errorMessage(err) : "Stripe verification failed" });
  }
});

billingRouter.get("/status", async (req: express.Request, res: express.Response) => {
  try {
    const workspaceId = (req.query.workspaceId as string);
    if (!workspaceId) return res.status(400).json({ status: "error", message: "Missing workspaceId" });

    const wsData: Record<string, number | string | boolean | undefined> = ((await authorizeWorkspace(req, workspaceId)) || {}) as Record<string, number | string | boolean | undefined>;

    const db = getDb();
    const baselineQueries = Number(wsData.totalQueriesThisMonth || 0);
    const baselineCredit = wsData.computeCreditBalance !== undefined ? Number(wsData.computeCreditBalance) : 100000;

    const shardedQueries = await getShardedCounterValue(db, workspaceId, 'totalQueriesThisMonth', baselineQueries);
    const shardedCredit = await getShardedCounterValue(db, workspaceId, 'computeCreditBalance', baselineCredit);

    // #1335 B7: the customer screens must report the SAME effective policy enforcement applies —
    // the effective plan (grants/bypass/plan override) and the effective seat limit, not just the
    // raw stored fields. Same resolution as planCapacity/workspaceUsage, so a grant that expired
    // before the sweep cannot keep overstating the plan or the seats on the customer screen.
    const grantState = await workspaceGrantState(db, wsData, workspaceId);
    // ownerUids: the grant state already resolved covering grants through the full owner set
    // (creator + co-owners); pass the same set so the resolver does not fall back to uid-only and
    // drop a co-owner's grant from the effective policy (review P2).
    const effective = resolveEffectiveEntitlement(
      { ...wsData, id: workspaceId, ownerUids: workspaceOwnerUids(wsData), plan: String(wsData.plan ?? 'free').toLowerCase() },
      grantState.covering,
      new Date(),
    );
    // the one seat-limit rule, shared with the invitation command, so the screen reports the
    // limit the server would actually hold an invitation to (#1335 B7, review P1)
    const effectiveSeatLimit = seatLimitFor(effective.effectivePlan, wsData.maxSeats);

    // Populate secure default development limits if missing to maintain continuous operations
    const statusData = {
      workspaceId,
      plan: String(wsData.plan || 'sandbox'),
      billingCycle: String(wsData.billingCycle || 'free'),
      concurrentUserLimit: Number(wsData.concurrentUserLimit || 50),
      activeUserCount: Number(wsData.activeUserCount || 1),
      seatCount: Number(wsData.seatCount || 1),
      maxSeats: Number(wsData.maxSeats || 3),
      totalQueriesThisMonth: shardedQueries,
      computeHardnessScore: Number(wsData.computeHardnessScore || 0),
      computeCreditBalance: Math.max(0, shardedCredit), // 100k compute units default
      apiQuotaTotalCentsUsed: Number(wsData.apiQuotaTotalCentsUsed || 0),
      apiQuotaMonthlyLimitCents: Number(wsData.apiQuotaMonthlyLimitCents || 0), // Sandbox has no real dollar limits, just credit limits
      // AUP-14: what the billing screen needs for "Manage subscription" and the past-due notice, without
      // handing every member the Stripe subscription id itself
      hasSubscription: Boolean(wsData.stripeSubscriptionId),
      // false until the card-payment key is added: the screen then says so instead of offering a checkout
      checkoutReady: paymentsReady(),
      paymentStatus: typeof wsData.paymentStatus === 'string' ? wsData.paymentStatus : null,
      // a cancel booked for the end of the paid month: the plan stays until this date
      planEndsAt: typeof wsData.planEndsAt === 'string' ? wsData.planEndsAt : null,
      // #1335 B7: the effective policy, resolved exactly as enforcement resolves it
      effectivePlan: effective.effectivePlan,
      planSource: effective.planSource,
      effectiveSeatLimit,
      // the enforcement answer (grantState.bypassed), which also covers a preserved legacy
      // bypassBilling flag the resolver's own field does not report
      effectiveBillingBypassed: grantState.bypassed,
      effectiveTester: effective.tester,
      // #1335 B7: the grant that decided the effective plan, with its expiry, so the customer
      // screens can show when that policy ends — the same detail the admin directory shows
      effectiveGrantExpiresAt: effective.grant?.expiresAt ?? null,
    };

    res.json(statusData);
  } catch (err) {
    console.error("[Billing Status Error]:", err);
    const billingStatus = errorStatus(err);
    res.status(billingStatus).json({ status: "error", message: billingStatus < 500 ? errorMessage(err) : "Could not load billing status" });
  }
});

billingRouter.post("/record-compute", async (req: express.Request, res: express.Response) => {
  const { workspaceId, algorithmName, complexityFormat, weightScore, executionTimeMs } = req.body || {};
  if (!workspaceId || !algorithmName) {
    return res.status(400).json({ status: "error", message: "Missing required query parameters: workspaceId and algorithmName" });
  }
  if (typeof workspaceId !== 'string') {
    return res.status(404).json({ status: "error", message: "NOT_FOUND: Invalid workspace identifier provided." });
  }
  return executeCommand(req, res, {
    definition: legacyBillingRecordComputeCommand, workspaceId, input: { algorithmName, complexityFormat, weightScore, executionTimeMs },
    // AUP-32: an Idempotency-Key the caller sends is honoured, so a retried call is metered once
    legacyRoute: true,
    formatResponse: outcome => {
      if (outcome.ok) return { status: 200, body: { status: "success", ...(outcome.data as Record<string, unknown>) } };
      if (outcome.code === 'NOT_A_MEMBER') return { status: 403, body: { status: "error", message: "FORBIDDEN: User does not belong to this workspace." } };
      if (outcome.code === 'WORKSPACE_NOT_FOUND') return { status: 500, body: { status: "error", message: "Workspace not found." } };
      return { status: outcome.status, body: { status: "error", message: outcome.message } };
    },
  });
});
