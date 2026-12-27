/**
 * Labels out: the label pivot as CSV and XLSX, from the screen's own figures (ARCH-5 per-line rule), so the file
 * matches the screen to the cent. Amounts worked out by hand below.
 *
 * Entry 1, a bill labelled House 1 (H1) on the entry: electricity 100.00 (no line label → H1), maintenance 250.00
 * (its own line label H2 → H2), payable −350.00 (→ H1).
 * Entry 2: repairs 1,000.01 split 60/40 between H1 and H2 → 600.01 and 400.00 (largest remainder), cash −1,000.01
 * (no label → Unassigned).
 * Property totals: H1 = 100.00 − 350.00 + 600.01 = 350.01; H2 = 250.00 + 400.00 = 650.00; Unassigned = −1,000.01.
 */
import './helpers/dom';
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import PivotSheet from '../components/ledger/PivotSheet';
import { setComponentWorkspace } from './helpers/componentFixtures';
import { useAuthStore } from '../stores/useAuthStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import { parseCsv } from '../lib/csv';
import { DEFAULT_WORKSPACE_DIMENSIONS } from '../lib/dimensionUtils';
import { pivotCsvRows, pivotFlatTable, pivotMatrixTable, pivotPeriodLabel, pivotXlsxRows } from '../lib/pivotSheetExport';
import type { Transaction } from '../types';

afterEach(async () => { cleanup(); const { getSupabase } = await import('../lib/db/client'); await getSupabase().auth.dispose(); });

const base = { uid: 'u', workspaceId: 'component-workspace', currency: 'USD', status: 'completed', type: 'actual' } as const;
const entries = [
  { ...base, id: 'bill-1', date: '2026-03-01', description: 'Two-house bill', totalAmountCents: 35000, dimensions: { property: 'H1' }, lines: [
    { accountId: 'a-elec', accountName: 'Electricity', amountCents: 10000 },
    { accountId: 'a-maint', accountName: 'Maintenance', amountCents: 25000, dimensions: { property: 'H2' } },
    { accountId: 'a-ap', accountName: 'Accounts payable', amountCents: -35000 },
  ] },
  { ...base, id: 'split-2', date: '2026-03-02', description: 'Shared repairs', totalAmountCents: 100001, lines: [
    { accountId: 'a-rep', accountName: 'Repairs', amountCents: 100001, splitAllocations: [{ dimensions: { property: 'H1' }, weight: 0.6 }, { dimensions: { property: 'H2' }, weight: 0.4 }] },
    { accountId: 'a-cash', accountName: 'Cash', amountCents: -100001 },
  ] },
] as unknown as Transaction[];

function showPivot() {
  setComponentWorkspace('owner', 'USD');
  const ws = useAuthStore.getState().getCurrentWorkspace()!;
  useAuthStore.setState({ workspaces: [{ ...ws, dimensions: [...DEFAULT_WORKSPACE_DIMENSIONS, { id: 'property', name: 'Property', sortOrder: 5 }] }] });
  useLedgerStore.setState({ accounts: [], dimensionNodes: [
    { id: 'H1', dimensionId: 'property', description: 'House 1' }, { id: 'H2', dimensionId: 'property', description: 'House 2' },
  ] } as never);
  render(<PivotSheet transactions={entries} />);
}

/** The file a button hands to the browser. */
async function download(buttonName: string): Promise<{ name: string; blob: Blob }> {
  const anchor = window.HTMLAnchorElement.prototype;
  const originalClick = anchor.click;
  const urls = [URL, window.URL];
  const saved = urls.map(u => ({ create: u.createObjectURL, revoke: u.revokeObjectURL }));
  let blob: Blob | undefined; let name = '';
  try {
    anchor.click = function (this: HTMLAnchorElement) { name = this.download; };
    for (const u of urls) { u.createObjectURL = (b: Blob) => { blob = b; return 'blob:pivot'; }; u.revokeObjectURL = () => {}; }
    fireEvent.click(screen.getByRole('button', { name: buttonName }));
    for (let i = 0; i < 100 && !blob; i++) await new Promise(resolve => setTimeout(resolve, 20));
  } finally {
    anchor.click = originalClick;
    urls.forEach((u, i) => { u.createObjectURL = saved[i].create; u.revokeObjectURL = saved[i].revoke; });
  }
  assert.ok(blob, `${buttonName} produced a file`);
  return { name, blob: blob! };
}
const csvOf = async (blob: Blob) => parseCsv((await blob.text()).replace(/^\uFEFF/, ''));

