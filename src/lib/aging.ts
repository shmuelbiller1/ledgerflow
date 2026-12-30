import type { Bill, Invoice } from '../types';
import { cashPostedWithDocumentCents, depositAppliedCents } from './documentMath';
import { isOpenBill, isOpenInvoice } from './txFilters';
import { openBaseCents, toBaseCents } from '../server/reports/partyReports';
import { tradeShared } from '../locales/areas/trade-shared';
import { heldBackDay, keptBackCents, openDueDay, type HeldBackDocument } from '../areas/sales/domain/heldBack';

/**
 * Receivables / payables aging, one rule for the A/R and A/P aging screens and the /aging API
 * (L-159): open documents only, what is still owed (after deposits, payments and credits) in the
 * base currency, by days past the due date (the document date when there is none).
 */
export const AGING_BUCKETS = [
  { key: 'current', get label() { return tradeShared.t('aging.current'); } },
  { key: 'd1_30', get label() { return tradeShared.t('aging.130Days'); } },
  { key: 'd31_60', get label() { return tradeShared.t('aging.3160Days'); } },
  { key: 'd61_90', get label() { return tradeShared.t('aging.6190Days'); } },
  { key: 'd90plus', get label() { return tradeShared.t('aging.over90Days'); } },
] as const;
export type AgingBucketKey = (typeof AGING_BUCKETS)[number]['key'];
export type AgingTotals = Record<AgingBucketKey, number>;

/** Day count of a YYYY-MM-DD date (days from civil date, integer only: no time zone involved). */
function dayNumber(iso: string): number {
  const m = Number(iso.slice(5, 7));
  const d = Number(iso.slice(8, 10));
  const y = Number(iso.slice(0, 4)) - (m <= 2 ? 1 : 0);
  const era = Math.floor(y / 400);
  const yoe = y - era * 400;
  const doy = Math.floor((153 * (m + (m > 2 ? -3 : 9)) + 2) / 5) + d - 1;
  return era * 146097 + yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
}

/** Days past due on `today` (YYYY-MM-DD) of the oldest part still open; 0 or less means not due yet. */
export function daysOverdue(doc: HeldBackDocument, today: string): number {
  const due = openDueDay(doc);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(due)) return 0;
  return dayNumber(today) - dayNumber(due);
}

/** Held back by the customer with no day to pay it yet: owed, and never late. */
const NO_DAY_YET = Number.NEGATIVE_INFINITY;

/**
 * What is owed on a document by when each part of it fell due, in the base currency: the document's own due day, and the
 * day of what the customer holds back, which is settled last. What was paid too much is not overdue.
 */
export function agingParts(doc: Invoice | Bill, openBase: number, today: string, baseCurrency: string): Array<{ cents: number; days: number }> {
  if (openBase < 0) return [{ cents: openBase, days: 0 }];
  const held = Math.min(openBase, toBaseCents(keptBackCents(doc), doc.exchangeRate, doc.currency, baseCurrency));
  const day = heldBackDay(doc);
  const own = { cents: openBase - held, days: daysOverdue({ dueDate: doc.dueDate, date: doc.date }, today) };
  return [own, { cents: held, days: day ? daysOverdue({ dueDate: day }, today) : NO_DAY_YET }].filter(part => part.cents !== 0);
}

/** The longest any open part of a document has been overdue; 0 when none is. */
export const longestOverdue = (parts: Array<{ days: number }>): number => Math.max(0, ...parts.map(part => part.days));

export function agingBucket(days: number): AgingBucketKey {
  if (days <= 0) return 'current';
  if (days <= 30) return 'd1_30';
  if (days <= 60) return 'd31_60';
  if (days <= 90) return 'd61_90';
  return 'd90plus';
}

/** What is still owed on an open document, in cents of the base currency (0 when closed). */
export function outstandingBaseCents(doc: Invoice | Bill, side: 'customer' | 'vendor', baseCurrency: string): number {
  if (!(side === 'customer' ? isOpenInvoice(doc) : isOpenBill(doc))) return 0;
  return Math.max(0, openBaseCents(doc, baseCurrency));
}

