/**
 * OR-11 (PLAN §23 step 3): a page a person puts together themselves — reports the program already has, each with its
 * own period, comparison and labels. A page is a saved, checked description and never holds a figure: every amount
 * is read from the server when the page opens, with the reader's own rights. The periods move along ("this month"),
 * so a page made in March is still right in April.
 */
import { addToDateISO } from './calendarDate';
import {
  addDaysYMD, getComparePeriod, getFiscalQuarter, getFiscalYearBounds, getReportPeriod, type CompareMode, type ReportPeriod,
} from './fiscalCalendar';
import { formatLabelExpression, parseLabelExpression } from './labelExpression';
import { validCustomReportPeriod } from './reportCustomPeriod';
import type { ReportOutput, ReportRow } from '../server/reports/registry/types';

/** What a report can do on a page. A test holds this table to the contracts the server declares. */
export interface OwnPageReport { dates: 'period' | 'as-of'; labels: boolean; compare: boolean; tab?: string }
export const OWN_PAGE_REPORTS: Readonly<Record<string, OwnPageReport>> = {
  'books-overview': { dates: 'as-of', labels: true, compare: false },
  'profit-and-loss': { dates: 'period', labels: true, compare: true, tab: 'pnl' },
  'balance-sheet': { dates: 'as-of', labels: true, compare: true, tab: 'balance-sheet' },
  'cash-flow-statement': { dates: 'period', labels: true, compare: true, tab: 'cash-flow' },
  'trial-balance': { dates: 'as-of', labels: true, compare: true, tab: 'trial-balance' },
  'sales-by-customer': { dates: 'period', labels: true, compare: true },
  'expenses-by-vendor': { dates: 'period', labels: true, compare: true },
  'ar-aging-summary': { dates: 'as-of', labels: true, compare: false, tab: 'ar-aging' },
  'ap-aging-summary': { dates: 'as-of', labels: true, compare: false, tab: 'ap-aging' },
  'open-invoices': { dates: 'as-of', labels: true, compare: false, tab: 'ar-aging' },
  'open-bills': { dates: 'as-of', labels: true, compare: false, tab: 'ap-aging' },
  'budget-vs-actual': { dates: 'period', labels: false, compare: false, tab: 'budget-actual' },
  'tax-summary': { dates: 'period', labels: true, compare: true, tab: 'tax-liability' },
  'inventory-valuation': { dates: 'as-of', labels: false, compare: false, tab: 'inventory-valuation' },
  'payment-ledger': { dates: 'period', labels: false, compare: false },
  'general-ledger': { dates: 'period', labels: true, compare: false, tab: 'general-ledger' },
  'month-end-checklist': { dates: 'as-of', labels: false, compare: false },
  profitability: { dates: 'period', labels: false, compare: false },
  'depreciation-ledger': { dates: 'period', labels: false, compare: false },
  'vendor-withholding': { dates: 'period', labels: false, compare: false, tab: 'vendor-withholding' },
  'vendor-1099-readiness': { dates: 'as-of', labels: false, compare: false },
};

export const OWN_PAGE_PERIODS = [
  'this-month', 'last-month', 'this-quarter', 'last-quarter', 'this-year', 'last-year', 'last-12-months',
] as const;
export type MovingPeriod = (typeof OWN_PAGE_PERIODS)[number];

export interface OwnPagePart {
  report: string;
  period: MovingPeriod | ReportPeriod;
  compare: CompareMode;
  /** the reports' label filter in its text form (labelExpression.ts), or '' */
  labels: string;
}
export interface OwnPage { name: string; parts: OwnPagePart[] }

export const MAX_OWN_PAGES = 20;
export const MAX_PAGE_PARTS = 8;
export const MAX_PAGE_NAME = 60;
const MAX_PART_LABELS = 300;
/** What the person's profile keeps of one setting (layoutPreferences.ts); a list that is longer would not follow them */
const MAX_STORED = 20_000;

export const OWN_PAGES_PREFIX = 'ledgerflow:own-pages:v1:';
export const ownPagesKey = (uid: string, workspace: string): string => `${OWN_PAGES_PREFIX}${JSON.stringify([uid, workspace])}`;