test('labels out: the pivot by Property downloads the screen\'s own rows and totals, to the cent', async () => {
  showPivot();
  fireEvent.click(screen.getByRole('button', { name: 'Property' }));
  for (const amount of ['$1,000.01', '$650.00', '$350.01']) assert.ok(screen.getAllByText(new RegExp(amount.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))).length, `the screen shows ${amount}`);
  const { name, blob } = await download('Pivot CSV');
  assert.match(name, /^label-pivot-property-\d{4}-\d{2}-\d{2}\.csv$/);
  assert.deepEqual(await csvOf(blob), [
    ['Property', 'Entries', 'Lines', 'Amount (USD)'],
    ['Unassigned', '1', '1', '-1000.01'],
    ['House 2', '2', '2', '650.00'],
    ['House 1', '2', '3', '350.01'],
    ['Total', '2', '6', '0.00'],
  ]);
});

test('labels out: the cross-tab Property × Category downloads every cell, row total and column total', async () => {
  showPivot();
  fireEvent.click(screen.getByRole('button', { name: /Table by two groups/ }));
  fireEvent.click(screen.getAllByRole('button', { name: 'Property' })[0]);
  fireEvent.click(screen.getAllByRole('button', { name: 'Category' })[1]);
  const { name, blob } = await download('Pivot CSV');
  assert.match(name, /^label-pivot-property-by-category-/);
  assert.deepEqual(await csvOf(blob), [
    ['Property \\ Category (USD)', 'Accounts payable', 'Cash', 'Electricity', 'Maintenance', 'Repairs', 'Total'],
    ['Unassigned', '0.00', '-1000.01', '0.00', '0.00', '0.00', '-1000.01'],
    ['House 2', '0.00', '0.00', '0.00', '250.00', '400.00', '650.00'],
    ['House 1', '-350.00', '0.00', '100.00', '0.00', '600.01', '350.01'],
    ['Total', '-350.00', '-1000.01', '100.00', '250.00', '1000.01', '0.00'],
  ]);
});

test('labels out: the workbook has the same table, money as numbers', async () => {
  showPivot();
  fireEvent.click(screen.getByRole('button', { name: 'Property' }));
  const { name, blob } = await download('Pivot XLSX');
  assert.match(name, /^label-pivot-property-\d{4}-\d{2}-\d{2}\.xlsx$/);
  const { parseExcelToRows } = await import('../lib/excelExport');
  const rows = await parseExcelToRows(await blob.arrayBuffer());
  const head = rows.slice(0, 6).flat().map(String).join(' | ');
  assert.match(head, /Label pivot by Property/, 'the standard report header names the view');
  assert.match(head, /All Dates/);
  assert.deepEqual(rows.slice(-4), [
    ['Unassigned', 1, 1, -1000.01], ['House 2', 2, 2, 650], ['House 1', 2, 3, 350.01], ['Total', 2, 6, 0],
  ]);
});

