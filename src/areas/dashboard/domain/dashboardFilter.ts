/**
 * FILTERS: what the dashboard's big numbers are allowed to follow.
 *
 * One filter for the page: the dates the picker already has, a saved view, labels, accounts. It is kept per
 * person per workspace beside the layout preference, and it changes only what is shown — never the books.
 *
 * The rule that keeps the figures honest is the table in docs/design/FILTERS.md, in code below: a filter on
 * entries may narrow a figure or say it cannot; it never shows a narrowed figure it cannot honestly compute.
 */
import type { ChartAccount, DimensionNode, Invoice, Bill, Transaction } from '../../../types';
import { viewPicks, type ViewSettings } from '../../reports/public';
import { dashboardFigures, dashboardPeriod, type DashboardPeriod, type DashboardRange } from '../../../lib/dashboardOverview';
import { partyStats } from '../../../lib/aging';
import { isPostable, isTransactionInDateRange } from '../../../lib/txFilters';
import { getLocalDateISO } from '../../../lib/calendarDate';

export interface DashboardFilter {
  /** Which period the date picker shows. `custom` uses `period`. */
  range: DashboardRange;
  /** The custom dates when `range === 'custom'`. */
  period?: DashboardPeriod;
  /** A saved view the person picked: its own settings filter the entries. */
  viewId?: string;
  /** Labels an entry must carry, in the reports' text form (`property=H1*;tenant=SM`). */
  labels?: string;
  /** Only entries that touch one of these accounts. */
  accountIds?: string[];
}

export const EMPTY_DASHBOARD_FILTER: DashboardFilter = { range: 'month' };

/** The keys of a view that pick entries by account: a cash figure can follow these. */
const ACCOUNT_KEYS = ['accountIds', 'accountTypes', 'cashOnly'] as const;
/** The keys that pick entries by something that is not an account or a label. */
const OTHER_KEYS = ['type', 'status', 'minAmountCents', 'maxAmountCents', 'payee', 'tags', 'projectId', 'customerId', 'vendorId', 'isTaxDeductibleOnly', 'hasAttachmentOnly', 'searchTerm'] as const;

/** Is anything narrowing the page beyond the dates? */
export function filterNarrows(filter: DashboardFilter): boolean {
  return Boolean(filter.viewId || filter.labels || (filter.accountIds && filter.accountIds.length));
}

/** The dates the dashboard shows: the range the person picked, or the custom dates when that is what they picked. */
export function filterPeriod(filter: DashboardFilter, today: string, fiscalStart = 1): DashboardPeriod {
  if (filter.range === 'custom' && filter.period) return filter.period;
  return dashboardPeriod(filter.range === 'custom' ? 'month' : filter.range, today, fiscalStart);
}

/** What a saved view asks of an entry, in the one place that already answers it for the list. */
export function viewSettingsOf(view: { filter?: ViewSettings } | undefined): ViewSettings {
  return view?.filter ?? {};
}

/**
 * The filter a person set, made safe to keep: a view that is not in their list is dropped (a saved view can be
 * deleted between sessions), an account that is not in these books is dropped, and a custom period that is not a
 * real range falls back to the month.
 */
export function sanitizeDashboardFilter(value: unknown, known: { viewIds?: readonly string[]; accountIds?: readonly string[] } = {}): DashboardFilter {
  const raw = (value && typeof value === 'object' ? value : {}) as Partial<DashboardFilter>;
  const range: DashboardRange = raw.range === 'quarter' || raw.range === 'year' || raw.range === 'custom' ? raw.range : 'month';
  const next: DashboardFilter = { range };
  if (range === 'custom' && raw.period && typeof raw.period.startDate === 'string' && typeof raw.period.endDate === 'string') {
    next.period = { startDate: raw.period.startDate, endDate: raw.period.endDate };
  }
  if (typeof raw.viewId === 'string' && raw.viewId && (!known.viewIds || known.viewIds.includes(raw.viewId))) next.viewId = raw.viewId;
  if (typeof raw.labels === 'string' && raw.labels.trim()) next.labels = raw.labels.trim();
  const ids = Array.isArray(raw.accountIds) ? raw.accountIds.filter((id): id is string => typeof id === 'string' && Boolean(id)) : [];
  const kept = known.accountIds ? ids.filter(id => known.accountIds!.includes(id)) : ids;
  if (kept.length) next.accountIds = [...new Set(kept)];
  return next;
}

/** The storage key: one filter per person per workspace, beside the layout preference. */
export const dashboardFilterKey = (uid: string | null | undefined, workspaceId: string | null | undefined) =>
  `lf_dashboard_filter_v1:${uid || 'guest'}:${workspaceId || 'none'}`;