/**
 * RP-01: one dated settlement event against a document, in cents of the base currency. The
 * `paymentAllocations` ledger records payments, credit applications, write-offs and their
 * reversals; a reversal row carries the negative amount dated with the reversal. Filtered to a
 * cutoff, these events reconstruct what had actually settled by that date, so a payment dated
 * after the report date does not shrink a historic snapshot (and a later void only unwinds it
 * from the void date onward).
 */
export interface SettlementEvent {
  documentId: string;
  documentType: 'invoice' | 'bill';
  /** YYYY-MM-DD or an ISO timestamp; compared on its day part. */
  date: string;
  /** Base-currency cents, signed: a reversal is negative. */
  amountCents: number;
  /** the same in the document's own currency, which a rate corrected later does not change; left out where it is not known */
  documentCents?: number;
  kind?: string;
}

/** Statuses that mean a document can never be owed, whatever its settlements. */
const NEVER_OUTSTANDING = new Set(['draft', 'rejected']);
/** Statuses that take a posted document off the books — from the date their reversal was posted. */
const UNPOSTED = new Set(['void', 'cancelled']);

/**
 * RP-01: what was still owed on a document at a cutoff, from dated settlement events:
 * the document's amount less its deposit, less every settlement event dated on or before the
 * cutoff (reversals net out; events after the cutoff are ignored, so later payments and voids
 * leave the snapshot alone). 0 when the document is draft/rejected, when nothing is left, or when it
 * was issued after the cutoff and nothing had settled it before (else the settled part, below zero).
 *
 * A void is applied from its effective date: `voidDates` maps a document id to the date its posting
 * was reversed (the void's reversal entry), so a January invoice voided in February is still owed
 * on January 31. A void with no known reversal date takes the document off every snapshot.
 *
 * A document marked paid in its own editor posts its cash without a `paymentAllocations` row
 * (cashPostedWithDocumentCents); that settlement counts from its payment date too, and never twice
 * (the amount already excludes what payment records settled).
 *
 * Below zero when more had settled by then than was owed: a payment that was taken back later still stood, next to the
 * one that replaced it. The books hold it so on that day, and a report that said 0 would not add up to them.
 */
export function outstandingAsOfCents(
  doc: Invoice | Bill,
  settlements: SettlementEvent[],
  cutoff: string,
  /** The book's currency: the figures are stated in it, and it is never assumed. */
  baseCurrency: string,
  voidDates?: ReadonlyMap<string, string>,
): number {
  const status = String(doc.status || '');
  const day = String(cutoff).slice(0, 10);
  if (NEVER_OUTSTANDING.has(status)) return 0;
  if (UNPOSTED.has(status)) {
    const voided = voidDates?.get(doc.id)?.slice(0, 10);
    if (!voided || voided <= day) return 0;
  }
  const issued = String(doc.date || '').slice(0, 10);
  const markedPaidCents = cashPostedWithDocumentCents(doc);
  // The deposit is counted from the document's own figures, and so is a part marked paid on it. Once the document is voided
  // or written off those figures no longer say it was paid, and only the row made for it does.
  const own = settlements.filter(e => e.documentId === doc.id && e.documentType === (sideOf(doc) === 'customer' ? 'invoice' : 'bill') && e.kind !== 'deposit' && !(e.kind === 'manual' && markedPaidCents > 0));
  const settled = own.filter(e => String(e.date).slice(0, 10) <= day).reduce((sum, e) => sum + (Number(e.amountCents) || 0), 0);
  // the settlement posted with the document itself ("Mark as paid"), dated with its payment
  const paidOn = String(doc.paymentDate || doc.paidAt || '').slice(0, 10);
  const documentSettled = markedPaidCents > 0 && (!paidOn || paidOn <= day)
    ? toBaseCents(markedPaidCents, doc.exchangeRate, doc.currency, baseCurrency)
    : 0;
  // re-dated to after it was paid or written off: on the days between the books hold what settled it, and not the document
  // (of a payment without a day of its own nothing says when it was)
  if (issued && issued > day) return 0 - settled - (paidOn ? documentSettled : 0);
  // history no dated event covers (a settlement from before the payment ledger, e.g. an old credit
  // application): the document's own counters say it was settled by records, so it still is — from the
  // day the document was last paid or changed — rather than coming back as owed. A cent or two per
  // event is foreign-rate rounding between the counters and the cleared amounts, not missing history.
  const recordsPart = Math.max(0, (Number(doc.amountPaidCents) || 0) - markedPaidCents);
  const allTime = own.reduce((sum, e) => sum + (Number(e.amountCents) || 0), 0);
  const inBooks = (cents: number) => toBaseCents(cents, doc.exchangeRate, doc.currency, baseCurrency);
  // counted in the document's own currency where every event knows it: what was cleared stays at the rate of its day, so
  // a rate corrected after a payment made the difference look like missing history. A document in the books' own currency
  // has no rate to correct: one that still carries an old 3.65 was cleared at 1, and stays settled
  const known = String(doc.currency || baseCurrency).toUpperCase() !== baseCurrency.toUpperCase() && own.every(e => e.documentCents !== undefined);
  const uncovered = known ? inBooks(recordsPart - own.reduce((sum, e) => sum + e.documentCents!, 0)) : inBooks(recordsPart) - allTime;
  const undated = UNPOSTED.has(status) ? 0 : uncovered;
  const undatedOn = String(doc.paymentDate || doc.paidAt || (doc as { updatedAt?: unknown }).updatedAt || doc.date || '').slice(0, 10);
  const undatedSettled = undated > own.length + 2 && (!undatedOn || undatedOn <= day) ? undated : 0;
  const due = Math.max(0, toBaseCents(doc.amountCents || 0, doc.exchangeRate, doc.currency, baseCurrency)
    - toBaseCents(depositAppliedCents(doc), doc.exchangeRate, doc.currency, baseCurrency));
  const open = due - settled - documentSettled - undatedSettled;
  // a cent or two per event is rounding here too, not an overpayment
  return open < 0 && -open <= own.length + 2 ? 0 : open;
}

