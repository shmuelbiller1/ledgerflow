import express from 'express';
import { z } from '../../lib/validation';
import { getDb } from '../db/firestore';
import { getTrustedAppUrl } from '../utils/urlHelper';
import { calculateAmountDue, depositAppliedCents } from '../../lib/documentMath';
import { computePlatformFeeQuote } from '../../lib/paymentVolumeFee';
import { checkoutIdempotencyKey, checkoutParamsFingerprint, getStripe, isDefiniteStripeRefusal, isIdempotencyInFlight } from '../services/stripeService';
import { publicPortalRouter } from './customerPortalRoutes';
import { publicEstimateRouter } from './estimateSignRoutes';
import { recordInvoiceView } from '../services/invoiceViewService';
import { formatTzDate } from '../../lib/calendarDate';
import {
  paymentVolumeReservationId,
  PaymentVolumeRateError,
  PlanLimitError,
  releasePaymentVolumeReservation,
  reservePaymentVolumeCapacity,
} from '../services/paymentVolumeEnforcement';
import { recordForCode } from '../services/publicLinkCodes';

export const publicInvoiceRouter = express.Router();

/**
 * The business's own connected Stripe account, the only place an invoice payment may go. Without one the
 * checkout would run on the platform's Stripe account: the money would land with the platform while the
 * business's books marked the invoice paid. So no connected account means no online payment (fail closed).
 */
function connectedPayoutAccount(ws: Record<string, unknown> | undefined): string | null {
  const id = ws?.stripeConnectAccountId;
  return typeof id === 'string' && id.trim() ? id.trim() : null;
}
async function workspaceOf(db: ReturnType<typeof getDb>, workspaceId: unknown): Promise<Record<string, unknown> | undefined> {
  if (typeof workspaceId !== 'string' || !workspaceId) return undefined;
  try {
    const snap = await db.collection('workspaces').doc(workspaceId).get();
    return snap?.exists ? snap.data() : undefined;
  } catch {
    return undefined;
  }
}
// the customer portal (K-27) shares this public route and its rate limit: /api/v1/invoices/public/portal/<token>
publicInvoiceRouter.use('/portal', publicPortalRouter);
// signing an estimate (Y-20): /api/v1/invoices/public/estimate/<token>
publicInvoiceRouter.use('/estimate', publicEstimateRouter);

const publicInvoiceTokenParamsSchema = z.object({
  token: z.string().regex(/^pay_[a-zA-Z0-9_-]{10,128}$/, 'Invalid payment token format')
});

const publicInvoicePayBodySchema = z.object({
  paymentMethod: z.enum(['card', 'us_bank_account']).optional()
}).passthrough();

/**
 * #1228: the two pieces both public routes share, and nothing more. The token's shape is checked first (a 400 before
 * any read), then the invoice is found by its payment code (publicLinkCodes.ts).
 * What each route then allows (viewing hides drafts and voided invoices; paying needs a payable, unlocked invoice with
 * a balance, and the business's own Stripe account) stays in the route, in its own order.
 */
function paymentTokenOf(req: express.Request, res: express.Response): string | null {
  const parsedParams = publicInvoiceTokenParamsSchema.safeParse(req.params);
  if (!parsedParams.success) {
    res.status(400).json({ error: 'Invalid token format', details: parsedParams.error.issues });
    return null;
  }
  return parsedParams.data.token;
}