export function readDashboardFilter(uid: string | null | undefined, workspaceId: string | null | undefined, known: { viewIds?: readonly string[]; accountIds?: readonly string[] } = {}): DashboardFilter {
  try {
    const raw = typeof localStorage === 'undefined' ? null : localStorage.getItem(dashboardFilterKey(uid, workspaceId));
    return raw ? sanitizeDashboardFilter(JSON.parse(raw), known) : EMPTY_DASHBOARD_FILTER;
  } catch { return EMPTY_DASHBOARD_FILTER; }
}

export function writeDashboardFilter(uid: string | null | undefined, workspaceId: string | null | undefined, filter: DashboardFilter): void {
  try {
    if (filterNarrows(filter) || filter.range !== 'month' || filter.period) localStorage.setItem(dashboardFilterKey(uid, workspaceId), JSON.stringify(filter));
    else localStorage.removeItem(dashboardFilterKey(uid, workspaceId));
  } catch { /* best-effort: the filter still applies for this visit */ }
}

// ── the entries a filter keeps ─────────────────────────────────────────────────────────────────────────────

export interface FilterContext {
  accounts: readonly ChartAccount[];
  nodes?: readonly DimensionNode[];
  /** The saved view the person picked, when there is one. */
  view?: { filter?: ViewSettings };
}

/** `property=H1*` (the reports' text form) → one label value an entry must carry. */
function labelAsks(labels: string): Array<{ dimension: string; value: string }> {
  return labels.split(';').map(part => part.trim()).filter(Boolean).map(part => {
    const at = part.indexOf('=');
    return at < 0 ? { dimension: '', value: part } : { dimension: part.slice(0, at), value: part.slice(at + 1) };
  });
}

/**
 * Does this entry belong to the filtered page? A view asks its own question through `viewPicks` (the same one
 * the list asks); labels and accounts ask theirs. All of them must hold.
 */
export function filterPicksEntry(filter: DashboardFilter, context: FilterContext): (tx: Transaction) => boolean {
  const asked: Array<(tx: Transaction) => boolean> = [];
  const settings = filter.viewId ? viewSettingsOf(context.view) : {};
  if (filter.viewId) asked.push(viewPicks(settings, context.accounts as ChartAccount[], (context.nodes || []) as DimensionNode[]));
  if (filter.labels) {
    const wanted = labelAsks(filter.labels);
    if (wanted.length) asked.push(tx => wanted.every(({ dimension, value }) => (tx.lines || []).some(line => {
      const dims = line.dimensions || {};
      return Object.entries(dims).some(([axis, v]) => (!dimension || axis === dimension)
        && (v === value || String(v).startsWith(`${value}/`) || String(v) === value.replace(/\*$/, '')));
    })));
  }
  if (filter.accountIds && filter.accountIds.length) {
    const ids = new Set(filter.accountIds);
    asked.push(tx => Boolean(tx.lines?.some(line => ids.has(line.accountId))));
  }
  return asked.length ? tx => asked.every(meets => meets(tx)) : () => true;
}

// ── which figure may be narrowed ───────────────────────────────────────────────────────────────────────────

/** The four big numbers, by the names the dashboard cards use. */
export type DashboardFigure = 'cash' | 'owedToYou' | 'youOwe' | 'profit';

/** What a figure can do with the filter that is on: follow it, or say it cannot. */
export type FigureAnswer = 'follows' | 'cannotNarrow';

export interface FilterShape {
  /** The filter is only the dates the page always had: every figure follows. */
  datesOnly: boolean;
  /** A view or account list is on: entries are picked by the accounts they touch. */
  accounts: boolean;
  /** Labels are on: only labelled entries. */
  labels: boolean;
  /** Anything that picks entries by something other than accounts or labels (type, status, amount, payee…). */
  entriesByOther: boolean;
}

/** What kind of question the filter asks, read from its own settings. */
export function filterShape(filter: DashboardFilter, view?: { filter?: ViewSettings }): FilterShape {
  const settings = (filter.viewId ? viewSettingsOf(view) : {}) as Record<string, unknown>;
  const set = (value: unknown) => (Array.isArray(value) ? value.length > 0 : value !== undefined && value !== null && value !== '' && value !== 'all');
  const accounts = ACCOUNT_KEYS.some(key => set(settings[key])) || Boolean(filter.accountIds && filter.accountIds.length);
  const entriesByOther = OTHER_KEYS.some(key => set(settings[key]));
  return {
    datesOnly: !filterNarrows(filter),
    accounts,
    labels: Boolean(filter.labels),
    entriesByOther,
  };
}

