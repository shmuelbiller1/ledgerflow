/**
 * LB-04 / CR-D1: a customer who pays an invoice online pays into the business's own connected Stripe account
 * (an old payment arrived through a platform transfer, a direct charge is paid on that account). The invoice payment
 * itself is booked when the customer pays (onlinePaymentService.ts: the clearing account against the invoice). The same
 * money is then listed again in the business's Stripe account. Booking that row as a sale would count the money twice,
 * so only the fee Stripe took out of it is booked here.
 */
import type { Firestore } from '../db/firestore';
import { bookCurrencyFrom } from '../../lib/bookCurrency';
import { formatMoney } from '../../lib/moneyFormat';
import { isPostable, lineAmount } from '../../lib/txFilters';
import type { Transaction } from '../../types';
import type { ExternalSyncItem } from './syncEngine';

/** The part of a Stripe charge that says where its money came from. */
export interface StripeChargeLike {
  id?: string;
  source_transfer?: string | { id?: string } | null;
  payment_intent?: string | { id?: string } | null;
  metadata?: Record<string, string> | null;
}

export interface StripeInvoicePaymentClient {
  charges?: { retrieve(id: string, params?: undefined, options?: { stripeAccount?: string }): Promise<StripeChargeLike> };
  transfers?: { retrieve(id: string, params?: { expand?: string[] }): Promise<{ source_transaction?: string | { payment_intent?: string | { id?: string } | null } | null }> };
}

/** Money the platform passed on (or took back). `transferId` is empty when Stripe did not say where it came from. */
export interface PlatformTransfer {
  transferId: string;
  paymentIntentId: string | null;
  refund: boolean;
  /** CR-D1: a direct charge on the connected account; `transferId` is the charge id. */
  directCharge?: boolean;
  /** The direct charge carries the invoice metadata written by our checkout. */
  invoiceCharge?: boolean;
}

const idOf = (value: unknown): string => (typeof value === 'string' ? value : typeof (value as { id?: unknown } | null)?.id === 'string' ? (value as { id: string }).id : '');

/** Balance-row types this module can classify: card charges, bank payments, and their refunds. */
const BALANCE_ROW_TYPES = new Set(['charge', 'payment', 'payment_refund', 'refund']);
const REFUND_TYPES = new Set(['payment_refund', 'refund']);
const hasDirectIdentity = (charge: StripeChargeLike): boolean => Boolean(idOf(charge.payment_intent) || (typeof charge.metadata?.invoiceId === 'string' && charge.metadata.invoiceId.trim()));

/** Stripe answered that there is no such record, or none we may read. Asking again gives the same answer. */
const refusedByStripe = (err: unknown): boolean => [400, 403, 404].includes(Number((err as { statusCode?: unknown } | null)?.statusCode));

/**
 * Asks Stripe where a `charge`, `payment`, `payment_refund` or `refund` row came from: null for the business's own sale.
 * A record Stripe does not have or show makes the row one for a person, so it does not hold up the rest and is never
 * booked as an ordinary sale. Any other failed question stops the sync, which asks again next time: a guess would
 * either count an invoice twice or lose a sale.
 */
export async function platformTransferOf(stripe: StripeInvoicePaymentClient, row: { type: string; source?: unknown }, connectedAccountId: string): Promise<PlatformTransfer | null> {
  try {
    return await askStripe(stripe, row, connectedAccountId);
  } catch (err) {
    if (refusedByStripe(err)) return { transferId: '', paymentIntentId: null, refund: REFUND_TYPES.has(row.type) };
    throw err;
  }
}

async function askStripe(stripe: StripeInvoicePaymentClient, row: { type: string; source?: unknown }, connectedAccountId: string): Promise<PlatformTransfer | null> {
  if (!BALANCE_ROW_TYPES.has(row.type)) return null;
  const directRow = row.type === 'charge';
  const refund = REFUND_TYPES.has(row.type);
  const source = row.source as (StripeChargeLike & { charge?: unknown; source_transfer?: unknown }) | string | null | undefined;
  const sourceObj = source && typeof source === 'object' ? source : null;
  let charge: StripeChargeLike | null;
  let chargeId: string;
  if (directRow) {
    charge = sourceObj;
    if (charge && !hasDirectIdentity(charge)) charge = null;
    chargeId = idOf(sourceObj) || idOf(source);
  } else if (refund) {
    const original = sourceObj?.charge;
    charge = original && typeof original === 'object' ? original as StripeChargeLike : null;
    chargeId = idOf(original);
  } else {
    // A legacy platform transfer names a source_transfer; a direct bank payment has none and carries its own payment identity.
    charge = sourceObj && ('source_transfer' in sourceObj || hasDirectIdentity(sourceObj)) ? sourceObj : null;
    chargeId = idOf(sourceObj) || idOf(source);
  }
  if (!charge) {
    // Without a charge ID to ask about, a charge or refund row is the business's own; legacy payment rows stay unresolved.
    if (!chargeId || !stripe.charges) return directRow || refund ? null : { transferId: '', paymentIntentId: null, refund };
    charge = await stripe.charges.retrieve(chargeId, undefined, { stripeAccount: connectedAccountId });
  }
  const transferId = idOf(charge.source_transfer);
  const direct = directRow || (row.type === 'payment' && !transferId) || (row.type === 'refund' && !transferId);
  if (direct) {
    const paymentIntentId = idOf(charge.payment_intent) || null;
    const invoiceCharge = typeof charge.metadata?.invoiceId === 'string' && Boolean(charge.metadata.invoiceId.trim());
    if (!paymentIntentId && !invoiceCharge) return null;
    const id = idOf(charge) || chargeId || idOf(sourceObj?.charge);
    return id ? { transferId: id, paymentIntentId, refund, directCharge: true, invoiceCharge } : null;
  }
  if (!transferId) return null;
  if (!stripe.transfers) return { transferId, paymentIntentId: null, refund };
  const transfer = await stripe.transfers.retrieve(transferId, { expand: ['source_transaction'] });
  const paid = transfer.source_transaction;
  return { transferId, paymentIntentId: paid && typeof paid === 'object' ? idOf(paid.payment_intent) || null : null, refund };
}