/** One part, checked: null when the report is unknown or the period makes no sense. What a report cannot do is left out. */
export function validPart(value: unknown): OwnPagePart | null {
  if (!value || typeof value !== 'object') return null;
  const part = value as Partial<OwnPagePart>;
  const report = typeof part.report === 'string' && Object.hasOwn(OWN_PAGE_REPORTS, part.report) ? OWN_PAGE_REPORTS[part.report] : undefined;
  if (!report) return null;
  let period: OwnPagePart['period'];
  if (typeof part.period === 'string') {
    const known = OWN_PAGE_PERIODS.find(p => p === part.period);
    if (!known) return null;
    period = known;
  } else {
    if (!part.period || !validCustomReportPeriod(part.period)) return null;
    period = { startDate: part.period.startDate, endDate: part.period.endDate };
  }
  let labels = '';
  if (part.labels) {
    // a label filter that cannot be used is never dropped in silence: the figures would then be for everything
    if (typeof part.labels !== 'string' || part.labels.length > MAX_PART_LABELS || !report.labels) return null;
    try { labels = formatLabelExpression(parseLabelExpression(part.labels)); } catch { return null; }
  }
  const compare = report.compare && (part.compare === 'previous' || part.compare === 'lastYear') ? part.compare : 'none';
  return { report: part.report!, period, compare, labels };
}

export function validPage(value: unknown): OwnPage | null {
  if (!value || typeof value !== 'object') return null;
  const page = value as Partial<OwnPage>;
  const name = typeof page.name === 'string' ? page.name.trim() : '';
  if (!name || name.length > MAX_PAGE_NAME || !Array.isArray(page.parts)) return null;
  if (!page.parts.length || page.parts.length > MAX_PAGE_PARTS) return null;
  const parts = page.parts.map(validPart);
  return parts.every((p): p is OwnPagePart => p !== null) ? { name, parts } : null;
}

export function parseOwnPages(raw: string | null): OwnPage[] {
  try {
    const value = JSON.parse(raw || 'null') as { version?: unknown; pages?: unknown } | null;
    if (value?.version !== 1 || !Array.isArray(value.pages)) return [];
    const names = new Set<string>();
    return value.pages.flatMap(item => {
      const page = validPage(item);
      if (!page || names.has(page.name.toLowerCase())) return [];
      names.add(page.name.toLowerCase());
      return [page];
    }).slice(0, MAX_OWN_PAGES);
  } catch { return []; }
}

export type OwnPageProblem = 'name' | 'duplicate' | 'empty' | 'full';
/** The list with this page in it (in the place of `replaces`, if named), or why it cannot be kept. */
export function withOwnPage(pages: readonly OwnPage[], page: OwnPage, replaces?: string): { pages: OwnPage[] } | { problem: OwnPageProblem } {
  if (!page.name.trim() || page.name.trim().length > MAX_PAGE_NAME) return { problem: 'name' };
  const checked = validPage(page);
  if (!checked) return { problem: 'empty' };
  if (pages.some(p => p.name !== replaces && p.name.toLowerCase() === checked.name.toLowerCase())) return { problem: 'duplicate' };
  const at = pages.findIndex(p => p.name === replaces);
  const next = at < 0 ? [...pages, checked] : pages.map((p, i) => (i === at ? checked : p));
  if (next.length > MAX_OWN_PAGES || serializeOwnPages(next).length > MAX_STORED) return { problem: 'full' };
  return { pages: next };
}
export const serializeOwnPages = (pages: readonly OwnPage[]): string => JSON.stringify({ version: 1, pages });

// --- as a link: `books=<id>&page=<name>&part=<report>~<period>~<comparison>~<labels>`, one `part` for each report

const PAGE_KEYS = ['books', 'page', 'part'] as const;
const periodText = (period: OwnPagePart['period']) => (typeof period === 'string' ? period : `${period.startDate}_${period.endDate}`);

export function ownPageLink(page: OwnPage, books: string, href: string): string {
  const url = new URL(href);
  url.search = new URLSearchParams([
    ['report', 'my-pages'], ['books', books], ['page', page.name],
    ...page.parts.map(p => ['part', [p.report, periodText(p.period), p.compare, ...(p.labels ? [p.labels] : [])].join('~')]),
  ]).toString();
  url.hash = 'reports';
  return url.toString();
}

/** The page a link describes; null when there is none, `'invalid'` when a part of it cannot be read. */
export function ownPageFromLink(search: string): { books: string; page: OwnPage } | 'invalid' | null {
  const params = new URLSearchParams(search);
  const parts = params.getAll('part');
  if (!params.has('page') || !parts.length) return null;
  const page = validPage({
    name: params.get('page'),
    parts: parts.map(text => {
      const [report, period = '', compare, ...labels] = text.split('~');
      const [startDate, endDate] = period.split('_');
      return { report, period: endDate ? { startDate, endDate } : period, compare, labels: labels.join('~') };
    }),
  });
  const books = params.get('books') ?? '';
  return page && books ? { books, page } : 'invalid';
}

/** The address without the page in it. */
export function withoutOwnPage(href: string): string {
  const url = new URL(href);
  for (const key of PAGE_KEYS) url.searchParams.delete(key);
  return url.toString();
}

// --- dates

