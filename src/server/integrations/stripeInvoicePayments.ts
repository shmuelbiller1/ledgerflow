/**
 * LB-04: a customer who pays an invoice online pays through the platform, and Stripe passes the money on to the
 * business's own account as a transfer. The invoice payment itself is booked when the customer pays
 * (onlinePaymentService.ts: the clearing account against the invoice). The same money is then listed again as a
 * `payment` in the business's Stripe account. Booking that row as a sale would count the money twice, so only the fee
 * taken out of it is booked here.
 */
import type { Firestore } from '../db/firestore';
import type { ExternalSyncItem } from './syncEngine';

/** The part of a Stripe charge that says where its money came from. */
export interface StripeChargeLike { id?: string; source_transfer?: string | { id?: string } | null }

export interface StripeInvoicePaymentClient {
  charges?: { retrieve(id: string, params?: undefined, options?: { stripeAccount?: string }): Promise<StripeChargeLike> };
  transfers?: { retrieve(id: string, params?: { expand?: string[] }): Promise<{ source_transaction?: string | { payment_intent?: string | { id?: string } | null } | null }> };
}

/** Money the platform passed on (or took back). `transferId` is empty when Stripe did not say where it came from. */
export interface PlatformTransfer { transferId: string; paymentIntentId: string | null; refund: boolean }

const idOf = (value: unknown): string => (typeof value === 'string' ? value : typeof (value as { id?: unknown } | null)?.id === 'string' ? (value as { id: string }).id : '');

/** Types whose rows can stand for money the platform passed on. A plain `charge` is always the business's own. */
const TRANSFERRED = new Set(['payment', 'payment_refund']);

/**
 * Asks Stripe where a `payment` or `payment_refund` row came from: null for the business's own sale. A failed question
 * stops the sync, which asks again next time: a guess would either count an invoice twice or lose a sale.
 */
export async function platformTransferOf(stripe: StripeInvoicePaymentClient, row: { type: string; source?: unknown }, connectedAccountId: string): Promise<PlatformTransfer | null> {
  if (!TRANSFERRED.has(row.type)) return null;
  const refund = row.type === 'payment_refund';
  const source = row.source as { charge?: unknown; source_transfer?: unknown } | string | null | undefined;
  let charge = !refund && source && typeof source === 'object' && 'source_transfer' in source ? (source as StripeChargeLike) : null;
  if (!charge) {
    const chargeId = refund ? idOf(typeof source === 'object' && source ? source.charge : '') : idOf(source);
    if (!chargeId || !stripe.charges) return { transferId: '', paymentIntentId: null, refund };
    charge = await stripe.charges.retrieve(chargeId, undefined, { stripeAccount: connectedAccountId });
  }
  const transferId = idOf(charge.source_transfer);
  if (!transferId) return null;
  if (!stripe.transfers) return { transferId, paymentIntentId: null, refund };
  const transfer = await stripe.transfers.retrieve(transferId, { expand: ['source_transaction'] });
  const paid = transfer.source_transaction;
  return { transferId, paymentIntentId: paid && typeof paid === 'object' ? idOf(paid.payment_intent) || null : null, refund };
}

/** The payment already booked for this Stripe payment, in this workspace. */
export async function bookedInvoicePayment(db: Firestore, workspaceId: string, paymentIntentId: string | null): Promise<string | null> {
  if (!paymentIntentId) return null;
  const found = await db.collection('payments').where('workspaceId', '==', workspaceId).where('referenceNumber', '==', paymentIntentId).get();
  // a number typed by hand proves nothing: only a payment the checkout recorded
  const booked = found.docs.find(doc => Boolean((doc.data().metadata as { stripeSessionId?: unknown } | undefined)?.stripeSessionId) && doc.data().status !== 'void');
  return booked?.id ?? null;
}

/**
 * The row of an invoice payment, from the item a sale would have made. Booked already: only the fee is left to book
 * (nothing when there is none). Otherwise a person is asked, and a retry looks for the payment again.
 */
export function invoicePaymentItem(item: ExternalSyncItem, row: { id: string; type: string; fee: number }, transfer: PlatformTransfer, paymentId: string | null, accounts: { cashAccountId: string; feeAccountId: string }): ExternalSyncItem | null {
  const saved: ExternalSyncItem = { ...item, diagnosticPayload: { ...item.diagnosticPayload, invoicePayment: true, transferId: transfer.transferId, paymentIntentId: transfer.paymentIntentId, transferRefund: transfer.refund } };
  const ask = (message: string): ExternalSyncItem => ({ ...saved, refusal: { reasonCode: 'VALIDATION_REFUSED', message } });
  const what = `Stripe ${row.type} ${row.id}`;
  if (!transfer.transferId) return ask(`${what}: Stripe did not say where this money came from, so it is not booked as a sale. Check it in Stripe, record it by hand if it is missing from the books, then mark this item resolved.`);
  if (transfer.refund) return ask(`${what} gives back money from an invoice that was paid online. Record the refund on the customer's invoice against the Stripe clearing account, then mark this item resolved.`);
  if (!paymentId) return ask(`${what} is money from an invoice paid online, and that payment is not in the books yet. Retry this item in a few minutes; if it stays, record the payment on the invoice and mark this item resolved.`);
  if (row.fee === 0) return null;
  if (item.refusal) return saved;
  if (!accounts.feeAccountId) return { ...saved, refusal: { reasonCode: 'UNMAPPED_ACCOUNT', message: `${what} has a fee, and the connection has no fee account: choose one in Settings, then retry this item.` } };
  const transaction = item.input.transaction as Record<string, unknown>;
  const description = `Fee on an invoice paid online (${row.id})`;
  return {
    ...saved,
    input: { ...item.input, transaction: { ...transaction, description, totalAmountCents: Math.abs(row.fee), lines: [
      { accountId: accounts.feeAccountId, amountCents: row.fee, description },
      { accountId: accounts.cashAccountId, amountCents: -row.fee, description },
    ] } },
  };
}
