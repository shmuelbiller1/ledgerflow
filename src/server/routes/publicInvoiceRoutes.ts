import { chargeableFee, toStripeAmount } from '../../lib/stripeAmount';
import { documentCurrency, bookCurrencyFrom } from '../../lib/bookCurrency';
import express from 'express';
import { z } from '../../lib/validation';
import { getDb } from '../db/firestore';
import { getTrustedAppUrl } from '../utils/urlHelper';
import { calculateAmountDue, depositAppliedCents } from '../../lib/documentMath';
import { heldBackCents, heldBackDay } from '../../areas/sales/domain/heldBack';
import { payNowCents } from '../../areas/sales/domain/paymentRequest';
import { formatTzDate } from '../../lib/calendarDate';
import { computePlatformFeeQuote } from '../../lib/paymentVolumeFee';
import { checkoutIdempotencyKey, checkoutParamsFingerprint, getStripe, isIdempotencyInFlight } from '../services/stripeService';
import { publicPortalRouter } from './customerPortalRoutes';
import { publicEstimateRouter } from './estimateSignRoutes';
import { recordInvoiceView, recordOpenedBy } from '../services/invoiceViewService';
import { connectedPaymentRails } from '../services/onlinePaymentAccount';
import { recordForCode } from '../services/publicLinkCodes';
import { documentCompany, labelBranding, type PdfWorkspace } from '../services/pdfService';
import { howToPayFor } from '../../lib/brandingConstants';

export const publicInvoiceRouter = express.Router();

async function workspaceOf(db: ReturnType<typeof getDb>, workspaceId: unknown): Promise<Record<string, unknown> | undefined> {
  if (typeof workspaceId !== 'string' || !workspaceId) return undefined;
  // a failed read is an error, not "no workspace": the currency and the fee plan come from it, and neither is guessed
  const snap = await db.collection('workspaces').doc(workspaceId).get();
  return snap?.exists ? snap.data() : undefined;
}
// the customer portal (K-27) shares this public route and its rate limit: /api/v1/invoices/public/portal/<token>
publicInvoiceRouter.use('/portal', publicPortalRouter);
// signing an estimate (Y-20): /api/v1/invoices/public/estimate/<token>
publicInvoiceRouter.use('/estimate', publicEstimateRouter);

const publicInvoiceTokenParamsSchema = z.object({
  token: z.string().regex(/^pay_[a-zA-Z0-9_-]{10,128}$/, 'Invalid payment token format')
});

const publicInvoicePayBodySchema = z.object({
  paymentMethod: z.enum(['card', 'us_bank_account']).optional(),
  // the customer pays all that is due, also what was not asked for yet
  whole: z.boolean().optional()
}).passthrough();

