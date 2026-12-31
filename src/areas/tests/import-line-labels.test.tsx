/**
 * AI #5 batch (7 Dec): Xero tracking categories → LedgerFlow labels on each line, never on the whole document.
 * Worked files: fixtures/xero/invoices-tracking.csv and fixtures/xero/bills-tracking.csv.
 *
 * Books before: label types category, world, class, location, project (the defaults); one value, Project P1
 * "Website". No Region.
 *
 * invoices-tracking.csv (ILS):
 *   INV-2001 Acme Ltd   Design  2 × 500.00 = 1,000.00 + tax 170.00   Region North, Project Website
 *                       Hosting 1 ×  80.00 =    80.00 + tax  13.60   Region South
 *                       net 1,080.00 + tax 183.60 = 1,263.60 (the file's total)
 *   INV-2002 Beta Co    Audit   3 × 333.33 =   999.99 + tax 170.00   Region "north" (the same value as North)
 *                       = 1,169.99
 * → one new label, Region (id `region`), values North = R1 and South = R2 (the first free codes); Website stays P1.
 *   INV-2001 lines: { region: R1, project: P1 } and { region: R2 }; INV-2002: { region: R1 }.
 *
 * bills-tracking.csv (ILS): BILL-700 Office Supplies Ltd, Paper 10 × 4.50 = 45.00 + 7.65 (North), Toner
 * 2 × 62.25 = 124.50 + 21.17 (South); net 169.50 + tax 28.82 = 198.32. A bill keeps its lines as `splits`.
 */
import './helpers/dom';
import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import XeroDocumentsImport, { type XeroDraftPayload } from '../components/platform/settings/XeroDocumentsImport';
import { useAuthStore } from '../stores/useAuthStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import { useDataNeedsStore } from '../stores/useDataNeedsStore';
import { stubFetch } from './helpers/dom';
import { DEFAULT_WORKSPACE_DIMENSIONS } from '../lib/dimensionUtils';
import { lineLabelRows, lineLabels, prepareImportLabels } from '../lib/importLineLabels';
import { setComponentWorkspace } from './helpers/componentFixtures';
import { planLabelImport } from '../lib/labelImport';
import { readXeroDocumentsCsv } from '../lib/xeroDocumentsImport';
import type { DimensionDefinition, DimensionNode } from '../types';

const fixture = (name: string) => readFileSync(new URL('./fixtures/xero/' + name, import.meta.url), 'utf8');
const website: DimensionNode = { id: 'P1', dimensionId: 'project', description: 'Website', status: 'active' };

function seed(role: 'owner' | 'bookkeeper' = 'owner') {
  useAuthStore.setState({
    isGuest: false,
    user: { uid: 'u1' } as never,
    currentWorkspaceId: 'ws1',
    workspaces: [{ id: 'ws1', uid: role === 'owner' ? 'u1' : 'someone-else', name: 'Studio', currency: 'ILS', roles: { u1: role } } as never],
  });
  useLedgerStore.setState({
    accounts: [
      { id: 'acc-sales', workspaceId: 'ws1', name: 'Sales', code: '4000', type: 'revenue', category: 'Revenue' },
      { id: 'acc-exp', workspaceId: 'ws1', name: 'Office costs', code: '5000', type: 'expense', category: 'Expenses' },
    ],
    customers: [{ id: 'cus-acme', workspaceId: 'ws1', name: 'Acme Ltd' }, { id: 'cus-beta', workspaceId: 'ws1', name: 'Beta Co' }],
    vendors: [{ id: 'ven-office', workspaceId: 'ws1', name: 'Office Supplies Ltd' }],
    invoices: [], bills: [], dimensionNodes: [website], truncatedCollections: {} as never,
  } as never);
  useDataNeedsStore.setState({
    asked: [], loaded: { accounts: true, customers: true, vendors: true, invoices: true, bills: true } as never, failed: {} as never, loadedWorkspaceId: 'ws1',
  } as never);
}

/** The saved labels the screen reads before writing, and what it writes. */
function labelsIo() {
  const written = { axes: [] as DimensionDefinition[][], nodes: [] as DimensionNode[][] };
  return {
    written,
    io: {
      readSaved: async () => ({ axes: DEFAULT_WORKSPACE_DIMENSIONS, nodes: [website] }),
      writes: {
        saveAxes: async (_ws: string, axes: DimensionDefinition[]) => { written.axes.push(axes); },
        saveNodes: async (_ws: string, nodes: DimensionNode[]) => { written.nodes.push(nodes); },
      },
    },
  };
}

beforeEach(() => { stubFetch(404); seed(); });
afterEach(() => cleanup());

const upload = async (name: string, text: string) => {
  await act(async () => {
    fireEvent.change(screen.getByLabelText('Xero CSV file'), { target: { files: [{ name, type: 'text/csv', text: async () => text }] } });
  });
};

