/**
 * D-56: the label breakdown chart, linked to the P&L — net income (with its income and costs) for each value of
 * a label (Property, Project, Location…), from the server's Profit by label answer, and for each value a link that
 * opens the P&L for the same period filtered to that value (the P&L's own AU-2 label filter).
 *
 * Read-only reshaping: the figures are the report's columns as the server sent them.
 */
import { UNASSIGNED } from '../server/reports/byLabel';
import { reportStateToParams } from './reportPermalink';
import { formatLabelExpression, singleLabelExpression } from './labelExpression';
import { filterOfText } from './labelFilterRows';
import type { ReportLabelFilterValue } from './reportLabelScope';

export interface LabelColumnFigures { value: string; income: number; cogs: number; expense: number; netIncome: number }

export interface LabelBreakdownRow {
  id: string;
  label: string;
  /** the label value the lines carry; '' for the lines without one */
  value: string;
  income: number;
  /** cost of goods sold plus expenses */
  costs: number;
  net: number;
  [key: string]: string | number;
}

/**
 * One chart row per value, in the report's order (the lines without a value last, as the report puts them).
 *
 * `matchKey` is the key the P&L's label filter compares values by (`lineHasLabel`: the stable node id, NFC, any
 * case). Columns the server kept apart but the filter treats as one value ("Haifa" and "haifa", or a node's name and
 * its alias) become one row with their figures added, named after the first, so each bar shows what its link opens.
 * Codex/CodeRabbit on #1170.
 */
export function labelBreakdownRows(
  columns: LabelColumnFigures[],
  valueName: (value: string) => string,
  unassignedName: string,
  matchKey: (value: string) => string = value => value,
): LabelBreakdownRow[] {
  const rows: LabelBreakdownRow[] = [];
  const byKey = new Map<string, LabelBreakdownRow>();
  for (const column of columns) {
    const unassigned = column.value === UNASSIGNED;
    const key = unassigned ? '__unassigned__' : `value:${matchKey(column.value)}`;
    const seen = byKey.get(key);
    if (seen) {
      seen.income += column.income;
      seen.costs += column.cogs + column.expense;
      seen.net += column.netIncome;
      continue;
    }
    const row: LabelBreakdownRow = {
      id: unassigned ? '__unassigned__' : `value:${column.value}`,
      label: unassigned ? unassignedName : valueName(column.value),
      value: unassigned ? '' : column.value,
      income: column.income,
      costs: column.cogs + column.expense,
      net: column.netIncome,
    };
    byKey.set(key, row);
    rows.push(row);
  }
  return rows;
}

/** URL keys the P&L reads its label filter from when it opens (`plLabelFilterFromParams`). */
export const PL_LABEL_PARAM = 'plLabel';
export const PL_LABEL_VALUE_PARAM = 'plLabelValue';
/** several labels, or a value with what is under it, in the reports' text form (labelExpression.ts) */
export const PL_LABELS_PARAM = 'plLabels';

/** The address of the P&L for `startDate`–`endDate`, filtered to one value of a label. */
export function plLabelLink(filter: { dimensionId: string; value: string }, startDate: string, endDate: string): string {
  const params = reportStateToParams({ report: 'pnl', year: Number(endDate.slice(0, 4)), timeframe: 'month', quarter: 0, month: Number(endDate.slice(5, 7)) - 1, compare: 'none', startDate, endDate });
  params.set(PL_LABEL_PARAM, filter.dimensionId);
  params.set(PL_LABEL_VALUE_PARAM, filter.value);
  return `?${params.toString()}#reports`;
}

/**
 * The same address with the P&L's label filter as it is now: both keys set, or both removed when no filter applies.
 * Every other parameter (the report, its dates) is kept. Codex on #1170: a link's filter must not outlive the filter.
 */
export function withPlLabelParams(params: URLSearchParams, filter: ReportLabelFilterValue | null): URLSearchParams {
  const next = new URLSearchParams(params);
  next.delete(PL_LABELS_PARAM);
  if (filter?.and?.length || filter?.beneath) {
    next.delete(PL_LABEL_PARAM);
    next.delete(PL_LABEL_VALUE_PARAM);
    next.set(PL_LABELS_PARAM, formatLabelExpression(singleLabelExpression(filter)!));
  } else if (filter) {
    next.set(PL_LABEL_PARAM, filter.dimensionId);
    next.set(PL_LABEL_VALUE_PARAM, filter.value);
  } else {
    next.delete(PL_LABEL_PARAM);
    next.delete(PL_LABEL_VALUE_PARAM);
  }
  return next;
}

/** The label filter a link asked the P&L for, or null (only on a P&L link, and only with both parts). */
/**
 * The P&L label selector's kinds beside the four built in: the workspace's own label kinds (Property, Region…) and a
 * linked kind that is neither, so the selector always names the filter that is applied (Codex on #1170: a Property
 * link showed "All").
 */
export function plExtraLabelKinds(workspaceDimensions: ReadonlyArray<{ id?: string; name?: string; isWorld?: boolean }> | null | undefined, inUse: readonly string[]): Array<{ id: string; name: string }> {
  const builtIn = new Set(['location', 'class', 'project', 'department']);
  const kinds = (workspaceDimensions || [])
    .filter((dimension): dimension is { id: string; name?: string } => Boolean(dimension && typeof dimension.id === 'string' && dimension.id && !builtIn.has(dimension.id) && !dimension.isWorld))
    .map(dimension => ({ id: dimension.id, name: dimension.name || dimension.id }));
  for (const id of inUse) if (id && !builtIn.has(id) && !kinds.some(kind => kind.id === id)) kinds.push({ id, name: id });
  return kinds;
}

export function plLabelFilterFromParams(params: URLSearchParams): ReportLabelFilterValue | null {
  if (params.get('report') !== 'pnl') return null;
  const several = filterOfText(params.get(PL_LABELS_PARAM));
  if (several) return several;
  const dimensionId = (params.get(PL_LABEL_PARAM) || '').trim();
  const value = (params.get(PL_LABEL_VALUE_PARAM) || '').trim();
  return dimensionId && value ? { dimensionId, value } : null;
}

/** Whether a P&L link names labels this screen's filter cannot show (one left out, or several values of one): it says so. */
export function plLinkedLabelsUnread(params: URLSearchParams): boolean {
  return params.get('report') === 'pnl' && Boolean(params.get(PL_LABELS_PARAM)?.trim()) && !plLabelFilterFromParams(params);
}

/** Writes the P&L's label filter into the address (or removes it), keeping every other parameter. */
export function replacePlLabelParams(filter: ReportLabelFilterValue | null): void {
  if (typeof window === 'undefined') return;
  const url = new URL(window.location.href);
  const query = withPlLabelParams(url.searchParams, filter).toString();
  const next = `${url.pathname}${query ? `?${query}` : ''}${url.hash}`;
  if (next !== `${url.pathname}${url.search}${url.hash}`) window.history.replaceState(window.history.state, '', next);
}
