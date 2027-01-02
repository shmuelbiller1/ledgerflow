/**
 * What is known about settlements beyond the documents themselves, for the balances of customers and suppliers: when each
 * part was settled, and for how much in the books. An invoice, a credit used on it and the money that paid it can stand at
 * different rates; the difference is an exchange gain or loss, not something still owed. The server reads it
 * (`loadPartySettlements`) and sends it with the balances, so that the screens work out the same.
 */
export interface PartySettlements {
  /** a credit used on a document: what that cleared of the document less what it took off the credit, in the books' currency */
  credits: Array<{ sourceId: string; date: string; difference: number }>;
  /** a payment on a document: the amount in the document's currency and what it cleared in the books */
  payments: Array<{ sourceId: string; date: string; cents: number; cleared: number }>;
  /** a credit paid back in cash: the amount in the credit's currency and what it took off the credit in the books */
  refunds: Array<{ sourceId: string; date: string; cents: number; taken: number }>;
}

interface SettledCredit { id: string; amountCents?: number; refundedCents?: number }
interface SettledPayment { id: string; amountCents?: number }
type InBooks<T> = (cents: number, of: T) => number;

/** Rows of these sources up to a day, by source. */
function upTo<R extends { sourceId: string; date: string }>(rows: readonly R[] | undefined, end: string): Map<string, R[]> {
  const found = new Map<string, R[]>();
  for (const row of rows || []) if (row.date <= end) found.set(row.sourceId, [...(found.get(row.sourceId) || []), row]);
  return found;
}
const total = <R>(rows: readonly R[] | undefined, of: (row: R) => number) => (rows || []).reduce((sum, row) => sum + of(row), 0);

/** What credits took off what is owed up to a day: each less what was paid back (L-160), what was used of it at what it cleared. */
export function creditsTaken<T extends SettledCredit>(credits: readonly T[], end: string, inBooks: InBooks<T>, settled?: PartySettlements): number {
  const uses = upTo(settled?.credits, end), refunds = upTo(settled?.refunds, end), everRefunded = upTo(settled?.refunds, '9999-12-31');
  return total(credits, credit => {
    // what was paid back without a record of its own counts from the first day, as it always did
    const undated = (credit.refundedCents || 0) - total(everRefunded.get(credit.id), r => r.cents);
    return inBooks((credit.amountCents || 0) - undated, credit) - total(refunds.get(credit.id), r => r.taken) + total(uses.get(credit.id), u => u.difference);
  });
}

export interface SettledPaymentRow { sourceId: string; date: string; cents: number; cleared: number }

/** What payments took off what is owed up to a day: what they cleared, and the rest of each at its own rate. */
export function paymentsTaken<T extends SettledPayment>(
  payments: readonly T[],
  end: string,
  inBooks: InBooks<T>,
  settled?: PartySettlements,
  /** a caller that knows a payment's day rate can value what remains unapplied without losing the settled parts */
  valuePayment?: (payment: T, own: readonly SettledPaymentRow[] | undefined) => number,
): number {
  const parts = upTo(settled?.payments, end);
  return total(payments, payment => {
    const own = parts.get(payment.id);
    return valuePayment
      ? valuePayment(payment, own)
      : inBooks((payment.amountCents || 0) - total(own, p => p.cents), payment) + total(own, p => p.cleared);
  });
}

/** Whether settlements can change a balance worked out from these credits or payments alone. */
export const settlementsMatter = (rows: ReadonlyArray<{ currency?: string; refundedCents?: number }>, books: string): boolean =>
  rows.some(row => Boolean(row.refundedCents) || (row.currency || books) !== books);

/** Whether a payment counted on a day: one taken back later still did. */
export function paymentCounted(payment: { status?: string; date?: string; voidDate?: string | null }, end: string): boolean {
  if (payment.status === 'draft' || (payment.date && payment.date > end)) return false;
  return payment.status !== 'void' || Boolean(payment.voidDate && payment.voidDate.slice(0, 10) > end);
}
