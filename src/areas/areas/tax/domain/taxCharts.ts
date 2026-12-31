/**
 * D-38: charts for tax — VAT to pay by period, sales tax by state, withholding by month. Each builder only
 * regroups figures the tax screens already calculate (the return's box 5, the sales-tax-by-place rows, the
 * vendor withholding report); nothing here works out tax.
 */
import { buildTaxReturn, type TaxableDocument, type TaxClaimable } from '../../../lib/taxReturnDocs';
import type { SalesTaxPlaceRow } from './tax/salesTaxByPlace';
import { validWithholdingMonth, vendorWithholdingReport } from '../../../lib/vendorWithholdingReport';
import type { Payment } from '../../../types';

export interface TaxChartRow { id: string; label: string; [key: string]: string | number }

/** The most months a chart draws; a longer period shows its latest months. */
export const TAX_CHART_MAX_MONTHS = 24;

const MONTH = /^(\d{4})-(\d{2})$/;

const DAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

function lastDay(month: string): string {
  const [, y, m] = MONTH.exec(month) as RegExpExecArray;
  const year = Number(y);
  const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  const days = Number(m) === 2 && leap ? 29 : DAYS[Number(m) - 1];
  return `${month}-${days}`;
}

/** A month counted from year 0 (`year * 12 + month - 1`), and back to `YYYY-MM` with a four-digit year. */
const monthIndex = (month: string) => {
  const [, y, m] = MONTH.exec(month) as RegExpExecArray;
  return Number(y) * 12 + Number(m) - 1;
};
const monthOf = (index: number) => `${String(Math.floor(index / 12)).padStart(4, '0')}-${String((index % 12) + 1).padStart(2, '0')}`;

/**
 * The calendar months a period touches, each clipped to the period, the latest `max` of them. Counted by month
 * index and stopped at the period's own last month, so a year like 0001 keeps four digits and December 9999 does not
 * step into a year 10000 (CodeRabbit on #1170).
 */
export function periodMonths(startDate: string, endDate: string, max = TAX_CHART_MAX_MONTHS): Array<{ month: string; start: string; end: string }> {
  if (!/^\d{4}-(0[1-9]|1[0-2])-\d{2}$/.test(startDate) || !/^\d{4}-(0[1-9]|1[0-2])-\d{2}$/.test(endDate) || startDate > endDate || max < 1) return [];
  const last = monthIndex(endDate.slice(0, 7));
  const months: Array<{ month: string; start: string; end: string }> = [];
  for (let index = Math.max(monthIndex(startDate.slice(0, 7)), last - max + 1); index <= last; index++) {
    const month = monthOf(index);
    const first = `${month}-01`, lastOfMonth = lastDay(month);
    months.push({ month, start: first < startDate ? startDate : first, end: lastOfMonth > endDate ? endDate : lastOfMonth });
  }
  return months;
}

export interface VatDocuments { invoices: TaxableDocument[]; bills: TaxableDocument[]; creditNotes?: TaxableDocument[]; vendorCredits?: TaxableDocument[] }

/** Box 5 of the return ("Net tax to pay", negative to reclaim) for each month of the period, in the book's currency. */
export function vatToPayByMonth(documents: VatDocuments, startDate: string, endDate: string, baseCurrency: string, claimable: TaxClaimable): TaxChartRow[] {
  return periodMonths(startDate, endDate).map(({ month, start, end }) => {
    const taxReturn = buildTaxReturn({ ...documents, startDate: start, endDate: end, baseCurrency, claimable });
    return { id: month, label: month, net: taxReturn.boxes.find(box => box.key === '5')?.cents ?? 0 };
  });
}

/**
 * Tax collected per state (per country when a place has no state), adding up the counties and cities under it.
 * The rows are already in the book's currency. Largest first; ties by name.
 */
export function salesTaxByState(rows: Array<Pick<SalesTaxPlaceRow, 'country' | 'state' | 'taxCollectedCents'>>, noStateName: (country: string) => string): TaxChartRow[] {
  const states = new Map<string, TaxChartRow & { tax: number }>();
  for (const row of rows) {
    const id = JSON.stringify([row.country, row.state]);
    const entry = states.get(id) || { id, label: row.state ? (row.country ? `${row.state}, ${row.country}` : row.state) : noStateName(row.country), tax: 0 };
    entry.tax += row.taxCollectedCents;
    states.set(id, entry);
  }
  return [...states.values()].sort((a, b) => b.tax - a.tax || a.label.localeCompare(b.label));
}

export interface WithholdingByMonth { rows: TaxChartRow[]; incomplete: boolean }

/**
 * The tax withheld from vendor payments in each of the `months` months up to `endMonth`. Withholding is kept only
 * on payments in the book's currency (the withholding report refuses it on others), so each month adds up in one
 * currency. When the report cannot read some payment, `incomplete` says so and that payment is not drawn.
 */
export function withholdingByMonth(payments: Payment[], workspaceId: string, endMonth: string, baseCurrency: string, months = 12): WithholdingByMonth {
  if (!validWithholdingMonth(endMonth) || months < 1) return { rows: [], incomplete: false };
  const endIndex = monthIndex(endMonth);
  const rows: TaxChartRow[] = [];
  let incomplete = false;
  for (let index = endIndex - months + 1; index <= endIndex; index++) {
    const month = monthOf(index);
    // a window near the start of the supported calendar (e.g. ending 1900-01) leaves out the months before it,
    // rather than asking the report for a month it refuses (CodeRabbit on #1170)
    if (!validWithholdingMonth(month)) continue;
    const report = vendorWithholdingReport(payments, workspaceId, month, baseCurrency);
    if (report.problems.length) incomplete = true;
    rows.push({ id: month, label: month, withheld: report.rows.filter(row => row.currency === baseCurrency).reduce((sum, row) => sum + row.withheldCents, 0) });
  }
  return { rows, incomplete };
}