test('the Xero reader keeps each line\'s tracking categories, with the row they came from', () => {
  const { documents, columns } = readXeroDocumentsCsv(fixture('invoices-tracking.csv'), { kind: 'invoices', dateOrder: 'dmy', currency: 'ILS' });
  assert.deepEqual(documents.map(doc => [doc.number, doc.netCents, doc.taxCents, doc.totalCents]), [['INV-2001', 108000, 18360, 126360], ['INV-2002', 99999, 17000, 116999]]);
  assert.deepEqual(documents.flatMap(doc => doc.lines.map(line => line.tracking)), [
    { row: 2, picks: [{ label: 'Region', value: 'North' }, { label: 'Project', value: 'Website' }] },
    { row: 3, picks: [{ label: 'Region', value: 'South' }] },
    { row: 4, picks: [{ label: 'Region', value: 'north' }] },
  ]);
  assert.equal(columns.trackingName2, 'TrackingName2');
});

test('the Xero reader refuses a tracking option without its category, and a half pair of columns', () => {
  const head = 'ContactName,InvoiceNumber,InvoiceDate,DueDate,Description,Quantity,UnitAmount,AccountCode,TrackingName1,TrackingOption1';
  assert.throws(() => readXeroDocumentsCsv(`${head}\nAcme Ltd,INV-1,01/03/2026,15/03/2026,Design,1,10.00,4000,,North\n`, { kind: 'invoices', dateOrder: 'dmy' }),
    /row 2: Line "Design" on INV-1 has the tracking option "North" but no tracking category name/);
  assert.throws(() => readXeroDocumentsCsv('ContactName,InvoiceNumber,InvoiceDate,DueDate,Description,Quantity,UnitAmount,AccountCode,TrackingName1\nAcme Ltd,INV-1,01/03/2026,15/03/2026,Design,1,10.00,4000,Region\n',
    { kind: 'invoices', dateOrder: 'dmy' }), /tracking name column without its tracking option column/);
});

test('the labels a file names are planned once each, case-blind, and each line gets its own codes', () => {
  const { documents } = readXeroDocumentsCsv(fixture('invoices-tracking.csv'), { kind: 'invoices', dateOrder: 'dmy', currency: 'ILS' });
  const lines = documents.flatMap(doc => doc.lines);
  const rows = lineLabelRows(lines.map(line => line.tracking!));
  assert.deepEqual(rows, [{ row: 2, label: 'Region', name: 'North' }, { row: 2, label: 'Project', name: 'Website' }, { row: 3, label: 'Region', name: 'South' }]);
  const plan = planLabelImport(rows, DEFAULT_WORKSPACE_DIMENSIONS, [website]);
  assert.deepEqual(plan.addAxes.map(axis => axis.id), ['region']);
  assert.deepEqual(plan.create.map(node => `${node.dimensionId}/${node.id} ${node.description}`), ['region/R1 North', 'region/R2 South']);
  assert.deepEqual(lines.map(line => lineLabels(plan, line.tracking!.picks)), [{ region: 'R1', project: 'P1' }, { region: 'R2' }, { region: 'R1' }]);
  assert.equal(lineLabels(plan, [{ label: 'Region', value: '' }]), undefined, 'a line naming nothing gets no labels');
});

test('Xero invoices: the check names the labels, and each draft line is saved with its own', async () => {
  const { io, written } = labelsIo();
  const saved: XeroDraftPayload[][] = [];
  render(<XeroDocumentsImport onSave={async docs => { saved.push(docs); return docs.length; }} labelsIo={io} />);
  fireEvent.change(screen.getByLabelText('Xero date order'), { target: { value: 'dmy' } });
  await upload('invoices-tracking.csv', fixture('invoices-tracking.csv'));
  assert.equal(screen.getByTestId('xero-line-labels').textContent,
    'Line labels from Xero tracking: Region: North, South; Project: Website. Saving adds any the books do not have yet.');
  assert.equal(written.nodes.length, 0, 'reading the file saves nothing');

  await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Save 2 draft/ })); });
  assert.deepEqual(written.axes.map(axes => axes.map(axis => axis.id)), [['category', 'world', 'class', 'location', 'project', 'region']]);
  assert.deepEqual(written.nodes.flat().map(node => `${node.dimensionId}/${node.id}`), ['region/R1', 'region/R2']);
  const [docs] = saved;
  assert.deepEqual(docs.map(doc => doc.items!.map(item => [item.amountCents, item.dimensions])), [
    [[100000, { region: 'R1', project: 'P1' }], [8000, { region: 'R2' }]],
    [[99999, { region: 'R1' }]],
  ]);
  assert.deepEqual(docs.map(doc => [doc.amountCents, doc.taxAmountCents, doc.lineSumCents]), [[126360, 18360, 108000], [116999, 17000, 99999]]);
  assert.ok(docs.every(doc => !('dimensions' in doc)), 'nothing on the whole document');
  assert.match(screen.getByRole('status').textContent || '', /Labels added: 2 label values in Region, 1 new label \(Region\)\./);
  assert.deepEqual(useLedgerStore.getState().dimensionNodes.map(node => node.id), ['P1', 'R1', 'R2'], 'the screen\'s list has them at once');
});

