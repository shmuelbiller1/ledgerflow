/**
 * D-53: the P&L trend chart on the P&L page — income, costs and net profit month by month for the twelve
 * months that end with the report's end date, and the month brush that sets the report's dates.
 *
 * The figures are the P&L's own month columns (`useStatementColumns`, the server's answer per month, the same
 * as "Columns: months" on the page): this file only picks the periods and reshapes the answer for the chart,
 * it never adds up entries itself.
 */
import type { ServerPLData } from '../hooks/useFinancialReporting';
import { addToDateISO, monthBoundsISO } from './calendarDate';
import { splitReportPeriods, type ReportColumn, type ReportPeriod } from './reportColumns';

export const PL_TREND_MONTHS = 12;

/**
 * The calendar months of the trend: `months` months ending with the month of `endDate`. The last month stops
 * at `endDate` (a report to 15 March shows 1–15 March, as the report does); the first starts on the 1st.
 */
export function plTrendPeriods(endDate: string, months = PL_TREND_MONTHS): ReportPeriod[] {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(endDate) || !Number.isInteger(months) || months < 1) return [];
  const firstOfEndMonth = monthBoundsISO(endDate).start;
  const start = addToDateISO(firstOfEndMonth, { months: -(months - 1) });
  return splitReportPeriods(start, endDate, 'months');
}

/** One month on the chart, in the books' minor units (cents, agorot, yen, fils). */
export interface PlTrendRow {
  id: string;
  label: string;
  startDate: string;
  endDate: string;
  /** income for the month */
  income: number;
  /** cost of goods sold plus expenses */
  costs: number;
  /** income − costs, as the P&L reports it */
  net: number;
  [key: string]: string | number;
}

const isPl = (data: unknown): data is ServerPLData =>
  Boolean(data && typeof data === 'object' && 'income' in data && 'cogs' in data && 'expense' in data);

/** The chart rows from the P&L month columns; a column that is not a P&L answer is left out. */
export function plTrendRows(columns: ReportColumn[]): PlTrendRow[] {
  return columns.flatMap(column => {
    const data = column.data;
    if (!isPl(data)) return [];
    const income = Number(data.income.total) || 0;
    const costs = (Number(data.cogs.total) || 0) + (Number(data.expense.total) || 0);
    return [{
      id: column.period.id,
      label: column.period.label,
      startDate: column.period.startDate,
      endDate: column.period.endDate,
      income,
      costs,
      net: Number.isFinite(Number(data.netIncome)) ? Number(data.netIncome) : income - costs,
    }];
  });
}

/** The report dates for brushed months `[from, to]` (indexes into the rows): first month's start, last month's end. */
export function plTrendSelection(rows: Array<Pick<PlTrendRow, 'startDate' | 'endDate'>>, [from, to]: [number, number]): { start: string; end: string } | null {
  if (!rows.length) return null;
  const last = rows.length - 1;
  const a = Math.max(0, Math.min(last, Math.trunc(Math.min(from, to))));
  const b = Math.max(0, Math.min(last, Math.trunc(Math.max(from, to))));
  return { start: rows[a].startDate, end: rows[b].endDate };
}

/**
 * The end date the trend is drawn to. Brushing moves the report's dates inside the twelve months on screen;
 * the months must not slide under the reader's pointer, so the window stays where it is while the report's
 * end date is inside it, and moves to the report's end date only when that leaves it.
 */
export function plTrendAnchor(previousAnchor: string | undefined, endDate: string, months = PL_TREND_MONTHS): string {
  if (!previousAnchor) return endDate;
  const window = plTrendPeriods(previousAnchor, months);
  return window.length && endDate >= window[0].startDate && endDate <= previousAnchor ? previousAnchor : endDate;
}
