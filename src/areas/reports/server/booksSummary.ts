/**
 * "How are my books?" in one answer for a connected app: the money there is, what is owed both ways, the profit so far and
 * what is left before the last month can be closed. Every figure is taken from the report that a person opens for it, so
 * they cannot differ, and an app that may not read one of them gets none of this either.
 */
import { holdsMoney } from '../../../lib/accountUtils';
import type { ChartAccount } from '../../../types';

export const BOOKS_SUMMARY = 'books-summary';

type Row = { id: string; depth?: number; cells: Record<string, unknown> };
export type SummaryReport = { rows: Row[]; metadata: Record<string, unknown>; scope: { period: { startDate?: string; endDate?: string } } };
type Read = (report: string, params: Record<string, string>) => Promise<SummaryReport>;

const cents = (report: SummaryReport, key: string): number => Number(report.metadata[key]) || 0;

const owed = (aging: SummaryReport) => ({
  totalCents: cents(aging, 'totalCents'),
  lateCents: ['d1_30Cents', 'd31_60Cents', 'd61_90Cents', 'd90PlusCents'].reduce((sum, key) => sum + cents(aging, key), 0),
  parties: cents(aging, 'partyCount'),
});

const profit = (report: SummaryReport) => ({
  from: report.scope.period.startDate, to: report.scope.period.endDate, incomeCents: cents(report, 'incomeTotalCents'),
  costsCents: cents(report, 'cogsTotalCents') + cents(report, 'expenseTotalCents'), netCents: cents(report, 'netIncomeCents'),
});

export async function booksSummary(read: Read, accounts: ReadonlyArray<ChartAccount>, today: string) {
  const money = new Map(accounts.filter(holdsMoney).map(account => [`acc:${account.id}`, account.id]));
  const [balances, receivables, payables, month, year, closing] = await Promise.all([
    read('balance-sheet', { endDate: today }), read('ar-aging-summary', { asOfDate: today }), read('ap-aging-summary', { asOfDate: today }),
    read('profit-and-loss', { period: 'this_month' }), read('profit-and-loss', { period: 'year_to_date' }), read('month-end-checklist', {}),
  ]);
  const cash = balances.rows.filter(row => money.has(row.id)).map(row => ({ accountId: money.get(row.id), name: row.cells.account, balanceCents: Number(row.cells.balanceCents) || 0 }));
  const left = new Set(closing.metadata.stepsLeft as string[]);
  return {
    reportId: BOOKS_SUMMARY, title: 'How the books are', asOfDate: today,
    cash: { totalCents: cash.reduce((sum, account) => sum + account.balanceCents, 0), accounts: cash },
    customersOwe: owed(receivables), owedToVendors: owed(payables),
    profitThisMonth: profit(month), profitThisYear: profit(year),
    lastMonth: {
      month: closing.metadata.month, is: closing.metadata.monthIs, readyToClose: closing.metadata.readyToClose,
      stepsLeft: closing.rows.filter(row => !row.depth && left.has(row.id)).map(row => ({ step: row.cells.item, state: row.cells.state, count: row.cells.count })),
    },
    more: 'The figures are those of balance-sheet, ar-aging-summary, ap-aging-summary, profit-and-loss and month-end-checklist: read one of them for the rows behind a figure.',
  };
}
