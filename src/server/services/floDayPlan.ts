/**
 * Flo agent-first (#1067): "what should I do today?" A read-only list of the work waiting in the books, so a
 * person can start the day in the chat: invoices past due, bills due within a week, draft invoices not yet
 * sent, and bank lines nobody has matched. Amounts are whole cents from the records; nothing is changed.
 */
import type { Firestore } from '../db/firestore';
import { calculateAmountDue } from '../../lib/documentMath';

const LIMIT = 10;
const DONE_BANK_LINE = new Set(['matched', 'reconciled', 'completed', 'posted', 'excluded', 'ignored']);

type Row = Record<string, unknown> & { id: string };
export interface DayPlanItem { id: string; number?: string; name?: string; date?: string; amountCents: number }
export interface DayPlan {
  today: string;
  overdueInvoices: { count: number; totalCents: number; oldest: DayPlanItem[] };
  billsDueSoon: { count: number; totalCents: number; next: DayPlanItem[] };
  draftInvoices: { count: number; items: DayPlanItem[] };
  unmatchedBankLines: { count: number; items: DayPlanItem[] };
}

const addDays = (iso: string, days: number) => {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};
const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v : undefined);
const isVoid = (r: Row) => r.status === 'void' || r.status === 'voided' || r.voided === true || r.deleted === true;

async function rows(books: Firestore, collection: string, workspaceId: string): Promise<Row[]> {
  return (await books.collection(collection).where('workspaceId', '==', workspaceId).get()).docs.map(d => ({ ...d.data(), id: d.id }) as Row);
}

export async function planMyDay(books: Firestore, workspaceId: string, today: string): Promise<DayPlan> {
  const [invoices, bills, bankLines] = await Promise.all([
    rows(books, 'invoices', workspaceId), rows(books, 'bills', workspaceId), rows(books, 'bankLines', workspaceId),
  ]);
  const item = (r: Row, date: unknown, amountCents: number): DayPlanItem => ({
    id: r.id, number: text(r.number), name: text(r.customerName) ?? text(r.vendorName) ?? text(r.description), date: text(date), amountCents,
  });

  const owed = invoices.filter(r => !isVoid(r) && r.status !== 'draft' && typeof r.dueDate === 'string' && r.dueDate < today)
    .map(r => ({ r, due: calculateAmountDue(r as Parameters<typeof calculateAmountDue>[0]) })).filter(x => x.due > 0)
    .sort((a, b) => String(a.r.dueDate).localeCompare(String(b.r.dueDate)));
  const weekEnd = addDays(today, 7);
  const toPay = bills.filter(r => !isVoid(r) && r.status !== 'draft' && typeof r.dueDate === 'string' && r.dueDate <= weekEnd)
    .map(r => ({ r, due: calculateAmountDue(r as Parameters<typeof calculateAmountDue>[0]) })).filter(x => x.due > 0)
    .sort((a, b) => String(a.r.dueDate).localeCompare(String(b.r.dueDate)));
  const drafts = invoices.filter(r => r.status === 'draft' && !isVoid(r));
  const unmatched = bankLines.filter(r => !DONE_BANK_LINE.has(String(r.status ?? 'pending')))
    .sort((a, b) => String(b.date ?? '').localeCompare(String(a.date ?? '')));

  return {
    today,
    overdueInvoices: { count: owed.length, totalCents: owed.reduce((s, x) => s + x.due, 0), oldest: owed.slice(0, LIMIT).map(x => item(x.r, x.r.dueDate, x.due)) },
    billsDueSoon: { count: toPay.length, totalCents: toPay.reduce((s, x) => s + x.due, 0), next: toPay.slice(0, LIMIT).map(x => item(x.r, x.r.dueDate, x.due)) },
    draftInvoices: { count: drafts.length, items: drafts.slice(0, LIMIT).map(r => item(r, r.date, Math.max(0, Number(r.amountCents) || 0))) },
    unmatchedBankLines: { count: unmatched.length, items: unmatched.slice(0, LIMIT).map(r => item(r, r.date, Math.round(Number(r.amountCents) || 0))) },
  };
}
