/**
 * J-15: "Export CSV" on the customers, vendors, items, invoices and bills lists writes exactly the rows
 * and columns the list shows — the current filter and sort, hidden columns left out — with amounts in
 * their currency's decimals and formula-looking text neutralised by the shared `sanitizeCsvCell`.
 *
 * Hand-worked figures (minor units → the decimal text a spreadsheet receives):
 *   USD invoice  amount 123,456¢, paid 23,456¢           → Amount 1234.56,  Still due 1000.00
 *   JPY invoice  amount ¥98,765, paid ¥8,765             → Amount 98765,    Still due 90000   (no decimals)
 *   KWD invoice  amount 12,345 fils, deposit 2,000 fils  → Amount 12.345,   Still due 10.345  (three decimals)
 *   KWD bill     amount 1,000,001 fils, paid 1 fil       → Amount 1000.001, Amount due 1000.000
 *   JPY customer receivable ¥1,500,000                   → 1500000
 *   KWD vendor balance −4,500 fils (a debit balance)     → -4.500
 *   JPY item cost ¥1,200, price ¥1,980                   → 1200, 1980
 *   KWD item cost 750 fils, price 1,250 fils             → 0.750, 1.250
 */
import './helpers/dom';
import { afterEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ColumnDef } from '@tanstack/react-table';
import { parseCsv } from '../lib/csv';
import { csvMoneyForCurrency, toCsv } from '../lib/csvExport';
import {
  billListExport,
  customerListExport,
  invoiceListExport,
  itemListExport,
  listExportTable,
  vendorListExport,
} from '../lib/listCsvExports';
import { TanStackDataGrid } from '../components/ui/TanStackDataGrid';
import type { Bill, Customer, InventoryItem, Invoice, Vendor } from '../types';

const invoice = (over: Partial<Invoice>): Invoice => ({
  id: 'i', workspaceId: 'w', number: 'INV-1', customerId: 'c', customerName: 'Acme', date: '2026-11-01',
  dueDate: '2026-12-01', status: 'sent', amountCents: 0, ...over,
}) as Invoice;
const bill = (over: Partial<Bill>): Bill => ({
  id: 'b', workspaceId: 'w', number: 'B-1', vendorId: 'v', vendorName: 'Supplier', date: '2026-11-02',
  dueDate: '2026-12-02', status: 'unpaid', amountCents: 0, ...over,
}) as Bill;

