/**
 * Flo agent-first (#1067): "what should I do today?" A read-only list of the work waiting in the books, so a
 * person can start the day in the chat: invoices past due, bills due within a week, draft invoices not yet
 * sent, and bank lines nobody has matched. Amounts are whole cents from the records; nothing is changed.
 */
import type { Firestore } from '../db/firestore';
import { calculateAmountDue } from '../../lib/documentMath';
import { askableCents, openDueDay, type HeldBackDocument } from '../../areas/sales/domain/heldBack';
import { addDaysYMD } from '../../lib/calendarDate';
import { requireBookCurrency } from '../../lib/bookCurrency';

const LIMIT = 10;
const DONE_BANK_LINE = new Set(['matched', 'reconciled', 'completed', 'posted', 'excluded', 'ignored']);

type Row = Record<string, unknown> & { id: string };
export interface DayPlanItem { id: string; number?: string; name?: string; date?: string; amountCents: number; currency: string }
/** Totals stay per currency: cents of different currencies are never added together (Codex #1075). */
export type CurrencyTotals = Record<string, number>;
export interface DayPlan {
  today: string;
  overdueInvoices: { count: number; totalsByCurrency: CurrencyTotals; oldest: DayPlanItem[] };
  billsDueSoon: { count: number; totalsByCurrency: CurrencyTotals; next: DayPlanItem[] };
  draftInvoices: { count: number; items: DayPlanItem[] };
  /** Left out when the reader may not see bank lines. */
  unmatchedBankLines?: { count: number; items: DayPlanItem[] };
}

const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v : undefined);
// the same statuses documentPostService treats as not posted, plus the old void flags (Codex #1075)
// `paid` with no payment amount is settled by hand (documentMath treats it as fully settled), never owed (Codex #1075)
const NOT_OPEN = new Set(['draft', 'void', 'voided', 'cancelled', 'rejected', 'paid']);
const isVoid = (r: Row) => (r.status !== 'draft' && NOT_OPEN.has(String(r.status))) || r.voided === true || r.deleted === true;

type Filter = [field: string, op: '<' | '<=' | '==', value: string];
/** Only the rows the plan can use are read: past-due or due-soon dates and drafts, not whole collections (audit 29 Nov). */
async function rows(books: Firestore, collection: string, workspaceId: string, ...filters: Filter[]): Promise<Row[]> {
  let query = books.collection(collection).where('workspaceId', '==', workspaceId);
  for (const [field, op, value] of filters) query = query.where(field, op, value);
  return (await query.get()).docs.map(d => ({ ...d.data(), id: d.id }) as Row);
}

/** Callers can omit bank lines; the assistant route permits only established ledger-writer roles. */
export async function planMyDay(books: Firestore, workspaceId: string, today: string, homeCurrency: string, options: { bankLines?: boolean } = {}): Promise<DayPlan> {
  homeCurrency = requireBookCurrency({ currency: homeCurrency });
  const withBank = options.bankLines !== false;
  const weekEnd = addDaysYMD(today, 7);
  // a bank line with no status is unmatched, and a query cannot ask for "no status", so bank lines are still read whole
  const [pastDue, draftInvoices, bills, bankLines] = await Promise.all([
    rows(books, 'invoices', workspaceId, ['dueDate', '<', today]),
    rows(books, 'invoices', workspaceId, ['status', '==', 'draft']),
    rows(books, 'bills', workspaceId, ['dueDate', '<=', weekEnd]),
    withBank ? rows(books, 'bankLines', workspaceId) : Promise.resolve([] as Row[]),
  ]);
  const item = (r: Row, date: unknown, amountCents: number): DayPlanItem => ({
    id: r.id, number: text(r.number), name: text(r.customerName) ?? text(r.vendorName) ?? text(r.description), date: text(date), amountCents,
    currency: (text(r.currency) ?? homeCurrency).toUpperCase(),
  });
  const totals = (list: Array<{ r: Row; due: number }>): CurrencyTotals => {
    const out: CurrencyTotals = {};
    for (const x of list) { const c = (text(x.r.currency) ?? homeCurrency).toUpperCase(); out[c] = (out[c] ?? 0) + x.due; }
    return out;
  };

  // what a customer holds back until the work is done is not late before its own day (BI-07)
  const owed = pastDue.filter(r => !isVoid(r) && r.status !== 'draft' && typeof r.dueDate === 'string')
    .map(r => ({ r, due: askableCents(r as HeldBackDocument, today), day: openDueDay(r as HeldBackDocument) })).filter(x => x.due > 0 && x.day && x.day < today)
    .sort((a, b) => a.day.localeCompare(b.day));
  const toPay = bills.filter(r => !isVoid(r) && r.status !== 'draft' && typeof r.dueDate === 'string' && r.dueDate <= weekEnd)
    .map(r => ({ r, due: calculateAmountDue(r as Parameters<typeof calculateAmountDue>[0]) })).filter(x => x.due > 0)
    .sort((a, b) => String(a.r.dueDate).localeCompare(String(b.r.dueDate)));
  const drafts = draftInvoices.filter(r => r.status === 'draft' && !isVoid(r));
  const unmatched = bankLines.filter(r => !DONE_BANK_LINE.has(String(r.status ?? 'pending')))
    .sort((a, b) => String(b.date ?? '').localeCompare(String(a.date ?? '')));

  return {
    today,
    overdueInvoices: { count: owed.length, totalsByCurrency: totals(owed), oldest: owed.slice(0, LIMIT).map(x => item(x.r, x.day, x.due)) },
    billsDueSoon: { count: toPay.length, totalsByCurrency: totals(toPay), next: toPay.slice(0, LIMIT).map(x => item(x.r, x.r.dueDate, x.due)) },
    draftInvoices: { count: drafts.length, items: drafts.slice(0, LIMIT).map(r => item(r, r.date, Math.max(0, Number(r.amountCents) || 0))) },
    ...(withBank ? { unmatchedBankLines: { count: unmatched.length, items: unmatched.slice(0, LIMIT).map(r => item(r, r.date, Math.round(Number(r.amountCents) || 0))) } } : {}),
  };
}
