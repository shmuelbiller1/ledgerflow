/**
 * F-4: a customer's credit balance — money the customer has with the business that is not
 * applied to an invoice yet. It is only:
 *   - posted payments received from the customer whose `unappliedCents` is above zero (an
 *     overpayment or a deposit), and
 *   - credit notes issued to the customer that are not draft or void and still have a remaining
 *     balance after applications and refunds.
 * Unpaid invoices are not part of it. The total is in the books' currency, each item converted at
 * its own stored rate, so it agrees with the receivables / customer-deposits accounts.
 */
import type { CreditNote, Payment } from '../../../types';
import { convertMinorUnits } from '../../../lib/currencyMinorUnits';
import { currencyCode } from '../../../lib/currencyDefaults';

export interface CustomerCreditItem {
  kind: 'payment' | 'credit-note';
  id: string;
  date: string;
  reference: string;
  /** the part that is still a credit, in the books' currency */
  amountCents: number;
  /** the currency the payment or credit note itself was in */
  sourceCurrency?: string;
}

export interface CustomerCreditBalance {
  customerId: string;
  /** the books' currency */
  currency: string;
  creditCents: number;
  fromPaymentsCents: number;
  fromCreditNotesCents: number;
  items: CustomerCreditItem[];
}

type PaymentLike = Pick<Payment, 'id' | 'contactId' | 'direction' | 'status' | 'date' | 'unappliedCents' | 'currency' | 'exchangeRate'>
  & { reference?: string; number?: string };
type CreditNoteLike = Pick<CreditNote, 'id' | 'customerId' | 'status' | 'date' | 'amountCents' | 'remainingCents' | 'currency' | 'exchangeRate'>
  & { refundedCents?: number; number?: string };

function inBooks(cents: number, doc: { currency?: string; exchangeRate?: number }, baseCurrency: string): number {
  const base = baseCurrency.trim().toUpperCase();
  const from = currencyCode(doc.currency) || base;
  if (from === base) return cents;
  const rate = typeof doc.exchangeRate === 'number' && doc.exchangeRate > 0 ? doc.exchangeRate : 1;
  return convertMinorUnits(cents, rate, from, base);
}

/** The remaining credit on one credit note: `remainingCents` when stored, else amount less refunds. */
export function creditNoteRemainingCents(note: { amountCents?: number; remainingCents?: number; refundedCents?: number }): number {
  const amount = Math.max(0, Math.round(Number(note.amountCents) || 0));
  if (typeof note.remainingCents === 'number' && Number.isFinite(note.remainingCents)) {
    return Math.max(0, Math.round(note.remainingCents));
  }
  return Math.max(0, amount - Math.max(0, Math.round(Number(note.refundedCents) || 0)));
}

export function customerCreditBalance(input: {
  customerId: string;
  payments: PaymentLike[];
  creditNotes: CreditNoteLike[];
  baseCurrency: string;
}): CustomerCreditBalance {
  const base = input.baseCurrency.trim().toUpperCase();
  const items: CustomerCreditItem[] = [];

  for (const payment of input.payments) {
    if (payment.contactId !== input.customerId || payment.direction !== 'received' || payment.status !== 'posted') continue;
    const unapplied = Math.max(0, Math.round(Number(payment.unappliedCents) || 0));
    if (unapplied === 0) continue;
    items.push({
      kind: 'payment',
      id: payment.id,
      date: String(payment.date || '').slice(0, 10),
      reference: String(payment.reference || payment.number || payment.id),
      amountCents: inBooks(unapplied, payment, base),
      ...(currencyCode(payment.currency) ? { sourceCurrency: currencyCode(payment.currency) } : {}),
    });
  }

  for (const note of input.creditNotes) {
    if (note.customerId !== input.customerId || note.status === 'draft' || note.status === 'void') continue;
    const remaining = creditNoteRemainingCents(note);
    if (remaining === 0) continue;
    items.push({
      kind: 'credit-note',
      id: note.id,
      date: String(note.date || '').slice(0, 10),
      reference: String(note.number || note.id),
      amountCents: inBooks(remaining, note, base),
      ...(currencyCode(note.currency) ? { sourceCurrency: currencyCode(note.currency) } : {}),
    });
  }

  items.sort((a, b) => a.date.localeCompare(b.date) || a.kind.localeCompare(b.kind) || a.id.localeCompare(b.id));
  const fromPaymentsCents = items.filter(item => item.kind === 'payment').reduce((sum, item) => sum + item.amountCents, 0);
  const fromCreditNotesCents = items.filter(item => item.kind === 'credit-note').reduce((sum, item) => sum + item.amountCents, 0);
  return {
    customerId: input.customerId,
    currency: base,
    creditCents: fromPaymentsCents + fromCreditNotesCents,
    fromPaymentsCents,
    fromCreditNotesCents,
    items,
  };
}