function sideOf(doc: Invoice | Bill): 'customer' | 'vendor' {
  return 'customerId' in doc ? 'customer' : 'vendor';
}

export const emptyAging = (): AgingTotals => ({ current: 0, d1_30: 0, d31_60: 0, d61_90: 0, d90plus: 0 });

export interface PartyAgingRow { partyId: string; partyName: string; buckets: AgingTotals; total: number; /** F-12: paid and written-off parts of issued documents, kept apart from what is open */ paidCents: number; writtenOffCents: number }

/**
 * One row per customer (or vendor) that owes (or is owed) something, sorted by name.
 *
 * RP-01: `settlements` reconstructs what was owed at `today` from dated settlement events
 * (payments, credits, write-offs and their reversals). When it is passed, a document's
 * outstanding amount is what had settled by `today` — a payment made after the report date, or
 * a later void, cannot change the snapshot; documents issued after `today` are not in it. When
 * it is omitted (the current-state aging screens), behavior is unchanged.
 */
export function computePartyAging(
  parties: Array<{ id: string; name: string }>,
  documents: Array<Invoice | Bill>,
  side: 'customer' | 'vendor',
  today: string,
  /** The book's currency: the figures are stated in it, and it is never assumed. */
  baseCurrency: string,
  settlements?: SettlementEvent[],
  voidDates?: ReadonlyMap<string, string>,
): PartyAgingRow[] {
  const partyOf = (d: Invoice | Bill) => (side === 'customer' ? (d as Invoice).customerId : (d as Bill).vendorId);
  const rows = new Map<string, PartyAgingRow>();
  for (const party of parties) rows.set(party.id, { partyId: party.id, partyName: party.name, buckets: emptyAging(), total: 0, paidCents: 0, writtenOffCents: 0 });
  for (const doc of documents) {
    const row = rows.get(partyOf(doc) || '');
    const status = String(doc.status || '');
    const owed = settlements
      ? outstandingAsOfCents(doc, settlements, today, baseCurrency, voidDates)
      : outstandingBaseCents(doc, side, baseCurrency);
    if (!row) continue;
    // F-12: paid, open and written off are kept apart; draft, rejected, void and cancelled are not issued
    if (!['draft', 'rejected', 'void', 'cancelled'].includes(status)) {
      const rawWrittenOff = side === 'customer' ? Math.max(0, Number((doc as Invoice).writtenOffCents) || 0) : 0;
      // on an earlier day, a write-off dated after it had not happened yet
      const writtenOffAt = String((doc as Invoice).writtenOffAt || '').slice(0, 10);
      const writtenOff = rawWrittenOff > 0 && (!writtenOffAt || writtenOffAt <= today) ? rawWrittenOff : 0;
      const paidStored = Math.max(0, Number((doc as { amountPaidCents?: number }).amountPaidCents) || 0);
      // rows written off before F-12 kept status paid and held the written-off part in amountPaidCents
      const paid = status === 'written_off' ? paidStored : Math.max(0, paidStored - writtenOff);
      row.paidCents += toBaseCents(paid, doc.exchangeRate, doc.currency, baseCurrency);
      row.writtenOffCents += toBaseCents(writtenOff, doc.exchangeRate, doc.currency, baseCurrency);
    }
    if (owed === 0) continue;
    for (const part of agingParts(doc, owed, today, baseCurrency)) row.buckets[agingBucket(part.days)] += part.cents;
    row.total += owed;
  }
  return [...rows.values()].filter(r => r.total !== 0 || Object.values(r.buckets).some(cents => cents !== 0) || r.writtenOffCents !== 0).sort((a, b) => a.partyName.localeCompare(b.partyName));
}

