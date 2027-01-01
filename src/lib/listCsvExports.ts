/**
 * J-15: "Export CSV" on the customers, vendors, items, invoices and bills lists writes exactly what the
 * list shows — the rows left by the current search/filter, in the current sort order (the grid passes
 * them in), and only the columns the reader has not hidden with the column chooser.
 *
 * Each export column names the chooser column it belongs to (`column`, the index in the list's
 * `columnNames`, the selection column included). When that chooser column is hidden, the export
 * column is dropped too. A column without an index is always written. A currency column is tied to
 * the amount column it describes, so a file never carries an amount without its currency.
 *
 * Money is written with the decimals of its own currency (JPY whole yen, KWD three decimals) by the
 * shared writers in `csvExport.ts`; the shared `toCsv` neutralises formula-looking text
 * (`sanitizeCsvCell`). Nothing here calculates a balance: the figures are the ones the screen shows.
 */
import type { Bill, Customer, InventoryItem, Invoice, Vendor } from '../types';
import { calculateAmountDue } from './documentMath';
import { stateWord } from './stateWord';
import { csvMoneyForBook, csvMoneyIn, type CsvValue } from './csvExport';

export interface ListExportConfig<TData> {
  filename: string;
  headers: string[];
  mapRow: (row: TData) => CsvValue[];
  /**
   * Parallel to `headers`: the list column (index in the grid's `columnNames`) each export column
   * belongs to. `null`/missing = always exported. Without `columns` every header is exported.
   */
  columns?: ReadonlyArray<number | null>;
  label?: string;
}

/** The headers and rows the export writes for these rows, with the hidden list columns left out. */
export function listExportTable<TData>(
  config: Pick<ListExportConfig<TData>, 'headers' | 'mapRow' | 'columns'>,
  rows: readonly TData[],
  hiddenColumns: readonly number[] = [],
): { headers: string[]; rows: CsvValue[][] } {
  const hidden = new Set(hiddenColumns);
  const keep = config.headers.map((_, index) => {
    const column = config.columns?.[index];
    return column === null || column === undefined || !hidden.has(column);
  });
  const pick = <T,>(cells: readonly T[]): T[] => cells.filter((_, index) => keep[index]);
  return { headers: pick(config.headers), rows: rows.map(row => pick(config.mapRow(row))) };
}

// ----- the five lists -----
// Column indexes match each screen's `columnNames` (Sales.tsx, Purchases.tsx, Inventory.tsx).

/**
 * Invoices list: Selection(0) Number(1) Customer(2) Date(3) Due(4) Amount(5) State(6) Actions(7).
 * Each invoice's money is in its own currency (`homeCurrency` only when the invoice has none).
 */
export function invoiceListExport(homeCurrency: string, label?: string): ListExportConfig<Invoice> {
  return {
    filename: 'invoices.csv',
    label,
    headers: ['Number', 'Customer', 'Date', 'Due Date', 'Status', 'Currency', 'Amount', 'Still Due'],
    columns: [1, 2, 3, 4, 6, 5, 5, 5],
    mapRow: inv => {
      const cur = inv.currency || homeCurrency;
      const money = csvMoneyIn(cur);
      return [inv.number || '', inv.customerName || '', inv.date || '', inv.dueDate || '', stateWord(inv.status), cur, money(inv.amountCents || 0), money(calculateAmountDue(inv))];
    },
  };
}

/** Bills list: Selection(0) Vendor(1) Bill #(2) Date(3) Due Date(4) Status(5) Amount(6) Actions(7). */
export function billListExport(homeCurrency: string, label?: string): ListExportConfig<Bill> {
  return {
    filename: 'bills_export.csv',
    label,
    headers: ['Vendor Name', 'Bill Number', 'Date', 'Due Date', 'Status', 'Amount', 'Amount Due', 'Currency'],
    columns: [1, 2, 3, 4, 5, 6, 6, 6],
    mapRow: b => {
      const cur = b.currency || homeCurrency;
      const money = csvMoneyIn(cur);
      return [b.vendorName || 'Unknown Vendor', b.number || b.id, b.date || '', b.dueDate || '', stateWord(b.status || 'unpaid'), money(b.amountCents || 0), money(calculateAmountDue(b)), cur];
    },
  };
}

/**
 * Customers list: Customer Profile(0) Contact(1, email and phone) Net Receivable(2) Actions(3).
 * The receivable is the books'-currency figure the list shows (`computeCustomerBalanceSummary` in
 * `homeCurrency`), so it is written with that currency's decimals and the currency beside it.
 */
export function customerListExport(
  balances: Readonly<Record<string, number>>,
  homeCurrency: string,
  label?: string,
): ListExportConfig<Customer> {
  const money = csvMoneyForBook(homeCurrency);
  return {
    filename: 'customers.csv',
    label,
    headers: ['Customer', 'Email', 'Phone', 'Net Receivable', 'Currency'],
    columns: [0, 1, 1, 2, 2],
    mapRow: c => [c.name, c.email || '', c.phone || '', money(balances[c.id] ?? 0), homeCurrency],
  };
}

/** The balance is the one the list shows (`useVendorBalances`), not the one stored on the vendor. Vendors list: Vendor Name(0) Category(1) Email(2) Phone(3) Outstanding balance(4) [Actions(5)]. */
export function vendorListExport(balances: Readonly<Record<string, number>>, homeCurrency: string, label?: string): ListExportConfig<Vendor> {
  const money = csvMoneyForBook(homeCurrency);
  return {
    filename: 'vendors.csv',
    label,
    headers: ['Vendor', 'Category', 'Email', 'Phone', 'Outstanding Balance', 'Currency'],
    columns: [0, 1, 2, 3, 4, 4],
    mapRow: v => [v.name, v.category || 'Standard', v.email || '', v.phone || '', money(balances[v.id] ?? 0), homeCurrency],
  };
}

/**
 * Items list: Item / SKU(0) Category(1) Stock Level(2) Unit Cost(3) Unit Price(4) Actions(5).
 * The headers are the item import's own (J-1 round trip), so the file goes straight back in; item
 * prices are in the books' currency.
 */
export function itemListExport(baseCurrency: string, label?: string): ListExportConfig<InventoryItem> {
  const money = csvMoneyForBook(baseCurrency);
  return {
    filename: 'items.csv',
    label,
    headers: ['Name', 'SKU', 'Category', 'Quantity on hand', 'Cost', 'Sale price', 'Unit', 'Reorder point', 'Description'],
    columns: [0, 0, 1, 2, 3, 4, 2, 2, 0],
    mapRow: item => [
      item.name,
      item.sku || '',
      item.category || '',
      String(item.quantityAtHand ?? 0),
      money(item.unitCostCents || 0),
      money(item.unitPriceCents || 0),
      item.measurementUnit || '',
      String(item.reorderPoint ?? 0),
      item.description || '',
    ],
  };
}
