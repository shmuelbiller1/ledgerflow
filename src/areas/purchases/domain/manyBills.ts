import type { Bill, ChartAccount, DimensionDefinition, DimensionNode, Vendor } from '../../../types';
import { civilDateParts } from '../../../lib/calendarDate';
import { addCalendarDays, availableDocumentDefaults, documentDefaultsOf, fillLineDefaults, usualDueDaysForVendor, vendorHistoryDefaults } from '../../../lib/documentDefaults';
import { billsLikeNew } from '../../../lib/duplicateBills';
import { documentTotals, type TaxCode, type TaxRounding } from '../../../lib/taxCodes';
import { billToSave, copyBillLine } from './billEntry';

/** EASE P-8: many bills typed in rows, one line each. A row is an ordinary bill: it is saved as the bill window saves one. */
export interface BillRow {
  /** the bill's own id, and what makes the same row sent again the same save, never a second bill */
  id: string;
  operationId: string;
  vendorId: string;
  number: string;
  date: string;
  dueDate: string;
  /** a due date somebody typed no longer follows the vendor's usual days */
  dueTyped: boolean;
  accountId: string;
  /** an account somebody chose stays when the vendor is changed */
  accountPicked: boolean;
  taxCodeId: string;
  amountCents: number;
  description: string;
  dimensions?: Record<string, string>;
  /** what was sent when the answer never came: only exactly this may be sent again */
  sent?: { bill: Record<string, unknown>; postingDay: string };
  /** why it was not saved */
  problem?: string;
}

export interface BillRowBooks {
  vendors: readonly Vendor[];
  bills: Bill[];
  accounts: ChartAccount[];
  axes: DimensionDefinition[];
  nodes: DimensionNode[];
  taxCodes: readonly TaxCode[];
  rounding: TaxRounding;
  home: string;
}

export const MOST_ROWS = 50;
export const newOperation = () => crypto.randomUUID().replaceAll('-', '');

/** A new row: the day, vendor, account and tax of the row above it stand there already. */
export function nextRow(today: string, above?: BillRow): BillRow {
  return {
    id: newOperation(), operationId: newOperation(), number: '', amountCents: 0, description: '',
    vendorId: above?.vendorId ?? '', date: above?.date ?? today, dueDate: above?.dueDate ?? today, dueTyped: false,
    accountId: above?.accountId ?? '', accountPicked: false, taxCodeId: above?.taxCodeId ?? '',
    ...(above?.dimensions ? { dimensions: above.dimensions } : {}),
  };
}

/** Nothing of its own typed yet, only what came from the row above: it is left out when the rows are saved. */
export const isEmptyRow = (row: BillRow) => !row.amountCents && !row.number.trim() && !row.description.trim() && !row.sent;

const dueFor = (row: BillRow, bills: Bill[]) => {
  if (row.dueTyped || !civilDateParts(row.date)) return row.dueDate;
  return addCalendarDays(row.date, (row.vendorId ? usualDueDaysForVendor(bills, row.vendorId) : null) ?? 0);
};

/** The vendor was chosen: the account, labels, tax and days it usually gets, as in the bill window. */
export function withVendor(row: BillRow, vendorId: string, books: BillRowBooks): BillRow {
  const vendor = books.vendors.find(v => v.id === vendorId);
  const own = documentDefaultsOf(vendor);
  const past = vendorHistoryDefaults(books.bills, vendorId);
  const hints = availableDocumentDefaults({ ...past, ...own, dimensions: { ...past?.dimensions, ...own.dimensions } }, books.axes, books.nodes);
  const line = fillLineDefaults({ accountId: row.accountPicked ? row.accountId : '' }, hints, books.accounts) as { accountId: string; dimensions?: Record<string, string> };
  const { dimensions: _before, ...rest } = row;
  const next = { ...rest, vendorId, accountId: line.accountId, taxCodeId: books.taxCodes.some(c => c.id === own.taxCodeId) ? String(own.taxCodeId) : '', ...(line.dimensions ? { dimensions: line.dimensions } : {}) };
  return { ...next, dueDate: dueFor(next, books.bills) };
}
export const withDate = (row: BillRow, date: string, books: BillRowBooks): BillRow => ({ ...row, date, dueDate: dueFor({ ...row, date }, books.bills) });

export type RowProblem = 'vendor' | 'currency' | 'date' | 'account' | 'amount';
export function rowProblem(row: BillRow, books: BillRowBooks): RowProblem | null {
  const vendor = books.vendors.find(v => v.id === row.vendorId);
  if (!vendor) return 'vendor';
  // a bill in another currency needs its rate, which the bill window asks for
  if (vendor.currency && vendor.currency.toUpperCase() !== books.home.toUpperCase()) return 'currency';
  if (!civilDateParts(row.date) || !civilDateParts(row.dueDate)) return 'date';
  if (!books.accounts.some(a => a.id === row.accountId)) return 'account';
  return row.amountCents > 0 ? null : 'amount';
}

/** A bill of this vendor with the same amount and the same number or nearly the same day: in the books, or higher up in the list. */
export function looksLikeRow(row: BillRow, rows: readonly BillRow[], books: BillRowBooks): string | null {
  const above = rows.slice(0, rows.findIndex(r => r.id === row.id)).map(r => ({ id: r.id, vendorId: r.vendorId, number: r.number, date: r.date, amountCents: r.amountCents, currency: books.home, status: 'pending' }));
  const like = billsLikeNew([...books.bills.filter(b => b.id !== row.id), ...above], { vendorId: row.vendorId, number: row.number, date: row.date, amountCents: row.amountCents, currency: books.home }, books.home)[0];
  return like ? like.number || like.date || like.id : null;
}

/** The bill a row stands for; the amount is what the vendor wrote on it, tax included. */
export function billOfRow(row: BillRow, number: string, books: BillRowBooks): Partial<Bill> {
  const taxCode = books.taxCodes.find(c => c.id === row.taxCodeId) ?? null;
  return billToSave({
    bill: { number, vendorId: row.vendorId, vendorName: books.vendors.find(v => v.id === row.vendorId)?.name, date: row.date, dueDate: row.dueDate },
    lines: [copyBillLine({ amountCents: row.amountCents, accountId: row.accountId, description: row.description.trim(), ...(row.dimensions ? { dimensions: row.dimensions } : {}) })],
    decision: { status: 'pending', notTheirs: false, overLimit: false, deciding: false },
    currency: books.home, home: books.home, totals: documentTotals(row.amountCents, 0, taxCode, true, books.rounding), taxCode, pricesIncludeTax: true,
    customFields: {}, memo: '', labels: books.nodes,
  });
}