describe('J-15 each list writes its money in the currency’s own decimals', () => {
  test('invoices: each row in its own currency — USD two decimals, JPY none, KWD three', () => {
    const config = invoiceListExport('USD');
    const table = listExportTable(config, [
      invoice({ id: '1', number: 'INV-1', currency: 'USD', amountCents: 123456, amountPaidCents: 23456 }),
      invoice({ id: '2', number: 'INV-2', currency: 'JPY', amountCents: 98765, amountPaidCents: 8765 }),
      invoice({ id: '3', number: 'INV-3', currency: 'KWD', amountCents: 12345, depositCents: 2000 }),
    ]);
    assert.deepEqual(table.headers, ['Number', 'Customer', 'Date', 'Due Date', 'Status', 'Currency', 'Amount', 'Still Due']);
    assert.deepEqual(table.rows.map(r => r.slice(5)), [
      ['USD', '1234.56', '1000.00'],
      ['JPY', '98765', '90000'],
      ['KWD', '12.345', '10.345'],
    ]);
  });

  test('invoices: a row without its own currency is written in the books’ currency, never a guessed USD', () => {
    const table = listExportTable(invoiceListExport('JPY'), [invoice({ amountCents: 5000 })]);
    assert.deepEqual(table.rows[0].slice(5), ['JPY', '5000', '5000']);
  });

  test('bills: KWD to the fil, with the currency beside the amounts', () => {
    const table = listExportTable(billListExport('USD'), [
      bill({ currency: 'KWD', amountCents: 1000001, amountPaidCents: 1 }),
    ]);
    assert.deepEqual(table.headers, ['Vendor Name', 'Bill Number', 'Date', 'Due Date', 'Status', 'Amount', 'Amount Due', 'Currency']);
    assert.deepEqual(table.rows[0], ['Supplier', 'B-1', '2026-11-02', '2026-12-02', 'unpaid', '1000.001', '1000.000', 'KWD']);
  });

  test('customers: the receivable in the books’ currency (yen, whole) — before J-15 it was written as 15000.00', () => {
    const customers = [{ id: 'c1', name: 'ヤマダ商事', email: 'a@yamada.example', phone: '03-1234-5678' }] as Customer[];
    const table = listExportTable(customerListExport({ c1: 1500000 }, 'JPY'), customers);
    assert.deepEqual(table.headers, ['Customer', 'Email', 'Phone', 'Net Receivable', 'Currency']);
    assert.deepEqual(table.rows[0], ['ヤマダ商事', 'a@yamada.example', '03-1234-5678', '1500000', 'JPY']);
  });

  test('customers: a customer with no open invoices exports a zero in the books’ decimals', () => {
    const table = listExportTable(customerListExport({}, 'KWD'), [{ id: 'c2', name: 'Gulf Co' } as Customer]);
    assert.deepEqual(table.rows[0].slice(3), ['0.000', 'KWD']);
  });

  test('vendors: a negative KWD balance keeps its sign and three decimals', () => {
    const table = listExportTable(vendorListExport({ v1: -4500 }, 'KWD'), [{ id: 'v1', name: 'ספק בע"מ', balanceCents: 999 } as Vendor]);
    assert.deepEqual(table.headers, ['Vendor', 'Category', 'Email', 'Phone', 'Outstanding Balance', 'Currency']);
    assert.deepEqual(table.rows[0], ['ספק בע"מ', 'Standard', '', '', '-4.500', 'KWD']);
  });

  test('items: cost and price in the books’ decimals, headers the item import accepts', () => {
    const item = (over: Partial<InventoryItem>) => ({ id: 'x', name: 'Tea', sku: 'T-1', quantityAtHand: 12, reorderPoint: 3, ...over }) as InventoryItem;
    const yen = listExportTable(itemListExport('JPY'), [item({ unitCostCents: 1200, unitPriceCents: 1980 })]);
    assert.deepEqual(yen.headers, ['Name', 'SKU', 'Category', 'Quantity on hand', 'Cost', 'Sale price', 'Unit', 'Reorder point', 'Description']);
    assert.deepEqual(yen.rows[0].slice(3, 6), ['12', '1200', '1980']);
    const dinar = listExportTable(itemListExport('KWD'), [item({ unitCostCents: 750, unitPriceCents: 1250 })]);
    assert.deepEqual(dinar.rows[0].slice(4, 6), ['0.750', '1.250']);
  });
});

describe('J-15 hidden list columns are left out of the file', () => {
  test('hiding the invoices list’s Amount column drops Currency, Amount and Still Due together', () => {
    const table = listExportTable(invoiceListExport('USD'), [invoice({ currency: 'USD', amountCents: 100 })], [5]);
    assert.deepEqual(table.headers, ['Number', 'Customer', 'Date', 'Due Date', 'Status']);
    assert.equal(table.rows[0].length, 5);
  });

  test('hiding the customers list’s Contact column drops both Email and Phone', () => {
    const table = listExportTable(customerListExport({ c: 250 }, 'USD'), [{ id: 'c', name: 'A', email: 'e', phone: 'p' } as Customer], [1]);
    assert.deepEqual(table.headers, ['Customer', 'Net Receivable', 'Currency']);
    assert.deepEqual(table.rows[0], ['A', '2.50', 'USD']);
  });

  test('every export column of the five lists points at a real list column (no orphan index)', () => {
    const listWidths: Record<string, number> = { invoices: 8, bills: 8, customers: 4, vendors: 6, items: 6 };
    const configs = {
      invoices: invoiceListExport('USD'), bills: billListExport('USD'), customers: customerListExport({}, 'USD'),
      vendors: vendorListExport({}, 'USD'), items: itemListExport('USD'),
    };
    for (const [name, config] of Object.entries(configs)) {
      assert.equal(config.columns?.length, config.headers.length, `${name}: one list column per export header`);
      for (const column of config.columns ?? []) {
        assert.ok(column === null || (column >= 0 && column < listWidths[name] - 1), `${name}: ${column} is a data column, not Actions`);
      }
    }
  });

  test('a formula-looking name is neutralised in the written file', () => {
    const table = listExportTable(customerListExport({}, 'USD'), [{ id: 'c', name: '=HYPERLINK("http://x")' } as Customer]);
    const written = parseCsv(toCsv(table.headers, table.rows))[1][0];
    assert.ok(!written.startsWith('='), `cell written as ${written}`);
  });
});