/** An invoice payment the checkout booked, and what it put into the clearing account, in the books' currency. */
export interface BookedPayment { id: string; clearingCents: number | null; cashAccountId: string }

/** The payment already booked for this Stripe payment, in this workspace. */
export async function bookedInvoicePayment(db: Firestore, workspaceId: string, paymentIntentId: string | null): Promise<BookedPayment | null> {
  if (!paymentIntentId) return null;
  const found = await db.collection('payments').where('workspaceId', '==', workspaceId).where('referenceNumber', '==', paymentIntentId).get();
  // a number typed by hand proves nothing: only a payment the checkout recorded
  const payment = found.docs.find(doc => Boolean((doc.data().metadata as { stripeSessionId?: unknown } | undefined)?.stripeSessionId) && doc.data().status !== 'void');
  if (!payment) return null;
  const { cashAccountId } = payment.data() as { cashAccountId?: string };
  const entries = await db.collection('transactions').where('workspaceId', '==', workspaceId).where('metadata.paymentId', '==', payment.id).get();
  const entry = entries.docs.map(doc => doc.data() as Transaction).find(tx => tx.metadata?.type === 'payment-posting' && isPostable(tx));
  const bookCurrency = bookCurrencyFrom((await db.collection('workspaces').doc(workspaceId).get()).data());
  const lines = (entry?.lines || []).filter(line => line.accountId === cashAccountId);
  return { id: payment.id, cashAccountId: cashAccountId || '', clearingCents: lines.length ? lines.reduce((sum, line) => sum + lineAmount(line, entry, bookCurrency), 0) : null };
}

/**
 * The row of an invoice payment, from the item a sale would have made. Booked already: only the fee is left to book
 * (nothing when there is none). Otherwise a person is asked, and a retry looks for the payment again.
 */
export function invoicePaymentItem(item: ExternalSyncItem, row: { id: string; type: string; amount: number; fee: number; currency: string }, transfer: PlatformTransfer, payment: BookedPayment | null, accounts: { cashAccountId: string; feeAccountId: string }): ExternalSyncItem | null {
  const saved: ExternalSyncItem = { ...item, refusal: undefined, diagnosticPayload: { ...item.diagnosticPayload, invoicePayment: true, transferId: transfer.transferId, paymentIntentId: transfer.paymentIntentId, transferRefund: transfer.refund, ...(transfer.directCharge ? { directCharge: true } : {}) } };
  const ask = (message: string, reasonCode: NonNullable<ExternalSyncItem['refusal']>['reasonCode'] = 'VALIDATION_REFUSED'): ExternalSyncItem => ({ ...saved, refusal: { reasonCode, message } });
  const what = `Stripe ${row.type} ${row.id}`;
  const money = (amount: number) => formatMoney(amount, row.currency.toUpperCase());
  const fee = row.fee === 0 ? '' : ` Stripe took a fee of ${money(row.fee)}.`;
  if (!transfer.transferId) return ask(`${what}: Stripe did not say where this money came from, so it is not booked as a sale. Check it in Stripe, record it by hand if it is missing from the books, then dismiss this item.`);
  if (transfer.refund) return ask(`${what} gives back money from an invoice that was paid online. Record the refund on the customer's invoice against the Stripe clearing account, then dismiss this item.`);
  if (!transfer.paymentIntentId) return ask(`${what} is money sent to this Stripe account that is not a customer paying an invoice. Record it by hand against the Stripe clearing account, then dismiss this item.`);
  if (!payment) return ask(`${what} is money from an invoice paid online, and that payment is not in the books yet.${fee} Retry this item later: Stripe sends its notice for up to three days, and the retry then books the fee. Only if it never comes, record the payment and its fee by hand, then dismiss this item.`);
  // the payment is in the books: whatever is said from here on, nobody may be told to record the sale again
  const booked = `${what}: the customer's payment is already on the invoice. Do not record it again.`;
  if (item.refusal?.reasonCode === 'CURRENCY_MISMATCH') return ask(`${booked} Stripe received ${money(row.amount)}, which is another currency than the books.${fee} Record only the fee and the exchange difference against the Stripe clearing account, then dismiss this item.`, 'CURRENCY_MISMATCH');
  if (payment.clearingCents !== row.amount) {
    return ask(`${booked} Stripe received ${money(row.amount)}${payment.clearingCents === null ? '' : `, and the books have ${money(payment.clearingCents)}`}.${fee} Record the difference and the fee against the Stripe clearing account, then dismiss this item.`);
  }
  if (row.fee === 0) return null;
  if (!accounts.feeAccountId) return ask(`${what} has a fee, and the connection has no fee account: choose one in Settings, then retry this item.`, 'UNMAPPED_ACCOUNT');
  const transaction = item.input.transaction as Record<string, unknown>;
  const description = `Fee on an invoice paid online (${row.id})`;
  return {
    ...saved,
    input: { ...item.input, transaction: { ...transaction, description, totalAmountCents: Math.abs(row.fee), lines: [
      { accountId: accounts.feeAccountId, amountCents: row.fee, description },
      // out of the account the payment itself went into, also when another one was chosen since
      { accountId: payment.cashAccountId || accounts.cashAccountId, amountCents: -row.fee, description },
    ] } },
  };
}