test('labels out: yen books are written whole and dinar books with three places', () => {
  const groups = [['House 1', { total: 35001, lineCount: 3, items: [{ id: 'a' }, { id: 'b' }] }]] as const;
  const jpy = pivotFlatTable(groups, 'Property', 'JPY', key => key);
  assert.deepEqual(pivotCsvRows(jpy, 'JPY'), [['House 1', 2, 3, '35001'], ['Total', 2, 3, '35001']]);
  assert.equal(jpy.headers[3], 'Amount (JPY)');
  assert.deepEqual(pivotCsvRows(pivotFlatTable(groups, 'Property', 'KWD', key => key), 'KWD')[0], ['House 1', 2, 3, '35.001']);
  assert.deepEqual(pivotXlsxRows(pivotFlatTable(groups, 'Property', 'KWD', key => key), 'KWD')[0], ['House 1', 2, 3, 35.001]);
  const matrix = pivotMatrixTable({ rows: ['H1'], cols: ['2026-03'], cells: { H1: { '2026-03': 1234 } }, rowTotals: { H1: 1234 }, colTotals: { '2026-03': 1234 }, allItems: [{ id: 'a' }], grandTotal: 1234 },
    'Property', 'Month', 'JPY', { row: key => key, col: key => key });
  assert.deepEqual(pivotCsvRows(matrix, 'JPY'), [['H1', '1234', '1234'], ['Total', '1234', '1234']]);
});

test('labels out: when not every entry is loaded, both files say "loaded entries only", and the workbook header says why', async () => {
  showPivot();
  useLedgerStore.setState({ truncatedCollections: { transactions: true } } as never);
  try {
    fireEvent.click(screen.getByRole('button', { name: 'Property' }));
    assert.match((await download('Pivot CSV')).name, /^label-pivot-property-\d{4}-\d{2}-\d{2}-loaded-entries-only\.csv$/);
    const { name, blob } = await download('Pivot XLSX');
    assert.match(name, /-loaded-entries-only\.xlsx$/);
    const { parseExcelToRows } = await import('../lib/excelExport');
    const rows = await parseExcelToRows(await blob.arrayBuffer());
    assert.match(rows.slice(0, 6).flat().map(String).join(' | '), /LOADED ENTRIES ONLY: not every entry of these books is loaded/);
    assert.deepEqual(rows.at(-1), ['Total', 2, 6, 0], 'the loaded figures themselves are unchanged');
  } finally {
    useLedgerStore.setState({ truncatedCollections: {} } as never);
  }
});

test('labels out: a custom range with an empty side is written as having no bound there, not "today"', () => {
  assert.equal(pivotPeriodLabel('custom', '2026-01-01', ''), '2026-01-01 to no end date');
  assert.equal(pivotPeriodLabel('custom', '', '2026-06-30'), 'no start date to 2026-06-30');
  assert.equal(pivotPeriodLabel('custom', '2026-01-01', '2026-06-30'), '2026-01-01 to 2026-06-30');
  assert.equal(pivotPeriodLabel('this_quarter', '', ''), 'This Quarter');
});