/** The dates a moving period stands for on `today` (the books' own day), by the books' fiscal year. */
export function ownPagePeriod(period: OwnPagePart['period'], today: string, fiscalStart = 1): ReportPeriod {
  if (typeof period !== 'string') return period;
  const monthStart = `${today.slice(0, 7)}-01`;
  const endOfMonth = addDaysYMD(addToDateISO(monthStart, { months: 1 }), -1);
  const quarter = () => { const q = getFiscalQuarter(today, fiscalStart); return { startDate: q.startDate, endDate: q.endDate }; };
  const year = () => getReportPeriod('year', getFiscalYearBounds(today, fiscalStart).fiscalYear, 0, 0, fiscalStart);
  switch (period) {
    case 'this-month': return { startDate: monthStart, endDate: endOfMonth };
    case 'last-month': return getComparePeriod(monthStart, endOfMonth, 'previous')!;
    case 'this-quarter': return quarter();
    case 'last-quarter': { const q = quarter(); return getComparePeriod(q.startDate, q.endDate, 'previous')!; }
    case 'this-year': return year();
    case 'last-year': { const y = year(); return getComparePeriod(y.startDate, y.endDate, 'previous')!; }
    case 'last-12-months': return { startDate: addToDateISO(monthStart, { months: -11 }), endDate: endOfMonth };
  }
}

/** What one part asks the server: the report now and, with a comparison, the same report then. */
export function partRequests(part: OwnPagePart, workspaceId: string, today: string, fiscalStart = 1): { now: string; earlier: string | null; period: ReportPeriod; comparePeriod: ReportPeriod | null } {
  const report = OWN_PAGE_REPORTS[part.report];
  const period = ownPagePeriod(part.period, today, fiscalStart);
  const comparePeriod = report.compare ? getComparePeriod(period.startDate, period.endDate, part.compare) : null;
  const path = (dates: ReportPeriod) => {
    const query = new URLSearchParams({ workspaceId });
    if (report.dates === 'period') { query.set('startDate', dates.startDate); query.set('endDate', dates.endDate); }
    // the balance sheet names its day `endDate`, the other reports of one day `asOfDate`
    else query.set(part.report === 'balance-sheet' ? 'endDate' : 'asOfDate', dates.endDate);
    if (part.labels) query.set('labels', part.labels);
    return `/api/v1/reports/registry/${encodeURIComponent(part.report)}?${query}`;
  };
  return { now: path(period), earlier: comparePeriod ? path(comparePeriod) : null, period, comparePeriod };
}

// --- now beside then

const cellNumber = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null);

/**
 * One report with, beside every amount, the amount then and the change. A row that is only in one of the two
 * (an account that was not used then, a customer who bought nothing now) stands there with nothing on the other side.
 */
export function compareOutputs(now: ReportOutput, then: ReportOutput, words: { before: (column: string) => string; change: (column: string) => string }, header: (column: ReportOutput['columns'][number]) => string = c => c.header): ReportOutput {
  const amounts = now.columns.filter(c => c.kind === 'money_cents').map(c => c.id);
  const beforeId = (id: string) => `${id}:before`;
  const changeId = (id: string) => `${id}:change`;
  const cells = (a: ReportRow['cells'] | undefined, b: ReportRow['cells'] | undefined): ReportRow['cells'] => {
    const out: ReportRow['cells'] = { ...(a ?? b) };
    for (const id of amounts) {
      // a row that is missing had no movement; an empty cell of a row that is there stays empty
      const x = a ? cellNumber(a[id]) : 0;
      const y = b ? cellNumber(b[id]) : 0;
      out[id] = x;
      out[beforeId(id)] = y;
      out[changeId(id)] = x === null && y === null ? null : (x ?? 0) - (y ?? 0);
    }
    if (!a) for (const c of now.columns) if (c.kind === 'integer') out[c.id] = 0;
    return out;
  };
  const thenRows = new Map(then.rows.map(row => [row.id, row]));
  const rows: ReportRow[] = now.rows.map(row => ({ ...row, cells: cells(row.cells, thenRows.get(row.id)?.cells) }));
  // a row only the earlier report has goes after the row it followed there, so it stays in its own section
  let after = -1;
  for (const row of then.rows) {
    const at = rows.findIndex(r => r.id === row.id);
    if (at >= 0) { after = at; continue; }
    after += 1;
    rows.splice(after, 0, { ...row, drilldown: undefined, cells: cells(undefined, row.cells) });
  }
  return {
    ...now,
    columns: now.columns.flatMap(c => (c.kind !== 'money_cents' ? [c] : [
      c,
      { id: beforeId(c.id), header: words.before(header(c)), kind: c.kind, align: c.align },
      { id: changeId(c.id), header: words.change(header(c)), kind: c.kind, align: c.align },
    ])),
    rows,
    ...(now.totals || then.totals ? { totals: cells(now.totals ?? {}, then.totals ?? {}) } : {}),
  };
}
