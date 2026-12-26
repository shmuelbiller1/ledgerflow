import { dayNumber } from '../../../lib/calendarDate';
import { calculateAmountDue } from '../../../lib/documentMath';
import { heldBackCents, heldBackDay, type HeldBackDocument } from './heldBack';

/**
 * EASE P-2: a fee for paying late. The books never decide what it is: the terms are the ones the person agreed with the
 * customer, a percent a year and/or a fixed amount. The fee is an ordinary invoice of its own that remembers which invoice
 * it is for, the terms used and the day it was counted to, so that the same days are not charged twice.
 */
export const LATE_FEE = 'lateFee';

export interface LateFeeTerms {
  /** percent a year in hundredths: 1200 is 12% */
  yearlyBps: number;
  /** a fixed amount, in the invoice's own currency */
  fixedCents: number;
}
export interface LateFeeMark extends LateFeeTerms {
  /** the invoice paid late */
  invoiceId: string;
  /** the day it was counted from: the first late day is the next one */
  from: string;
  /** the last day counted */
  through: string;
}
export type LateFeeDocument = HeldBackDocument & { id: string; status?: string; date?: string; currency?: string; number?: string };

const whole = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

export function lateFeeMark(document: { metadata?: unknown } | null | undefined): LateFeeMark | null {
  const mark = (document?.metadata as Record<string, unknown> | null | undefined)?.[LATE_FEE] as Partial<LateFeeMark> | undefined;
  if (!mark || typeof mark !== 'object') return null;
  if (typeof mark.invoiceId !== 'string' || typeof mark.from !== 'string' || typeof mark.through !== 'string' || !whole(mark.yearlyBps) || !whole(mark.fixedCents)) return null;
  return mark as LateFeeMark;
}

const standing = <T extends LateFeeDocument>(invoices: readonly T[]) => invoices
  .flatMap(invoice => { const mark = lateFeeMark(invoice); return mark && !['void', 'cancelled', 'rejected'].includes(invoice.status || '') ? [{ invoice, mark }] : []; });

/** The fees already made for this invoice, the latest first; a cancelled one no longer counts. */
export const feesFor = <T extends LateFeeDocument>(invoiceId: string, invoices: readonly T[]) =>
  standing(invoices).filter(fee => fee.mark.invoiceId === invoiceId).sort((a, b) => b.mark.through.localeCompare(a.mark.through));

/** The issued fees: a draft is no charge yet, and is compared with the others when it is issued. */
export const chargedFor = <T extends LateFeeDocument>(invoiceId: string, invoices: readonly T[]) =>
  feesFor(invoiceId, invoices).filter(fee => (fee.invoice.status || 'draft') !== 'draft');

/** Another issued fee that already charges some of this fee's days. */
export function sameDaysCharged<T extends LateFeeDocument>(fee: LateFeeDocument, invoices: readonly T[]): T | null {
  const mine = lateFeeMark(fee);
  if (!mine) return null;
  return chargedFor(mine.invoiceId, invoices).find(({ invoice, mark }) => invoice.id !== fee.id && mark.through > mine.from && mine.through > mark.from)?.invoice ?? null;
}

/** The terms last used in these books; a fixed amount only when it was in the same currency. */
export function lastTerms(invoices: readonly LateFeeDocument[], currency: string | undefined): LateFeeTerms | null {
  const last = standing(invoices).sort((a, b) => b.mark.through.localeCompare(a.mark.through))[0];
  return last ? { yearlyBps: last.mark.yearlyBps, fixedCents: last.invoice.currency === currency ? last.mark.fixedCents : 0 } : null;
}

/** What is late since one day. A part held back until later has its own day (BI-07), so an invoice can have two. */
export interface LatePart { from: string; days: number; openCents: number }
export interface LateDays { from: string; through: string; days: number; parts: LatePart[] }

/** The oldest stretch no issued fee covers: after an earlier fee is cancelled its days come first, the later ones next time. */
function firstFreeDays(due: string, marks: readonly LateFeeMark[], today: string): { from: string; through: string } {
  let from = due;
  for (const mark of [...marks].sort((a, b) => a.from.localeCompare(b.from))) {
    if (mark.from > from) return { from, through: mark.from < today ? mark.from : today };
    if (mark.through > from) from = mark.through;
  }
  return { from, through: today };
}

/** The late days not charged yet, and what is owed today; null when a fee has no place here. */
export function lateDaysToCharge(invoice: LateFeeDocument, invoices: readonly LateFeeDocument[], today: string): LateDays | null {
  // no fee on a fee, and none on what is not issued
  if (lateFeeMark(invoice) || ['draft', 'void', 'cancelled', 'rejected', 'paid', 'pending_approval'].includes(invoice.status || 'draft')) return null;
  const held = heldBackCents(invoice);
  const owed = [
    { due: String(invoice.dueDate || invoice.date || '').slice(0, 10), openCents: calculateAmountDue(invoice) - held },
    { due: heldBackDay(invoice), openCents: held },
  ].filter(part => part.openCents > 0 && part.due !== '' && part.due < today);
  if (owed.length === 0) return null;
  const firstDue = owed.map(part => part.due).sort((a, b) => a.localeCompare(b))[0];
  const free = firstFreeDays(firstDue, chargedFor(invoice.id, invoices).map(fee => fee.mark), today);
  const parts = owed.map(({ due, openCents }) => {
    const from = free.from > due ? free.from : due;
    return { from, days: Math.max(0, dayNumber(free.through) - dayNumber(from)), openCents };
  });
  const longest = parts.reduce((a, b) => (b.days > a.days ? b : a), parts[0]);
  return { from: longest.from, through: free.through, days: longest.days, parts };
}

/** Simple interest over its days on each part owed, plus the fixed amount. No interest on interest. */
export const lateFeeCents = ({ parts }: Pick<LateDays, 'parts'>, { yearlyBps, fixedCents }: LateFeeTerms): number =>
  Math.round((parts.reduce((sum, part) => sum + part.openCents * part.days, 0) * yearlyBps) / (10_000 * 365)) + fixedCents;