test('by payee: a customer\'s invoices, payment and taken-back invoice are one row under the customer\'s name, and a search by that name finds them', async () => {
  // Acme was sold 100.00 and 200.00, and the 200.00 was taken back: 100.00 of sales, under one name
  const entry = (id: string, description: string, metadata: object, lines: [string, number][], extra: object = {}) => ({ ...base, id, date: '2026-04-01', description, totalAmountCents: Math.abs(lines[0][1]), metadata,
    lines: lines.map(([accountName, amountCents]) => ({ accountId: `a-${accountName}`, accountName, amountCents })), ...extra });
  const books = [
    entry('t1', 'Invoice I-1 - Acme', { type: 'invoice-accrual', invoiceId: 'i1', customerId: 'c1' }, [['Owed to us', 10000], ['Sales', -10000]]),
    entry('t2', 'Invoice I-2 - Acme', { type: 'invoice-accrual', invoiceId: 'i2' }, [['Owed to us', 20000], ['Sales', -20000]]),
    entry('t3', 'Reversal of prior invoice posting (Invoice I-2)', { reversesTxId: 't2' }, [['Owed to us', -20000], ['Sales', 20000]]),
    entry('t4', 'Payment p1', { type: 'payment-posting', paymentId: 'p1' }, [['Cash', 10000], ['Owed to us', -10000]]),
    entry('t5', 'Bill B-1 - Dune', { type: 'bill-accrual', billId: 'b1', vendorId: 'v1' }, [['Costs', 4000], ['We owe', -4000]]),
    entry('t6', 'Counter sale', {}, [['Cash', 500], ['Sales', -500]], { payee: 'Market stall' }),
  ] as unknown as Transaction[];
  setComponentWorkspace('owner', 'USD');
  useLedgerStore.setState({ accounts: [], dimensionNodes: [], customers: [{ id: 'c1', name: 'Acme' }], vendors: [{ id: 'v1', name: 'Dune' }],
    invoices: [{ id: 'i2', customerId: 'c1' }], bills: [], payments: [{ id: 'p1', customerId: 'c1' }] } as never);
  try {
    render(<PivotSheet transactions={books} />);
    fireEvent.click(screen.getByRole('button', { name: /Table by two groups/ }));
    fireEvent.click(screen.getAllByRole('button', { name: 'Payee' })[0]);
    fireEvent.click(screen.getAllByRole('button', { name: 'Category' })[1]);
    const rows = async () => new Map((await csvOf((await download('Pivot CSV')).blob)).map(r => [r[0], r.slice(1)]));
    const all = await rows();
    assert.deepEqual([...all.keys()].slice(1).sort((a, b) => a.localeCompare(b)), ['Acme', 'Dune', 'Market stall', 'Total']);
    const column = [...all.values()][0].indexOf('Sales');
    assert.equal(all.get('Acme')![column], '-100.00');
    assert.equal(all.get('Market stall')![column], '-5.00');
    fireEvent.change(screen.getByRole('textbox', { name: 'Search spreadsheet cells' }), { target: { value: 'acme' } });
    const found = await rows();
    assert.deepEqual([...found.keys()].slice(1), ['Acme', 'Total'], 'the payment and the reversal carry no "Acme" in their words, and are found all the same');
    assert.deepEqual(found.get('Acme')!.at(-1), '0.00');
  } finally {
    useLedgerStore.setState({ customers: [], vendors: [], invoices: [], payments: [] } as never);
  }
});

test('labels out: two values of one name stay two rows, a line may name a value by code, name or older name', async () => {
  setComponentWorkspace('owner', 'USD');
  const ws = useAuthStore.getState().getCurrentWorkspace()!;
  useAuthStore.setState({ workspaces: [{ ...ws, dimensions: [...DEFAULT_WORKSPACE_DIMENSIONS, { id: 'property', name: 'Property', sortOrder: 5 }] }] });
  useLedgerStore.setState({ accounts: [], projects: [{ id: 'p1', name: 'Kitchen', createdAt: '2026-01-01' }, { id: 'p2', name: 'Kitchen', createdAt: '2026-02-01' }], dimensionNodes: [
    { id: 'N', dimensionId: 'property', description: 'North' }, { id: 'S', dimensionId: 'property', description: 'South' },
    { id: 'N1', dimensionId: 'property', description: 'Flat 1', parentId: 'N' }, { id: 'S1', dimensionId: 'property', description: 'Flat 1', parentId: 'S' },
    { id: 'S2', dimensionId: 'property', description: 'Loft', aliases: ['Attic'], parentId: 'S' },
  ] } as never);
  const line = (amountCents: number, property: string, project?: string) => ({ accountId: 'a-rep', accountName: 'Repairs', amountCents, dimensions: { property, ...(project ? { project } : {}) } });
  render(<PivotSheet transactions={[{ ...base, id: 'e1', date: '2026-03-01', description: 'Repairs', lines: [line(10000, 'N1', 'Kitchen'), line(25000, 'S1', 'p2'), line(300, 'S2', 'p1'), line(20, 'Loft'), line(1, 'Attic')] }] as unknown as Transaction[]} />);
  fireEvent.click(screen.getByRole('button', { name: 'Property' }));
  const rows = async () => (await csvOf((await download('Pivot CSV')).blob)).slice(1).map(r => [r[0], r[3]]);
  assert.deepEqual((await rows()).filter(r => /North|South/.test(r[0])).sort((a, b) => a[0].localeCompare(b[0])), [['Flat 1 (North)', '100.00'], ['Flat 1 (South)', '250.00'], ['North', '100.00'], ['South', '253.21']]);
  fireEvent.click(screen.getByLabelText('Add lower levels into the ones above'));
  assert.deepEqual(await rows(), [['Flat 1 (South)', '250.00'], ['Flat 1 (North)', '100.00'], ['Loft', '3.21'], ['Total', '353.21']]);
  fireEvent.click(screen.getByRole('button', { name: 'Project' }));
  assert.deepEqual(await rows(), [['Kitchen (2)', '250.00'], ['Kitchen', '103.00'], ['Unassigned', '0.21'], ['Total', '353.21']]);
});

