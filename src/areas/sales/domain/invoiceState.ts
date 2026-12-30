/**
 * F-12: the one place that says how much of an invoice is paid, how much is written off, and which
 * state it shows. New write-offs keep the paid part in amountPaidCents and the written-off part in
 * writtenOffCents (status `written_off`). Rows written off before F-12 kept status `paid` and added
 * the written-off part into amountPaidCents; those still read as written off and never as paid.
 */
export interface InvoiceStateLike {
  status?: string;
  amountCents?: number;
  amountPaidCents?: number;
  depositCents?: number;
  writtenOffCents?: number;
  writtenOffAt?: string;
  writeOffReason?: string | null;
}

const whole = (value: unknown) => (Number.isFinite(Number(value)) ? Math.max(0, Math.round(Number(value))) : 0);

/** The amount written off on an invoice, in the invoice's own currency. */
export function invoiceWrittenOffCents(invoice: InvoiceStateLike): number {
  return whole(invoice.writtenOffCents);
}

/** True when the invoice was written off, including rows saved before F-12 with status `paid`. */
export function isInvoiceWrittenOff(invoice: InvoiceStateLike): boolean {
  return invoice.status === 'written_off' || invoiceWrittenOffCents(invoice) > 0;
}

/** The part paid by the customer (payments and credits), never counting the written-off part. */
export function invoicePaidCents(invoice: InvoiceStateLike): number {
  const stored = whole(invoice.amountPaidCents);
  const writtenOff = invoiceWrittenOffCents(invoice);
  // A row saved before F-12 with status `paid` holds both parts in amountPaidCents.
  if (writtenOff > 0 && invoice.status !== 'written_off') return Math.max(0, stored - writtenOff);
  return stored;
}

/** The state a person reads: a written-off invoice is always written off, never paid. */
export function effectiveInvoiceStatus(invoice: InvoiceStateLike): string {
  return isInvoiceWrittenOff(invoice) ? 'written_off' : String(invoice.status || '');
}