export interface OpenDocumentRow { id: string; number: string; partyId: string; partyName: string; date: string; dueDate: string; noDueDate?: true; daysOverdue: number; currency: string; amountCents: number; openBaseCents: number }

/** The documents behind `computePartyAging`, the longest overdue first: what is still open on each, in the base currency. */
export function openDocuments(parties: Array<{ id: string; name: string }>, documents: Array<Invoice | Bill>, side: 'customer' | 'vendor', today: string,
  baseCurrency: string, settlements: SettlementEvent[], voidDates?: ReadonlyMap<string, string>): OpenDocumentRow[] {
  const names = new Map(parties.map(p => [p.id, p.name]));
  return documents.flatMap(doc => {
    const partyId = (side === 'customer' ? (doc as Invoice).customerId : (doc as Bill).vendorId) || '';
    const openBaseCents = outstandingAsOfCents(doc, settlements, today, baseCurrency, voidDates);
    if (!names.has(partyId) || openBaseCents === 0) return [];
    return [{ id: doc.id, number: String(doc.number || ''), partyId, partyName: names.get(partyId)!, date: String(doc.date || '').slice(0, 10), 
      // without a due date it is due the day it is dated, as `daysOverdue` counts it
      dueDate: String(doc.dueDate || doc.date || '').slice(0, 10), ...(doc.dueDate ? {} : { noDueDate: true as const }),
      daysOverdue: longestOverdue(agingParts(doc, openBaseCents, today, baseCurrency)), currency: doc.currency || baseCurrency, amountCents: doc.amountCents || 0, openBaseCents }];
  }).sort((a, b) => b.daysOverdue - a.daysOverdue || b.openBaseCents - a.openBaseCents);
}

export interface PartyStats { outstandingCents: number; overdueCents: number; lifetimeCents: number; paymentsCents: number }

/**
 * The money cards on a customer's or vendor's page (H-05, H-06), in cents of the base currency:
 * still owed and overdue (as the aging), everything ever invoiced/billed (issued documents), and
 * payments received/made.
 */
export function partyStats(
  documents: Array<Invoice | Bill>,
  payments: Array<{ direction?: string; status?: string; amountCents?: number; exchangeRate?: number; currency?: string }>,
  side: 'customer' | 'vendor',
  today: string,
  /** The book's currency: the figures are stated in it, and it is never assumed. */
  baseCurrency: string,
): PartyStats {
  const stats: PartyStats = { outstandingCents: 0, overdueCents: 0, lifetimeCents: 0, paymentsCents: 0 };
  for (const doc of documents) {
    if (['draft', 'void', 'cancelled'].includes(doc.status || '')) continue;
    stats.lifetimeCents += toBaseCents(doc.amountCents || 0, doc.exchangeRate, doc.currency, baseCurrency);
    const owed = outstandingBaseCents(doc, side, baseCurrency);
    stats.outstandingCents += owed;
    for (const part of agingParts(doc, owed, today, baseCurrency)) if (part.days > 0) stats.overdueCents += part.cents;
  }
  const direction = side === 'customer' ? 'received' : 'made';
  for (const p of payments) {
    if (p.direction !== direction || p.status === 'void' || p.status === 'draft') continue;
    stats.paymentsCents += toBaseCents(p.amountCents || 0, p.exchangeRate, p.currency, baseCurrency);
  }
  return stats;
}
