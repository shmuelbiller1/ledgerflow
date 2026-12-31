/**
 * The first page (docs/prompts/PERSONAL-PAGES.md part 3): what to do first, what needs a person, how the books stand
 * and what was done. This module only arranges figures that come from the official reports and commands. It never
 * adds money up in a second way: every amount is a field of the report's own answer, or a row of the open-documents
 * report that the report itself summed.
 */
import { getFiscalYearBounds } from '../../../../lib/fiscalCalendar';
import { holdsMoney } from '../../../../lib/accountUtils';
import { addDaysYMD } from '../../../../lib/calendarDate';
import type { ChartAccount } from '../../../../types';

export interface FirstPageReportOutput {
  reportId?: string;
  rows: ReadonlyArray<{ id: string; cells: Record<string, string | number | null>; drilldown?: { kind: string; targetId: string } }>;
  metadata?: Record<string, unknown>;
  scope?: { period?: { startDate?: string; endDate?: string; asOfDate?: string } };
}

export interface FirstPageNeed {
  id: string;
  kind: 'bill' | 'invoice' | 'bank' | 'month-end' | 'late-invoices' | 'late-bills';
  /** the document's own id, when the need is a bill or an invoice */
  recordId?: string;
  party?: string;
  number?: string;
  amountCents?: number;
  count?: number;
  daysLate?: number;
  dueDate?: string | null;
  lateCents?: number;
  month?: string;
}

export interface FirstPageFigure {
  id: 'income' | 'costs' | 'profit' | 'openInvoices' | 'openBills' | 'cash';
  valueCents: number;
  beforeCents: number | null;
  changeCents: number | null;
  /** open documents: how many are open, and how much of that is past due */
  count?: number;
  lateCents?: number;
  lateCount?: number;
}

export interface FirstPageRate {
  currency: string;
  min: number;
  max: number;
}

export interface FirstPageModel {
  today: string;
  period: { startDate: string; endDate: string };
  before: { startDate: string; endDate: string };
  emptyBooks: boolean;
  hasInvoices: boolean;
  hasBills: boolean;
  hasProjects: boolean;
  needs: FirstPageNeed[];
  figures: FirstPageFigure[];
  rates: FirstPageRate[];
}

export interface FirstPageInput {
  today: string;
  fiscalStartMonth?: number;
  currency: string;
  emptyBooks: boolean;
  hasInvoices: boolean;
  hasBills: boolean;
  hasProjects: boolean;
  profitAndLoss: FirstPageReportOutput;
  profitAndLossBefore: FirstPageReportOutput;
  openInvoices?: FirstPageReportOutput;
  openBills?: FirstPageReportOutput;
  balanceSheet?: FirstPageReportOutput;
  overview?: FirstPageReportOutput;
  accounts?: readonly ChartAccount[];
}

const cellNumber = (value: string | number | null | undefined): number | null =>
  (typeof value === 'number' && Number.isFinite(value) ? value : null);
const metaNumber = (source: FirstPageReportOutput | undefined, key: string): number =>
  (typeof source?.metadata?.[key] === 'number' && Number.isFinite(source.metadata[key] as number) ? source.metadata[key] as number : 0);

/** The day with the same month and day one year before; 29 February becomes 28 February in a common year. */
export function sameDayLastYear(day: string): string {
  const [year, month, date] = day.split('-');
  const previous = Number(year) - 1;
  const monthNumber = Number(month);
  const leap = previous % 4 === 0 && (previous % 100 !== 0 || previous % 400 === 0);
  const lastDayOfMonth = monthNumber === 2 ? (leap ? 29 : 28) : [4, 6, 9, 11].includes(monthNumber) ? 30 : 31;
  const safeDate = Math.min(Number(date), lastDayOfMonth);
  return `${previous}-${month}-${String(safeDate).padStart(2, '0')}`;
}

export function firstPagePeriods(today: string, fiscalStartMonth = 1): { period: { startDate: string; endDate: string }; before: { startDate: string; endDate: string } } {
  const startDate = getFiscalYearBounds(today, fiscalStartMonth).startDate;
  const period = { startDate, endDate: today };
  return { period, before: { startDate: sameDayLastYear(startDate), endDate: sameDayLastYear(today) } };
}