/** Today where the books are kept: the day a held-back part falls due. */
const todayOf = (books: { timezone?: unknown } | null | undefined): string => formatTzDate(new Date(), typeof books?.timezone === 'string' ? books.timezone : 'UTC');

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
    const writtenOffCents = Math.max(0, Number(invoice.writtenOffCents) || 0);
    const storedPaid = typeof invoice.amountPaidCents === 'number' ? invoice.amountPaidCents : 0;
    // F-12: the paid part is the customer's money only; a written-off part is shown apart
    const amountPaid = String(invoice.status || '') === 'written_off' ? storedPaid : Math.max(0, storedPaid - writtenOffCents);
    // an old invoice that names no currency is in its books'
    const books = await workspaceOf(db, invoice.workspaceId);
    const currency = documentCurrency(invoice, books);
    // What is still due, by the one money rule (discounts, retainage, credits, payments)
    const remainingBalance = calculateAmountDue(invoice);
    // S-02: the customer opened it (recorded before answering: work after the answer may not run on the host)
    if (!['draft', 'void', 'voided'].includes(String(invoice.status || '').toLowerCase())) {
      await recordInvoiceView(db, doc.ref, { ...invoice, currency });
      await recordOpenedBy(db, doc.id, invoice, req.query.e);
    }
    // the button is shown only when pressing it can work: the same checks as POST /pay
    const payNow = payNowCents(invoice, todayOf(books));
    const payments = await connectedPaymentRails(db, invoice.workspaceId);
    const payOnline = Boolean(bookCurrencyFrom(books)) && (toStripeAmount(payNow, currency) ?? toStripeAmount(remainingBalance, currency)) !== null && Boolean(payments?.accountId);

    // EASE P-16: the business's own words on paying, while something is owed
    const howToPay = remainingBalance > 0 ? howToPayFor(labelBranding(invoice, books as PdfWorkspace | undefined), currency) : null;

    res.json({
      invoice: {
        id: invoice.id || doc.id,
        number: invoice.number,
        date: invoice.date,
        dueDate: invoice.dueDate,
        status: invoice.status,
        amountCents: totalInvoiceAmount,
        amountPaidCents: amountPaid,
        ...(writtenOffCents > 0 ? { writtenOffCents, writtenOffAt: invoice.writtenOffAt, writeOffReason: invoice.writeOffReason } : {}),
        depositCents: depositAppliedCents(invoice),
        remainingBalanceCents: remainingBalance,
        // CA-30: what the Pay button asks for: a part that was asked for, or what is due without a held-back part
        payNowCents: payNow,
        // a part the card company cannot take exactly (5.001 dinar): the whole invoice can still be paid online
        ...(toStripeAmount(payNow, currency) === null ? { payPartOnline: false } : {}),
        // BI-07: the part the customer keeps back until the work is done, and its own day
        ...(heldBackCents(invoice) > 0 ? { heldBackCents: heldBackCents(invoice), heldBackDay: heldBackDay(invoice) } : {}),
        currency,
        business: documentCompany(invoice, books),
        ...(typeof (invoice.metadata as { memo?: unknown } | undefined)?.memo === 'string'
          ? { metadata: { memo: (invoice.metadata as { memo: string }).memo } }
          : {}),
        customerName: invoice.customerName,
        paymentToken: token,
        // the business connected its own Stripe account: only then can this invoice be paid online
        payOnline,
        // the business's Stripe account can take US bank transfers only when Stripe says the ACH capability is active
        bankPayOnline: payOnline && payments?.bankTransfer === true,
        ...(howToPay ? { howToPay } : {}),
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
    const payments = await connectedPaymentRails(db, invoice.workspaceId);
    const connectedAccountId = payments?.accountId;
    if (!connectedAccountId) {
      return res.status(409).json({
        error: 'This business has not set up online payments yet. Contact them to pay this invoice.',
        code: 'ONLINE_PAYMENTS_NOT_SET_UP',
      });
    }
    const stripe = getStripe();

    // A Checkout session must offer exactly the rail used for its application-fee quote.
    // Existing callers without a choice retain card, rather than silently offering ACH at card rates.
    const feeRail = parsedBody.data.paymentMethod ?? 'card';
    if (feeRail === 'us_bank_account' && payments?.bankTransfer !== true) {
      return res.status(409).json({
        error: 'This business cannot take US bank transfer payments yet. Pay by card or contact the business.',
        code: 'US_BANK_PAYMENTS_NOT_AVAILABLE',
      });
    }
    // An invoice that names no currency is charged in its books'. Books that name none cannot take a payment: booking it
    // is refused (paymentService), and by then the customer would have paid.
    if (!bookCurrencyFrom(wsData)) {
      return res.status(409).json({ error: 'This business has not finished setting up its books, so it cannot be paid online yet. Contact them to pay this invoice.', code: 'BOOKS_CURRENCY_MISSING' });
    }
    const invoiceCurrency = documentCurrency(invoice, wsData);
    const checkoutCurrency = invoiceCurrency.toLowerCase();
    const askedNow = parsedBody.data.whole ? remainingBalance : payNowCents(invoice, todayOf(wsData));
    const stripeAmount = toStripeAmount(askedNow, invoiceCurrency);
    if (stripeAmount === null) {
      return res.status(409).json({ error: `This amount cannot be paid online in ${invoiceCurrency}. Contact the business to pay this invoice.`, code: 'AMOUNT_NOT_PAYABLE_ONLINE' });
    }
    // Stripe's US bank-account rail settles USD only; do not open an invalid non-USD session.
    if (feeRail === 'us_bank_account' && checkoutCurrency !== 'usd') {
      return res.status(400).json({ error: 'US bank transfer is only available for USD invoices.' });
    }
    const paymentMethodTypes = [feeRail];
    const quoted = computePlatformFeeQuote(askedNow, String(wsData?.plan || 'free'), feeRail);
    const feeQuote = { ...quoted, platformFeeCents: chargeableFee(quoted.platformFeeCents, invoiceCurrency) };

    // INT-6: one key per invoice and amount still due — a double click gets the same session, not a second one (two equal
    // parts asked one after the other are two sessions: less is due the second time)
    const params = {
      payment_method_types: paymentMethodTypes,
      line_items: [
        {
          price_data: {
            currency: checkoutCurrency,
            product_data: {
              name: `Invoice ${invoice.number || 'Payment'}`,
              description: `Payment for ${invoice.customerName || 'Services'}`
            },
            unit_amount: stripeAmount,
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
      // CR-D1: a direct charge on the business's own Stripe account. Stripe takes its processing fee from that
      // account, not from LedgerFlow; LedgerFlow keeps only its quoted application fee. The account must be one
      // whose Stripe fees it pays itself (connectedPaymentAccount checks that), so no card fee is guessed here.
      payment_intent_data: {
        ...(feeQuote.platformFeeCents > 0 ? { application_fee_amount: toStripeAmount(feeQuote.platformFeeCents, invoiceCurrency) ?? 0 } : {}),
        metadata: {
          invoiceId: doc.id,
          workspaceId: invoice.workspaceId,
          rail: feeRail,
        },
      },
    } satisfies Parameters<typeof stripe.checkout.sessions.create>[0];
    // the same parameters get the same key; changed ones (another amount, a renamed invoice) a new one
    const idempotencyKey = checkoutIdempotencyKey(doc.id, remainingBalance, token.slice(-16), checkoutParamsFingerprint({ ...params, stripeAccount: connectedAccountId }));
    const session = await stripe.checkout.sessions.create(params, { idempotencyKey, stripeAccount: connectedAccountId });

    res.json({ url: session.url, feeQuote });

  } catch (err) {
    if (isIdempotencyInFlight(err)) return res.status(409).json({ error: 'This payment is already being opened. Wait a moment and try again.' });
    console.error(err);
    res.status(500).json({ error: 'Failed to create payment session' });
  }
});