/**
 * The honest answer for one big number under the filter that is on — the table in docs/design/FILTERS.md.
 * Cash follows accounts and labels. Owed to you and you owe follow nothing but the dates: a balance is a
 * position at a date, not a total of entries. Profit follows accounts and labels. A filter that picks entries
 * by anything else (a type, a status, an amount, a payee) narrows no figure, because none of them is a total
 * of the entries it picks.
 */
export function figureAnswer(figure: DashboardFigure, shape: FilterShape): FigureAnswer {
  if (shape.datesOnly) return 'follows';
  if (shape.entriesByOther) return 'cannotNarrow';
  if (figure === 'profit' || figure === 'cash') return shape.accounts || shape.labels ? 'follows' : 'cannotNarrow';
  return 'cannotNarrow';
}

export interface FilteredFigures {
  /** The figures the page shows: the ones that follow the filter, narrowed; the rest, the whole books. */
  current: ReturnType<typeof dashboardFigures>;
  /** Which of the four big numbers follows the filter and which cannot narrow. */
  answers: Record<DashboardFigure, FigureAnswer>;
  /** Owed to you and you owe: as of the end date, and only ever the whole books (a filter cannot narrow them). */
  owedToYou: number;
  youOwe: number;
}

/**
 * The dashboard's figures under a filter. Everything here is computed with the same report helpers the
 * unfiltered dashboard uses (`dashboardFigures` → `computeProfitAndLoss` / `computeBalanceSheet`), from the
 * posted entries the filter keeps. The books' currency is the one the caller passes, never assumed.
 */
export function dashboardFilteredFigures(input: {
  filter: DashboardFilter;
  accounts: readonly ChartAccount[];
  transactions: readonly Transaction[];
  invoices: readonly Invoice[];
  bills: readonly Bill[];
  customers: ReadonlyArray<{ id: string; name: string }>;
  vendors: ReadonlyArray<{ id: string; name: string }>;
  nodes?: readonly DimensionNode[];
  view?: { filter?: ViewSettings };
  period: DashboardPeriod;
  currency: string;
}): FilteredFigures {
  const { filter, accounts, transactions, invoices, bills, nodes, view, period, currency } = input;
  const shape = filterShape(filter, view);
  const picks = filterPicksEntry(filter, { accounts, nodes, view });
  const inPeriod = (list: readonly Transaction[]) => list.filter(tx => isPostable(tx) && isTransactionInDateRange(tx, period.startDate, period.endDate));
  const figures = (list: readonly Transaction[]) => dashboardFigures(accounts as ChartAccount[], list as Transaction[], period, currency);
  const answers: Record<DashboardFigure, FigureAnswer> = {
    cash: figureAnswer('cash', shape), owedToYou: figureAnswer('owedToYou', shape),
    youOwe: figureAnswer('youOwe', shape), profit: figureAnswer('profit', shape),
  };
  const whole = figures(inPeriod(transactions));
  const filtered = figures(inPeriod(transactions.filter(picks)));
  // owed to you / you owe: only documents up to the end date, exactly as the unfiltered page reads them
  const upTo = <T extends { date?: string }>(list: readonly T[]) => list.filter(doc => !doc.date || doc.date.slice(0, 10) <= period.endDate);
  const owedToYou = partyStats(upTo(invoices) as Invoice[], [], 'customer', period.endDate, currency).outstandingCents;
  const youOwe = partyStats(upTo(bills) as Bill[], [], 'vendor', period.endDate, currency).outstandingCents;
  const current = {
    ...whole,
    cash: answers.cash === 'follows' ? filtered.cash : whole.cash,
    profit: answers.profit === 'follows' ? filtered.profit : whole.profit,
    revenue: answers.profit === 'follows' ? filtered.revenue : whole.revenue,
    expenses: answers.profit === 'follows' ? filtered.expenses : whole.expenses,
  };
  return { current, answers, owedToYou, youOwe };
}

/** The one-line summary the page shows under the date picker: "Showing: …". */
export function filterSummary(filter: DashboardFilter, names: { view?: string; labels?: string; accounts?: string[] }, period: DashboardPeriod): string {
  const parts: string[] = [];
  if (filter.range !== 'month' || filter.period) parts.push(`${period.startDate} – ${period.endDate}`);
  if (names.view) parts.push(names.view);
  if (filter.labels) parts.push(names.labels || filter.labels);
  if (names.accounts && names.accounts.length) parts.push(names.accounts.join(', '));
  return parts.join(' · ');
}

/** Today, in the same form the dashboard uses for its period picker. */
export const dashboardToday = () => getLocalDateISO();