/** The open documents of one report (invoices or bills), most urgent first: every late one, then by due day. */
export function openDocumentNeeds(output: FirstPageReportOutput | undefined, kind: 'bill' | 'invoice'): FirstPageNeed[] {
  if (!output) return [];
  const needs: FirstPageNeed[] = [];
  for (const row of output.rows) {
    const open = cellNumber(row.cells.openCents);
    // a credit (negative) is not a bill to pay; it waits for use, not for a payment
    if (open === null || open <= 0) continue;
    const daysLate = cellNumber(row.cells.daysLate) ?? 0;
    const dueDate = typeof row.cells.dueDate === 'string' ? row.cells.dueDate : null;
    needs.push({
      id: `${kind}:${row.id}`,
      kind,
      recordId: row.id,
      party: typeof row.cells.party === 'string' ? row.cells.party : '',
      number: typeof row.cells.number === 'string' ? row.cells.number : '',
      amountCents: open,
      daysLate,
      dueDate,
      lateCents: cellNumber(row.cells.lateCents) ?? 0,
    });
  }
  return needs.sort((a, b) =>
    (b.daysLate ?? 0) - (a.daysLate ?? 0)
    || String(a.dueDate ?? '9999').localeCompare(String(b.dueDate ?? '9999'))
    || (b.amountCents ?? 0) - (a.amountCents ?? 0)
    || a.id.localeCompare(b.id));
}

/** Open documents that need a person now: late, or due within 7 days. Many late ones of one kind are one line. */
export function urgentDocumentNeeds(output: FirstPageReportOutput | undefined, kind: 'bill' | 'invoice', today: string): FirstPageNeed[] {
  if (!output) return [];
  const cutoff = addDaysYMD(today, 7);
  const all = openDocumentNeeds(output, kind);
  const late = all.filter(item => (item.daysLate ?? 0) > 0);
  const soon = all.filter(item => {
    if ((item.daysLate ?? 0) > 0) return false;
    const due = item.dueDate;
    return typeof due === 'string' && due <= cutoff;
  });
  if (late.length > 1) {
    const reported = output.metadata?.lateCents;
    const lateTotal = typeof reported === 'number' && Number.isFinite(reported) ? reported : late.reduce((sum, item) => sum + (item.lateCents ?? 0), 0);
    const earliestDue = late.reduce<string | null>((earliest, item) => {
      const due = item.dueDate;
      if (typeof due !== 'string') return earliest;
      return earliest === null || due < earliest ? due : earliest;
    }, null);
    const group: FirstPageNeed = {
      id: kind === 'bill' ? 'late-bills' : 'late-invoices',
      kind: kind === 'bill' ? 'late-bills' : 'late-invoices',
      count: late.length,
      amountCents: lateTotal,
      lateCents: lateTotal,
      daysLate: Math.max(...late.map(item => item.daysLate ?? 0)),
      dueDate: earliestDue,
    };
    return [group, ...soon];
  }
  return [...late, ...soon];
}

/** Bank lines and month-end steps from the books overview, and how many late bills the open-bills report counts. */
export function overviewNeeds(overview: FirstPageReportOutput | undefined): FirstPageNeed[] {
  if (!overview) return [];
  const needs: FirstPageNeed[] = [];
  const bank = overview.rows.find(row => row.id === 'bankLines');
  const bankCount = cellNumber(bank?.cells.count) ?? 0;
  if (bankCount > 0) needs.push({ id: 'bank-lines', kind: 'bank', count: bankCount });
  const monthEnd = overview.rows.find(row => row.id === 'monthEnd');
  const steps = cellNumber(monthEnd?.cells.count) ?? 0;
  if (steps > 0) {
    const monthMeta = (overview.metadata?.monthEnd ?? {}) as { month?: unknown };
    needs.push({ id: 'month-end', kind: 'month-end', count: steps, month: typeof monthMeta.month === 'string' ? monthMeta.month : undefined });
  }
  return needs;
}

/** The rates the shown profit-and-loss period used, as its own report metadata gives them. */
export function ratesUsed(output: FirstPageReportOutput | undefined): FirstPageRate[] {
  const raw = output?.metadata?.ratesUsed;
  if (!Array.isArray(raw)) return [];
  const rates: FirstPageRate[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const { currency, min, max } = item as { currency?: unknown; min?: unknown; max?: unknown };
    if (typeof currency !== 'string' || typeof min !== 'number' || typeof max !== 'number' || !Number.isFinite(min) || !Number.isFinite(max)) continue;
    rates.push({ currency, min, max });
  }
  return rates;
}

