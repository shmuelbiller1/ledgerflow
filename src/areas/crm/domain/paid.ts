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
}

/** A linked invoice still counts only while it is open or paid and not deleted. */
export function isLivePaidInvoice(invoice: PaidInvoiceLike | null | undefined): boolean {
  if (!invoice || invoice.deletedAt) return false;
  const status = String(invoice.status || '').toLowerCase();
  if (status === 'void' || status === 'cancelled' || status === 'rejected') return false;
  return isOpenInvoice(invoice) || status === 'paid';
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

/** "Paid" is read from the linked invoices only; nothing writes a paid flag onto a deal. */
export function paidReading(deal: Pick<{ invoiceIds?: string[] }, 'invoiceIds'>, invoices: PaidInvoiceLike[]): PaidReading {
  const byCurrency: Record<string, { invoicedCents: number; paidCents: number }> = {};
  const linked = new Set(deal.invoiceIds ?? []);
  for (const invoice of invoices) {
    if (!invoice.id || !linked.has(String(invoice.id)) || !isLivePaidInvoice(invoice)) continue;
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
  const buckets = Object.values(byCurrency);
  return { paid: buckets.length > 0 && buckets.every(bucket => bucket.invoicedCents > 0 && bucket.paidCents >= bucket.invoicedCents), byCurrency };
}
