import { calculateAmountDue } from '../../../lib/documentMath';

/**
 * BI-07: the part of an invoice the customer keeps back until the end of the work (retainage). It is settled last
 * (`openAmounts.ts`), so what is still held back is the smaller of the part kept back and what is still owed. It has its
 * own due day, set when the work is accepted; until there is one it is owed, and is not late. Every screen, report and
 * reminder that says "due" or "overdue" asks here. Bills are untouched: what is held back from a supplier is
 * `src/lib/billRetention.ts`.
 */
export const HELD_BACK_DAY = 'retainageDueDate';

export interface HeldBackDocument {
  amountCents?: number;
  amountPaidCents?: number;
  depositCents?: number;
  retainageCents?: number;
  customerId?: string;
  vendorId?: string;
  date?: string;
  dueDate?: string;
  metadata?: unknown;
}

/** The day the held-back part falls due, or '' when nobody set one yet. */
export function heldBackDay(doc: HeldBackDocument): string {
  const day = (doc.metadata as Record<string, unknown> | null | undefined)?.[HELD_BACK_DAY];
  return typeof day === 'string' && /^\d{4}-\d{2}-\d{2}/.test(day) ? day.slice(0, 10) : '';
}

/** What was kept back on this invoice at all, in its own currency. */
export const keptBackCents = (doc: HeldBackDocument): number =>
  (doc.vendorId && !doc.customerId ? 0 : Math.min(Math.max(0, Math.round(Number(doc.retainageCents) || 0)), Math.max(0, doc.amountCents || 0)));

/** What the customer still holds back, in the invoice's own currency. */
export const heldBackCents = (doc: HeldBackDocument): number => Math.min(keptBackCents(doc), calculateAmountDue(doc));

/** What may be asked for by `today`: all that is owed, less what is held back until a later day or with no day yet. */
export function askableCents(doc: HeldBackDocument, today: string): number {
  const day = heldBackDay(doc);
  return calculateAmountDue(doc) - (day && day <= today.slice(0, 10) ? 0 : heldBackCents(doc));
}

/**
 * The day the oldest open part of a document is due: its own due day, or the held-back part's once only that is left.
 * '' when only a held-back part without a day is left, or when the document has no date.
 */
export function openDueDay(doc: HeldBackDocument): string {
  const held = heldBackCents(doc);
  if (held > 0 && calculateAmountDue(doc) <= held) return heldBackDay(doc);
  return String(doc.dueDate || doc.date || '').slice(0, 10);
}

export type HeldBackState = 'late' | 'now' | 'later' | 'noDay';
export interface HeldBackRow<T extends HeldBackDocument> { invoice: T; keptCents: number; heldCents: number; restCents: number; day: string; state: HeldBackState }

/** Every invoice a customer still holds part of back: the late ones first, then by day, and those without a day last. */
export function heldBackRows<T extends HeldBackDocument & { id: string }>(invoices: readonly T[], today: string): Array<HeldBackRow<T>> {
  return invoices.flatMap(invoice => {
    const heldCents = heldBackCents(invoice);
    if (heldCents <= 0) return [];
    const day = heldBackDay(invoice);
    const dated: HeldBackState = day < today ? 'late' : day === today ? 'now' : 'later'; // NOSONAR: three plain cases
    return [{ invoice, keptCents: keptBackCents(invoice), heldCents, restCents: calculateAmountDue(invoice) - heldCents, day, state: day ? dated : 'noDay' as const }];
  }).sort((a, b) => (a.day || '9999').localeCompare(b.day || '9999') || String(a.invoice.date).localeCompare(String(b.invoice.date)) || a.invoice.id.localeCompare(b.invoice.id));
}