test('Xero bills are saved with splits (what bills post from), each with its account, amount and labels', async () => {
  const { io } = labelsIo();
  const saved: XeroDraftPayload[][] = [];
  render(<XeroDocumentsImport onSave={async docs => { saved.push(docs); return docs.length; }} labelsIo={io} />);
  fireEvent.change(screen.getByLabelText('Xero document type'), { target: { value: 'bills' } });
  fireEvent.change(screen.getByLabelText('Xero date order'), { target: { value: 'dmy' } });
  await upload('bills-tracking.csv', fixture('bills-tracking.csv'));
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Save 1 draft/ })); });
  const [[bill]] = saved;
  assert.equal(bill.items, undefined);
  assert.deepEqual(bill.splits, [
    { description: 'Paper', amountCents: 4500, accountId: 'acc-exp', dimensions: { region: 'R1' } },
    { description: 'Toner', amountCents: 12450, accountId: 'acc-exp', dimensions: { region: 'R2' } },
  ]);
  assert.deepEqual([bill.vendorId, bill.amountCents, bill.taxAmountCents, bill.lineSumCents, bill.status, bill.posted], ['ven-office', 19832, 2882, 16950, 'draft', false]);
});

test('a bookkeeper cannot add a whole new label through a Xero file: nothing is saved, and the screen says why', async () => {
  seed('bookkeeper');
  const { io, written } = labelsIo();
  let saves = 0;
  render(<XeroDocumentsImport onSave={async docs => { saves += 1; return docs.length; }} labelsIo={io} />);
  fireEvent.change(screen.getByLabelText('Xero date order'), { target: { value: 'dmy' } });
  await upload('invoices-tracking.csv', fixture('invoices-tracking.csv'));
  assert.match(screen.getByTestId('xero-line-labels').textContent || '', /adding a whole new label needs an owner or accountant/);
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Save 2 draft/ })); });
  assert.equal(screen.getByRole('alert').textContent,
    'The file uses a label the books do not have (Region). Adding a label needs an owner or accountant. Nothing was imported.');
  assert.equal(saves, 0);
  assert.deepEqual(written, { axes: [], nodes: [] });
});

test('line labels: a save that finishes after the user moved to other books is not put into that screen\'s labels', async () => {
  setComponentWorkspace('owner', 'USD');
  const ws = useAuthStore.getState().currentWorkspaceId!;
  useLedgerStore.setState({ dimensionNodes: [{ id: 'X1', dimensionId: 'class', description: 'Other books\' value' }] } as never);
  const saved: string[] = [];
  const result = await prepareImportLabels(ws, [{ row: 2, label: 'Class', name: 'Wholesale' }], {
    canAddLabelType: true,
    readSaved: async () => ({ axes: [...DEFAULT_WORKSPACE_DIMENSIONS], nodes: [] }),
    writes: {
      saveAxes: async () => {},
      saveNodes: async (_ws, nodes) => { saved.push(...nodes.map(node => `${node.dimensionId}/${node.id}`)); useAuthStore.setState({ currentWorkspaceId: 'other-books' }); },
    },
  });
  assert.deepEqual(saved, ['class/C1'], 'the label is saved to the books the import ran in');
  assert.equal(result.summary, '1 label value in Class');
  assert.deepEqual(useLedgerStore.getState().dimensionNodes.map(node => node.id), ['X1'], 'the other books\' list is left alone');
});

test('line labels: a save that finishes after the user left the books and came back is not put into the screen\'s labels', async () => {
  setComponentWorkspace('owner', 'USD');
  const ws = useAuthStore.getState().currentWorkspaceId!;
  useLedgerStore.setState({ dimensionNodes: [] } as never);
  await prepareImportLabels(ws, [{ row: 2, label: 'Class', name: 'Wholesale' }], {
    canAddLabelType: true,
    readSaved: async () => ({ axes: [...DEFAULT_WORKSPACE_DIMENSIONS], nodes: [] }),
    writes: {
      saveAxes: async () => {},
      saveNodes: async () => { useAuthStore.setState({ currentWorkspaceId: 'other-books' }); useAuthStore.setState({ currentWorkspaceId: ws }); },
    },
  });
  assert.deepEqual(useLedgerStore.getState().dimensionNodes, [], 'A → B → A: the reopened books load their own labels');
});

test('line labels: a save that finishes after the same account signed in again is not put into the screen\'s labels', async () => {
  setComponentWorkspace('owner', 'USD');
  const ws = useAuthStore.getState().currentWorkspaceId!;
  useLedgerStore.setState({ dimensionNodes: [] } as never);
  await prepareImportLabels(ws, [{ row: 2, label: 'Class', name: 'Wholesale' }], {
    canAddLabelType: true,
    readSaved: async () => ({ axes: [...DEFAULT_WORKSPACE_DIMENSIONS], nodes: [] }),
    writes: {
      saveAxes: async () => {},
      // a new sign-in to test-user, same books still open (AUD-13 counts it as a new identity)
      saveNodes: async () => { useAuthStore.getState().setUser(useAuthStore.getState().user); },
    },
  });
  assert.equal(useAuthStore.getState().currentWorkspaceId, ws, 'the same books are open');
  assert.deepEqual(useLedgerStore.getState().dimensionNodes, [], 'the old sign-in\'s save does not fill the new one\'s labels');
});