publicInvoiceRouter.get('/:token', async (req, res) => {
  try {
    const token = paymentTokenOf(req, res);
    if (!token) return;
    const db = getDb();
    const doc = await recordForCode(db, 'invoice', token);
    if (!doc) return res.status(404).json({ error: 'Invoice not found' });
    const invoice = doc.data()!;

    // A8-023: never expose internal draft, void, cancelled, or rejected invoices on the unauthenticated link
    if (['draft', 'void', 'voided', 'cancelled', 'rejected'].includes(String(invoice.status || '').toLowerCase())) {
      return res.status(404).json({ error: 'Invoice not found' });
    }

    interface RawInvoiceLine { description?: string; quantity?: number; unitPriceCents?: number; amountCents?: number }
    const lineTotal = Array.isArray(invoice.lines) 
      ? (invoice.lines as RawInvoiceLine[]).reduce((sum: number, l: RawInvoiceLine) => {
          const lineAmt = typeof l.amountCents === 'number' 
            ? l.amountCents 
            : Math.round((Number(l.quantity) || 1) * (Number(l.unitPriceCents) || 0));
          return sum + lineAmt;
        }, 0)
      : 0;

    const totalInvoiceAmount = typeof invoice.amountCents === 'number'
      ? invoice.amountCents
      : lineTotal;
    const amountPaid = typeof invoice.amountPaidCents === 'number' 
      ? invoice.amountPaidCents 
      : 0;
    // What is still due, by the one money rule (discounts, retainage, credits, payments)
    const remainingBalance = calculateAmountDue(invoice);
    // S-02: the customer opened it (recorded before answering: work after the answer may not run on the host)
    if (!['draft', 'void', 'voided'].includes(String(invoice.status || '').toLowerCase())) await recordInvoiceView(db, doc.ref, invoice);
    const payOnline = Boolean(connectedPayoutAccount(await workspaceOf(db, invoice.workspaceId)));

    res.json({
      invoice: {
        id: invoice.id || doc.id,
        number: invoice.number,
        date: invoice.date,
        dueDate: invoice.dueDate,
        status: invoice.status,
        amountCents: totalInvoiceAmount,
        amountPaidCents: amountPaid,
        depositCents: depositAppliedCents(invoice),
        remainingBalanceCents: remainingBalance,
        currency: invoice.currency || 'USD',
        customerName: invoice.customerName,
        paymentToken: token,
        // the business connected its own Stripe account: only then can this invoice be paid online
        payOnline,
        lines: Array.isArray(invoice.lines) ? (invoice.lines as RawInvoiceLine[]).map((l: RawInvoiceLine) => ({
          description: l.description,
          quantity: l.quantity,
          unitPriceCents: l.unitPriceCents,
          amountCents: typeof l.amountCents === 'number' ? l.amountCents : Math.round((Number(l.quantity) || 1) * (Number(l.unitPriceCents) || 0))
        })) : []
      }
    });

  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

publicInvoiceRouter.post('/:token/pay', async (req, res) => {
  try {
    const token = paymentTokenOf(req, res);
    if (!token) return;

    const parsedBody = publicInvoicePayBodySchema.safeParse(req.body || {});
    if (!parsedBody.success) {
      return res.status(400).json({ error: 'Invalid request payload', details: parsedBody.error.issues });
    }

    const db = getDb();
    const doc = await recordForCode(db, 'invoice', token);
    if (!doc) return res.status(404).json({ error: 'Invoice not found' });
    const invoice = doc.data()!;

    const payableStatuses = ['sent', 'unpaid', 'pending', 'overdue', 'approved', 'invoiced', 'partially_paid'];
    if (!payableStatuses.includes(invoice.status) || invoice.isLocked === true) {
      return res.status(400).json({ 
        error: `Invoice cannot be paid. Current status: ${invoice.status || 'unknown'}${invoice.isLocked ? ' (locked)' : ''}` 
      });
    }

    // What is still due, by the one money rule (discounts, retainage, credits, payments)
    const remainingBalance = calculateAmountDue(invoice);

    if (!Number.isInteger(remainingBalance) || remainingBalance <= 0) {
      return res.status(400).json({ error: 'Invoice has no outstanding unpaid balance or is already paid.' });
    }

    // Use configured trusted application URL to prevent host-header poisoning (#85)
    const origin = getTrustedAppUrl(req);

    const wsData = await workspaceOf(db, invoice.workspaceId);
    const connectDestination = connectedPayoutAccount(wsData);
    if (!connectDestination) {
      return res.status(409).json({
        error: 'This business has not set up online payments yet. Contact them to pay this invoice.',
        code: 'ONLINE_PAYMENTS_NOT_SET_UP',
      });
    }
    const stripe = getStripe();

    // A Checkout session must offer exactly the rail used for its application-fee quote.
    // Existing callers without a choice retain card, rather than silently offering ACH at card rates.
    const feeRail = parsedBody.data.paymentMethod ?? 'card';
    // Retain the existing legacy USD default consistently for both rail eligibility and Stripe.
    const checkoutCurrency = String(invoice.currency || 'usd').toLowerCase();
    // Stripe's US bank-account rail settles USD only; do not open an invalid non-USD session.
    if (feeRail === 'us_bank_account' && checkoutCurrency !== 'usd') {
      return res.status(400).json({ error: 'US bank transfer is only available for USD invoices.' });
    }
    const paymentMethodTypes = [feeRail];
    const feeQuote = computePlatformFeeQuote(remainingBalance, String(wsData?.plan || 'free'), feeRail);

    // INT-6: one key per invoice, amount still due and checkout parameters — a double click gets
    // the same session, not a second one. The reservation uses the same logical attempt identity
    // (the parameter fingerprint without the reservation id itself), so a renamed invoice opens a
    // separate session with its own hold instead of sharing one hold between two payable sessions.
    const checkoutParamsBase = {
      payment_method_types: paymentMethodTypes,
      line_items: [
        {
          price_data: {
            currency: checkoutCurrency,
            product_data: {
              name: `Invoice ${invoice.number || 'Payment'}`,
              description: `Payment for ${invoice.customerName || 'Services'}`
            },
            unit_amount: remainingBalance,
          },
          quantity: 1,
        },
      ],
      mode: 'payment',
      success_url: `${origin}/i/${token}?success=true`,
      cancel_url: `${origin}/i/${token}?canceled=true`,
      client_reference_id: doc.id,
      metadata: {
        invoiceId: doc.id,
        workspaceId: invoice.workspaceId,
        paymentToken: token,
        platformFeeCents: String(feeQuote.platformFeeCents),
        platformFeeBps: String(feeQuote.platformFeeBps),
        rail: feeRail,
        railSelectionVersion: '1',
      },
      // the money goes to the business's own Stripe account; the platform keeps only its fee
      payment_intent_data: {
        ...(feeQuote.platformFeeCents > 0 ? { application_fee_amount: feeQuote.platformFeeCents } : {}),
        transfer_data: { destination: connectDestination },
      },
    } satisfies Parameters<typeof stripe.checkout.sessions.create>[0];
    const attemptFingerprint = checkoutParamsFingerprint(checkoutParamsBase);

    // CR6: reserve this checkout's amount against the shared monthly payment-volume allowance
    // before opening it. The hold is keyed to the same idempotent checkout attempt, settles when
    // the webhook records the payment, and expires if the session is never paid.
    const reservationKey = `checkout:${doc.id}:${remainingBalance}:${feeRail}:${token.slice(-16)}:${attemptFingerprint}`;
    const reservationId = paymentVolumeReservationId(invoice.workspaceId, reservationKey);
    const accountingMonth = formatTzDate(new Date(), typeof wsData?.timezone === 'string' ? wsData.timezone : 'UTC').slice(0, 7);
    try {
      await reservePaymentVolumeCapacity(db, invoice.workspaceId, wsData || {}, [
        {
          key: reservationKey,
          amountCents: remainingBalance,
          currency: String(invoice.currency || wsData?.currency || ''),
          exchangeRate: typeof invoice.exchangeRate === 'number' ? invoice.exchangeRate : undefined,
        },
      ], { month: accountingMonth, kind: 'checkout' });
    } catch (err) {
      if (err instanceof PlanLimitError) {
        // An invoice token scopes access to one invoice, not to workspace financial aggregates:
        // keep usage amounts, projections and the cap on authenticated billing surfaces only.
        return res.status(402).json({
          error: 'Online payment is not available for this invoice right now.',
          code: err.code,
        });
      }
      if (err instanceof PaymentVolumeRateError) {
        // Refuse rather than guess an exchange rate or count unlike currencies together.
        return res.status(409).json({
          error: 'Online payment is not available for this invoice right now.',
          code: err.code,
        });
      }
      throw err;
    }

    const params = {
      ...checkoutParamsBase,
      metadata: { ...checkoutParamsBase.metadata, volumeReservationId: reservationId },
    };
    // the same parameters get the same key; changed ones (another amount, a renamed invoice) a new one
    const idempotencyKey = checkoutIdempotencyKey(doc.id, remainingBalance, token.slice(-16), checkoutParamsFingerprint(params));
    let session: { url?: string | null };
    try {
      session = await stripe.checkout.sessions.create(params, { idempotencyKey });
    } catch (err) {
      // Keep the hold when the outcome is unknown (network error, timeout, conflict, 5xx): the
      // session may exist and still be payable. Release only after a definite creation refusal.
      if (isDefiniteStripeRefusal(err)) await releasePaymentVolumeReservation(db, reservationId);
      throw err;
    }

    res.json({ url: session.url, feeQuote });

  } catch (err) {
    if (isIdempotencyInFlight(err)) return res.status(409).json({ error: 'This payment is already being opened. Wait a moment and try again.' });
    console.error(err);
    res.status(500).json({ error: 'Failed to create payment session' });
  }
});
