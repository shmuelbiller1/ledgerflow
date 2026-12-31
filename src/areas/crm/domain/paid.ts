/**
 * What the CRM calls "paid" for a deal (docs/design/CRM.md): payments recorded against its live
 * invoices. A voided invoice no longer counts, on the server and on the screen, through these
 * functions. They read the same open/paid helpers as the books.
 */
import { isOpenInvoice } from '../../../lib/txFilters';

export interface PaidInvoiceLike {
  id?: string;
  status?: string;
  currency?: string;
  amountCents?: number;
  amountPaidCents?: number;
  deletedAt?: unknown;
  metadata?: { convertedFromEstimateId?: unknown } & Record<string, unknown>;
}

const isGone = (row: { status?: string; deletedAt?: unknown }) => Boolean(row.deletedAt)
  || ['void', 'cancelled', 'rejected', 'declined'].includes(String(row.status || '').toLowerCase());

/** A linked invoice still counts only while it is open or paid and not deleted. */
export function isLivePaidInvoice(invoice: PaidInvoiceLike | null | undefined): boolean {
  if (!invoice || isGone(invoice)) return false;
  return isOpenInvoice(invoice) || String(invoice.status || '').toLowerCase() === 'paid';
}

/** The live linked invoices and the money paid against them (server use). */
export function paidSummary(invoices: PaidInvoiceLike[]): { invoices: PaidInvoiceLike[]; paidCents: number } {
  const live = invoices.filter(isLivePaidInvoice);
  const paidCents = live.reduce((sum, invoice) => {
    const total = Number(invoice.amountCents) || 0;
    const paid = Number(invoice.amountPaidCents) || 0;
    return sum + (String(invoice.status || '').toLowerCase() === 'paid' && !paid ? total : paid);
  }, 0);
  return { invoices: live, paidCents };
}

export interface PaidReading { paid: boolean; byCurrency: Record<string, { invoicedCents: number; paidCents: number }> }

/**
 * "Paid" is read from invoices linked to the deal or made from its estimates; nothing writes a paid flag onto a deal.
 * While an invoice is still a draft, or an order is billed only in part (its estimate is not yet "converted"), the
 * deal is not paid, however much of the rest came in.
 */
export function paidReading(
  deal: Pick<{ invoiceIds?: string[]; estimateIds?: string[] }, 'invoiceIds' | 'estimateIds'>,
  invoices: PaidInvoiceLike[],
  estimateRows: Array<{ id?: string; status?: string; deletedAt?: unknown }> = [],
): PaidReading {
  let stillToBill = false;
  const billed = new Set<string>();
  const byCurrency: Record<string, { invoicedCents: number; paidCents: number }> = {};
  const linked = new Set(deal.invoiceIds ?? []);
  const estimates = new Set((deal.estimateIds ?? []).map(String));
  for (const invoice of invoices) {
    if (isGone(invoice)) continue;
    const fromEstimate = String(invoice.metadata?.convertedFromEstimateId ?? '');
    const counts = (Boolean(invoice.id) && linked.has(String(invoice.id))) || (fromEstimate !== '' && estimates.has(fromEstimate));
    if (!counts) continue;
    if (fromEstimate) billed.add(fromEstimate);
    if (!isLivePaidInvoice(invoice)) { stillToBill = true; continue; }
    const currency = String(invoice.currency || '').toUpperCase();
    if (!currency) continue;
    const amount = Number(invoice.amountCents) || 0;
    const paid = Number(invoice.amountPaidCents) || 0;
    const paidCents = String(invoice.status || '').toLowerCase() === 'paid' && !paid ? amount : paid;
    const bucket = byCurrency[currency] ?? { invoicedCents: 0, paidCents: 0 };
    bucket.invoicedCents += amount;
    bucket.paidCents += paidCents;
    byCurrency[currency] = bucket;
  }
  if (estimateRows.some(row => billed.has(String(row.id)) && estimates.has(String(row.id)) && !isGone(row) && String(row.status || '').toLowerCase() !== 'converted')) stillToBill = true;
  const buckets = Object.values(byCurrency);
  return { paid: !stillToBill && buckets.length > 0 && buckets.every(bucket => bucket.invoicedCents > 0 && bucket.paidCents >= bucket.invoicedCents), byCurrency };
}

/**
 * The same for a row of the deal list. When the browser holds only a part of the invoices or estimates, a linked deal may
 * have an unpaid one that is not here, so it is neither called paid nor not paid; the deal page asks the server.
 */
export function paidInList(
  deal: Parameters<typeof paidReading>[0], invoices: PaidInvoiceLike[], estimateRows: Parameters<typeof paidReading>[2], cut: boolean,
): 'paid' | 'notPaid' | 'paidUnknown' {
  if (cut && ((deal.invoiceIds ?? []).length > 0 || (deal.estimateIds ?? []).length > 0)) return 'paidUnknown';
  return paidReading(deal, invoices, estimateRows).paid ? 'paid' : 'notPaid';
}