// ----- through the shared grid: the button writes the filtered, sorted, column-chosen rows -----

interface Row { id: string; name: string; city: string; amountCents: number }
const rows: Row[] = [
  { id: '1', name: 'Bravo', city: 'Haifa', amountCents: 2500 },
  { id: '2', name: 'Alpha', city: 'Eilat', amountCents: 1000 },
  { id: '3', name: 'Charlie', city: 'Acre', amountCents: 37500 },
];
const columns: ColumnDef<Row, unknown>[] = [
  { accessorKey: 'name', header: 'Name' },
  { accessorKey: 'city', header: 'City' },
  { accessorKey: 'amountCents', header: 'Amount' },
  { id: 'actions', header: 'Actions', cell: () => null },
];

async function csvFromExportButton() {
  const anchor = window.HTMLAnchorElement.prototype;
  const originalClick = anchor.click;
  const originalUrl = URL.createObjectURL;
  let bytes: Blob | undefined;
  try {
    anchor.click = () => {};
    URL.createObjectURL = (file: Blob) => { bytes = file; return 'blob:j15'; };
    fireEvent.click(screen.getByRole('button', { name: 'Export CSV' }));
    assert.ok(bytes, 'the button must produce a file');
    return parseCsv((await bytes.text()).replace(/^\uFEFF/, ''));
  } finally {
    anchor.click = originalClick;
    URL.createObjectURL = originalUrl;
  }
}

const kwd = csvMoneyForCurrency('KWD');

describe('J-15 the grid’s Export CSV button', () => {
  afterEach(() => { cleanup(); localStorage.clear(); });

  const exportConfig = {
    filename: 'rows.csv',
    headers: ['Name', 'City', 'Amount', 'Currency'],
    columns: [0, 1, 2, 2],
    mapRow: (r: Row) => [r.name, r.city, kwd(r.amountCents), 'KWD'],
  };

  test('writes the rows in the order the reader sorted them, across every page', async () => {
    render(<TanStackDataGrid data={rows} columns={columns} pageSize={2} exportConfig={exportConfig} enableGlobalFilter={false} />);
    fireEvent.click(screen.getByRole('button', { name: /Name/ }));
    const file = await csvFromExportButton();
    assert.deepEqual(file.map(r => r[0]), ['Name', 'Alpha', 'Bravo', 'Charlie'], 'sorted by name, the second page included');
  });

  test('writes only the rows the search left', async () => {
    render(<TanStackDataGrid data={rows} columns={columns} exportConfig={exportConfig} searchValue="cr" onSearchChange={() => {}} />);
    const file = await csvFromExportButton();
    assert.deepEqual(file.slice(1).map(r => r[0]), ['Charlie'], '"cr" matches only Acre — the other two rows are not written');
  });

  test('leaves out a column hidden with the column chooser, and its currency with it', async () => {
    render(
      <TanStackDataGrid data={rows} columns={columns} exportConfig={exportConfig} enableGlobalFilter={false}
        columnScope="j15-grid" columnLabel="Rows" columnNames={['Name', 'City', 'Amount', 'Actions']} />,
    );
    fireEvent.click(screen.getByRole('checkbox', { name: 'Column 3 visibility' }));
    const file = await csvFromExportButton();
    assert.deepEqual(file[0], ['Name', 'City']);
    assert.deepEqual(file[1], ['Bravo', 'Haifa']);
  });
});
