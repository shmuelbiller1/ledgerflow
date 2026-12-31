import { calculateAmountDue } from '../../../lib/documentMath';
import { askableCents, type HeldBackDocument } from './heldBack';

/**
 * CA-30: asking a customer for a part of an invoice now (a first half, a stage). The invoice keeps how much should be
 * settled in all by then, not the part itself: a payment in between, online or by hand, counts towards it, and once
 * that much is settled the request is over by itself. It changes only what the pay link asks for; what is owed, late
 * or in a report is the same as before.
 */
export const ASKED_UNTIL = 'askedUntilCents';

const settledCents = (invoice: HeldBackDocument): number => (invoice.amountCents || 0) - calculateAmountDue(invoice);

/** What is still asked for by an open request, in the invoice's own currency; 0 without one. */
export function askedCents(invoice: HeldBackDocument): number {
  const until = (invoice.metadata as Record<string, unknown> | null | undefined)?.[ASKED_UNTIL];
  if (typeof until !== 'number' || !Number.isSafeInteger(until)) return 0;
  return Math.min(calculateAmountDue(invoice), Math.max(0, until - settledCents(invoice)));
}

/** What to keep on the invoice to ask for this much more from today; 0 takes the request back. */
export const askedUntilFor = (invoice: HeldBackDocument, cents: number): number => (cents > 0 ? settledCents(invoice) + cents : 0);

/**
 * What the pay link asks for on this day: the part that was asked for; without a request all that is due, less what the
 * customer may still hold back. When only a held-back part is left, that part: a customer who wants to pay it may.
 */
export const payNowCents = (invoice: HeldBackDocument, today: string): number =>
  askedCents(invoice) || Math.max(0, askableCents(invoice, today)) || calculateAmountDue(invoice);
