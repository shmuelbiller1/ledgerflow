import { dayNumber } from '../../../lib/calendarDate';
import { askableCents, openDueDay, type HeldBackDocument } from './heldBack';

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
  /** the last day counted */
  through: string;
}
export type LateFeeDocument = HeldBackDocument & { id: string; status?: string; date?: string; currency?: string; number?: string };

const whole = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

export function lateFeeMark(document: { metadata?: unknown } | null | undefined): LateFeeMark | null {
  const mark = (document?.metadata as Record<string, unknown> | null | undefined)?.[LATE_FEE] as Partial<LateFeeMark> | undefined;
  if (!mark || typeof mark !== 'object') return null;
  if (typeof mark.invoiceId !== 'string' || typeof mark.through !== 'string' || !whole(mark.yearlyBps) || !whole(mark.fixedCents)) return null;
  return mark as LateFeeMark;
}

const standing = <T extends LateFeeDocument>(invoices: readonly T[]) => invoices
  .flatMap(invoice => { const mark = lateFeeMark(invoice); return mark && invoice.status !== 'void' ? [{ invoice, mark }] : []; });

/** The fees already made for this invoice, the latest first; a cancelled one no longer counts. */
export const feesFor = <T extends LateFeeDocument>(invoiceId: string, invoices: readonly T[]) =>
  standing(invoices).filter(fee => fee.mark.invoiceId === invoiceId).sort((a, b) => b.mark.through.localeCompare(a.mark.through));

/** The terms last used in these books; a fixed amount only when it was in the same currency. */
export function lastTerms(invoices: readonly LateFeeDocument[], currency: string | undefined): LateFeeTerms | null {
  const last = standing(invoices).sort((a, b) => b.mark.through.localeCompare(a.mark.through))[0];
  return last ? { yearlyBps: last.mark.yearlyBps, fixedCents: last.invoice.currency === currency ? last.mark.fixedCents : 0 } : null;
}

export interface LateDays { from: string; days: number; openCents: number }

/** The late days not charged yet, and what is owed today; null when a fee has no place here. */
export function lateDaysToCharge(invoice: LateFeeDocument, invoices: readonly LateFeeDocument[], today: string): LateDays | null {
  // no fee on a fee, and none on what is not issued
  if (lateFeeMark(invoice) || ['draft', 'void', 'paid', 'pending_approval'].includes(invoice.status || 'draft')) return null;
  const due = openDueDay(invoice);
  const openCents = due ? askableCents(invoice, today) : 0;
  if (openCents <= 0 || due >= today) return null;
  const charged = feesFor(invoice.id, invoices)[0]?.mark.through;
  const from = charged && charged > due ? charged : due;
  return { from, days: Math.max(0, dayNumber(today) - dayNumber(from)), openCents };
}

/** Simple interest over the days on what is owed, plus the fixed amount. No interest on interest. */
export const lateFeeCents = ({ days, openCents }: Pick<LateDays, 'days' | 'openCents'>, { yearlyBps, fixedCents }: LateFeeTerms): number =>
  Math.round((openCents * yearlyBps * days) / (10_000 * 365)) + fixedCents;
