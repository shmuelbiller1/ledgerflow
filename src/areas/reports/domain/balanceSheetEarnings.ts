/**
 * TB-6 (#2086): the earnings part of equity, as lines the balance sheet shows.
 *
 * The owner's complaint: "Net Income" on the balance sheet was the all-time profit, so last year's profit stayed in
 * that line for ever and the balance sheet disagreed with the profit and loss. Equity now says two things:
 *
 * - Retained Earnings: the profit of the years before the fiscal year on screen;
 * - Net Income: the profit of that fiscal year, which is the figure the profit and loss of that year shows.
 *
 * They add up to the all-time figure the report already had, so the sheet still balances. An answer that cannot tell
 * the two apart (cash basis, or a read of one day's entries) carries neither figure, and one line of all-time earnings
 * is shown as before — never a wrong split.
 */
import { addDaysYMD } from '../../../lib/calendarDate';

export interface BalanceSheetEarningsFigures {
  netIncome: number;
  /** TB-6: absent when the split is not known (cash basis, a one-day read) */
  retainedEarnings?: number;
  netIncomeThisYear?: number;
  /** the first day of the fiscal year the line was drawn at */
  fiscalYearStart?: string;
}

export interface BalanceSheetEarningsRow {
  key: 'retained' | 'this-year' | 'all-years';
  label: string;
  sub: string;
  amount: number;
  /** the same line on the comparison date (0 when there is no comparison) */
  prior: number;
  /** the entries behind the line: from `startDate` (none = from the books' beginning) through `endDate` */
  startDate?: string;
  endDate?: string;
}

export interface BalanceSheetEarningsLabels {
  /** the one line shown when the split is unknown, in the book's own business-type words */
  retainedEarningsLabel: string;
  retainedEarningsSub: string;
}

/** The rows equity shows for the earnings, biggest meaning first: earlier years, then this year. */
export function balanceSheetEarningsRows(args: {
  current: BalanceSheetEarningsFigures;
  prior: BalanceSheetEarningsFigures;
  labels: BalanceSheetEarningsLabels;
  words: (key: 'balanceSheetReport.retainedEarningsBeforeThisYear' | 'balanceSheetReport.retainedEarningsBeforeThisYearSub'
    | 'balanceSheetReport.netIncomeThisYear' | 'balanceSheetReport.netIncomeThisYearSub') => string;
  asOfDate: string;
  /** whether the comparison column is drawn: the split is shown only when both columns can tell the two years apart */
  comparative?: boolean;
}): BalanceSheetEarningsRow[] {
  const { current, prior, labels, words, asOfDate, comparative } = args;
  // The split is drawn only when both columns know it. A comparison that carries one all-time figure and no split
  // (an older answer, or a year the server opening hides) would otherwise show zero behind each line, which reads as
  // "no profit last time" — so one line of all-time earnings is shown, as before.
  const split = current.retainedEarnings !== undefined && current.netIncomeThisYear !== undefined
    && (!comparative || (prior.retainedEarnings !== undefined && prior.netIncomeThisYear !== undefined));
  if (!split) {
    return [{
      key: 'all-years',
      label: labels.retainedEarningsLabel,
      sub: labels.retainedEarningsSub,
      amount: current.netIncome,
      prior: prior.netIncome,
      startDate: undefined,
      endDate: asOfDate,
    }];
  }
  const fiscalYearStart = current.fiscalYearStart;
  return [
    {
      key: 'retained',
      label: words('balanceSheetReport.retainedEarningsBeforeThisYear'),
      sub: words('balanceSheetReport.retainedEarningsBeforeThisYearSub'),
      amount: current.retainedEarnings || 0,
      prior: prior.retainedEarnings || 0,
      startDate: undefined,
      endDate: fiscalYearStart ? addDaysYMD(fiscalYearStart, -1) : undefined,
    },
    {
      key: 'this-year',
      label: words('balanceSheetReport.netIncomeThisYear'),
      sub: words('balanceSheetReport.netIncomeThisYearSub'),
      amount: current.netIncomeThisYear || 0,
      prior: prior.netIncomeThisYear || 0,
      startDate: fiscalYearStart,
      endDate: asOfDate,
    },
  ];
}

/** What the equity subtotal carries beside the equity accounts: the one line, or both of the split. */
export function balanceSheetEarningsTotal(figures: BalanceSheetEarningsFigures): number {
  return figures.retainedEarnings !== undefined && figures.netIncomeThisYear !== undefined
    ? (figures.retainedEarnings || 0) + (figures.netIncomeThisYear || 0)
    : figures.netIncome;
}