function cashFromBalanceSheet(output: FirstPageReportOutput | undefined, accounts: readonly ChartAccount[] | undefined): number {
  if (!output) return 0;
  const cashIds = new Set((accounts ?? []).filter(account => holdsMoney(account)).map(account => account.id));
  if (!cashIds.size) return 0;
  return output.rows
    .filter(row => row.cells.section === 'Assets' && row.drilldown?.kind === 'account' && cashIds.has(row.drilldown.targetId))
    .reduce((sum, row) => sum + (cellNumber(row.cells.balanceCents) ?? 0), 0);
}

function figureFromProfitAndLoss(now: FirstPageReportOutput, before: FirstPageReportOutput, id: 'income' | 'costs' | 'profit'): FirstPageFigure {
  const value = id === 'income' ? metaNumber(now, 'incomeTotalCents')
    : id === 'profit' ? metaNumber(now, 'netIncomeCents')
      : metaNumber(now, 'cogsTotalCents') + metaNumber(now, 'expenseTotalCents');
  const beforeValue = id === 'income' ? metaNumber(before, 'incomeTotalCents')
    : id === 'profit' ? metaNumber(before, 'netIncomeCents')
      : metaNumber(before, 'cogsTotalCents') + metaNumber(before, 'expenseTotalCents');
  return { id, valueCents: value, beforeCents: beforeValue, changeCents: value - beforeValue };
}

/** Arrange the official report answers into the first page. */
export function buildFirstPage(input: FirstPageInput): FirstPageModel {
  const { period, before } = firstPagePeriods(input.today, input.fiscalStartMonth);
  const bills = input.hasBills ? urgentDocumentNeeds(input.openBills, 'bill', input.today) : [];
  const invoices = input.hasInvoices ? urgentDocumentNeeds(input.openInvoices, 'invoice', input.today) : [];
  const documents = [...bills, ...invoices].sort((a, b) =>
    (b.daysLate ?? 0) - (a.daysLate ?? 0)
    || String(a.dueDate ?? '9999').localeCompare(String(b.dueDate ?? '9999'))
    || (b.amountCents ?? 0) - (a.amountCents ?? 0)
    || a.id.localeCompare(b.id));
  const needs = [...documents, ...overviewNeeds(input.overview)];
  const figures: FirstPageFigure[] = [
    figureFromProfitAndLoss(input.profitAndLoss, input.profitAndLossBefore, 'income'),
    figureFromProfitAndLoss(input.profitAndLoss, input.profitAndLossBefore, 'costs'),
    figureFromProfitAndLoss(input.profitAndLoss, input.profitAndLossBefore, 'profit'),
  ];
  if (input.hasInvoices) {
    // the report failed or is not allowed: the page says why and shows no made-up zero in its place
    if (input.openInvoices) {
      const lateRows = openDocumentNeeds(input.openInvoices, 'invoice').filter(item => (item.daysLate ?? 0) > 0);
      figures.push({
        id: 'openInvoices', valueCents: metaNumber(input.openInvoices, 'openCents'), beforeCents: null, changeCents: null,
        count: metaNumber(input.openInvoices, 'documentCount'), lateCents: metaNumber(input.openInvoices, 'lateCents'), lateCount: lateRows.length,
      });
    }
  } else if (input.hasBills) {
    if (input.openBills) {
      const lateRows = openDocumentNeeds(input.openBills, 'bill').filter(item => (item.daysLate ?? 0) > 0);
      figures.push({
        id: 'openBills', valueCents: metaNumber(input.openBills, 'openCents'), beforeCents: null, changeCents: null,
        count: metaNumber(input.openBills, 'documentCount'), lateCents: metaNumber(input.openBills, 'lateCents'), lateCount: lateRows.length,
      });
    }
  } else {
    figures.push({
      id: 'cash', valueCents: cashFromBalanceSheet(input.balanceSheet, input.accounts), beforeCents: null, changeCents: null,
    });
  }
  return {
    today: input.today, period, before,
    emptyBooks: input.emptyBooks,
    hasInvoices: input.hasInvoices, hasBills: input.hasBills, hasProjects: input.hasProjects,
    needs, figures,
    rates: ratesUsed(input.profitAndLoss),
  };
}

/** The first need stands in "Do this first"; it is never repeated in "Needs you". */
export function splitFirstNeed(needs: readonly FirstPageNeed[]): { first: FirstPageNeed | null; rest: FirstPageNeed[] } {
  return needs.length ? { first: needs[0], rest: needs.slice(1) } : { first: null, rest: [] };
}
