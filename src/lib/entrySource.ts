import type { RecordRef } from './recordLinks';

type SourceIds = { invoiceId?: unknown; billId?: unknown; paymentId?: unknown };
export type EntrySource = RecordRef & { type: 'invoice' | 'bill' | 'payment' };

/** The invoice, bill or payment an entry was posted for, so a person can go there to correct it. */
export function entrySource(entry: unknown): EntrySource | undefined {
  const record = (entry || {}) as SourceIds & { metadata?: SourceIds | null };
  const idOf = (key: keyof SourceIds) => [record[key], record.metadata?.[key]].find((id): id is string => typeof id === 'string' && id !== '');
  // a payment first: its entry may also name the invoice or bill it pays, and only voiding the payment undoes it
  const paymentId = idOf('paymentId');
  if (paymentId) return { type: 'payment', id: paymentId };
  const invoiceId = idOf('invoiceId');
  if (invoiceId) return { type: 'invoice', id: invoiceId };
  const billId = idOf('billId');
  return billId ? { type: 'bill', id: billId } : undefined;
}