test('by category: a value written by code, name or older name is one row, with the lines of an account of that name', async () => {
  setComponentWorkspace('owner', 'USD');
  useLedgerStore.setState({ projects: [], accounts: [{ id: 'a-sup', code: '5100', name: 'Supplies', type: 'expense' }, { id: 'a-rep', code: '5200', name: 'Repairs', type: 'expense' }],
    dimensionNodes: [{ id: 'C1', dimensionId: 'category', description: 'Supplies', aliases: ['Stationery'] }] } as never);
  const line = (amountCents: number, more: object, accountId = 'a-rep') => ({ accountId, accountName: accountId === 'a-sup' ? 'Supplies' : 'Repairs', amountCents, ...more });
  render(<PivotSheet transactions={[{ ...base, id: 'c', date: '2026-03-01', description: 'Paper', totalAmountCents: 1500, lines: [
    line(100, { category: 'C1' }), line(200, { category: 'Supplies' }), line(400, { dimensions: { category: 'Stationery' } }), line(800, {}, 'a-sup'), line(-1500, {}),
  ] }] as unknown as Transaction[]} />);
  fireEvent.click(screen.getByRole('button', { name: 'Category' }));
  const rows = await csvOf((await download('Pivot CSV')).blob), row = (name: string) => rows.filter(r => r[0] === name);
  assert.equal(row('Supplies').length, 1);
  assert.ok(row('Supplies')[0].includes('15.00'), JSON.stringify(rows));
  assert.equal(row('C1').length, 0);
  assert.equal(row('Repairs').length, 1);
});

test('by category: a renamed account is under the levels of the name it has today, and a code may be any word', async () => {
  setComponentWorkspace('owner', 'USD');
  useLedgerStore.setState({ projects: [], accounts: [{ id: 'a-eq', code: '5100', name: 'Equipment', type: 'expense' }], dimensionNodes: [
    { id: 'O', dimensionId: 'category', description: 'Old group' }, { id: 'N', dimensionId: 'category', description: 'New group' },
    { id: 'S', dimensionId: 'category', description: 'Supplies', parentId: 'O' }, { id: 'E', dimensionId: 'category', description: 'Equipment', parentId: 'N' },
    { id: 'constructor', dimensionId: 'location', description: 'North depot' },
  ] } as never);
  render(<PivotSheet transactions={[{ ...base, id: 'r', date: '2026-03-01', description: 'Drill', totalAmountCents: 100, lines: [
    { accountId: 'a-eq', accountName: 'Supplies', amountCents: 100, dimensions: { location: 'constructor' } }, { accountId: 'x', accountName: 'Cash', amountCents: -100 },
  ] }] as unknown as Transaction[]} />);
  const names = async () => (await csvOf((await download('Pivot CSV')).blob)).map(r => r[0]);
  fireEvent.click(screen.getByRole('button', { name: 'Category' }));
  const byCategory = await names();
  assert.deepEqual(['Equipment', 'New group', 'Old group', 'Supplies'].map(name => byCategory.includes(name)), [true, true, false, false]);
  fireEvent.click(screen.getByRole('button', { name: 'Location' }));
  assert.ok((await names()).includes('North depot'));
});
