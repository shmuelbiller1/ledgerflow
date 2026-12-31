/**
 * AI #5 batch (7 Dec): a QuickBooks export's Class and Location columns become LedgerFlow labels on each line of
 * the entry, not on the entry. Worked file: fixtures/quickbooks/classes-locations.csv, through the real wizard
 * (its file picker, its account matching and its bulk request).
 *
 * Books before: accounts Checking, Consulting Revenue, Office Supplies, Rent (names as in the file, so none is
 * created); Class already has Retail = C1; Location has no value.
 *
 * Row 2  Deposit  Checking +1,500.00 / Consulting Revenue −1,500.00   Retail,    Downtown → { class C1, location L1 }
 * Row 3  Check    Checking    −45.99 / Office Supplies       +45.99   Wholesale, Airport  → { class C2, location L2 }
 * Row 4  Deposit  Checking   +800.00 / Consulting Revenue   −800.00   "retail" (= Retail) → { class C1 }
 * Row 5  Check    Checking −1,200.00 / Rent              +1,200.00   no class, no location → no labels
 * New values, saved in file order: Location Downtown = L1 (row 2), Class Wholesale = C2 (after C1) and Location
 * Airport = L2 (row 3); no new label type.
 * By Class on the income and expense lines (the per-line rule): Retail −2,300.00 (−1,500.00 − 800.00),
 * Wholesale +45.99, unlabelled +1,200.00.
 */
import { useAuthStore } from '../stores/useAuthStore';
import './helpers/dom';
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { toast } from 'sonner';
import QBOMigrationWizard from '../components/migration/QBOMigrationWizard';
import { setComponentWorkspace } from './helpers/componentFixtures';
import { useLedgerStore } from '../stores/useLedgerStore';
import { getSupabase } from '../lib/db/client';
import { DEFAULT_WORKSPACE_DIMENSIONS } from '../lib/dimensionUtils';
import type { DimensionDefinition, DimensionNode, Transaction } from '../types';

const realFetch = globalThis.fetch;
const realSuccess = toast.success;
const realError = toast.error;
afterEach(async () => {
  cleanup();
  globalThis.fetch = realFetch;
  (toast as { success: unknown }).success = realSuccess;
  (toast as { error: unknown }).error = realError;
  getSupabase().realtime.disconnect();
  await getSupabase().auth.dispose();
});

const FileCtor = window.File as unknown as typeof File;
const csv = readFileSync(new URL('./fixtures/quickbooks/classes-locations.csv', import.meta.url), 'utf8');
const retail: DimensionNode = { id: 'C1', dimensionId: 'class', description: 'Retail', status: 'active' };
const accounts = [
  { id: 'acc-checking', name: 'Checking', code: '1010', type: 'asset' },
  { id: 'acc-consulting', name: 'Consulting Revenue', code: '4010', type: 'income' },
  { id: 'acc-supplies', name: 'Office Supplies', code: '5010', type: 'expense' },
  { id: 'acc-rent', name: 'Rent', code: '5020', type: 'expense' },
];

async function importFile(role: 'owner' | 'bookkeeper') {
  setComponentWorkspace(role);
  // a US-dollar QuickBooks export (it carries cents), so it is read into US-dollar books
  useAuthStore.setState(s => ({ workspaces: s.workspaces.map(w => ({ ...w, currency: 'USD' })) }));
  useLedgerStore.setState({ accounts: accounts.map(a => ({ ...a, workspaceId: 'component-workspace' })), transactions: [], dimensionNodes: [retail] } as never);
  const written = { axes: [] as DimensionDefinition[][], nodes: [] as DimensionNode[][] };
  const bulk: Transaction[][] = [];
  const toasts: string[] = [];
  (toast as { success: unknown }).success = (message: unknown) => { toasts.push(String(message)); return 1; };
  (toast as { error: unknown }).error = (message: unknown) => { toasts.push(`error: ${String(message)}`); return 1; };
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input).includes('/transactions/bulk')) bulk.push((JSON.parse(String(init?.body)) as { transactions: Transaction[] }).transactions);
    return new Response(JSON.stringify({ status: 'ok' }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  const labelsIo = {
    readSaved: async () => ({ axes: DEFAULT_WORKSPACE_DIMENSIONS, nodes: [retail] }),
    writes: {
      saveAxes: async (_ws: string, axes: DimensionDefinition[]) => { written.axes.push(axes); },
      saveNodes: async (_ws: string, nodes: DimensionNode[]) => { written.nodes.push(nodes); },
    },
  };
  render(<QBOMigrationWizard isOpen onClose={() => {}} labelsIo={labelsIo} />);
  fireEvent.change(screen.getByLabelText('Upload QuickBooks export'), { target: { files: [new FileCtor([csv], 'classes-locations.csv', { type: 'text/csv' })] } });
  await waitFor(() => assert.ok(screen.queryByText(/classes-locations\.csv/)));
  const next = () => screen.getByRole('button', { name: /^(Continue|Record in the books|Importing Transactions)/ });
  await waitFor(() => assert.equal((next() as HTMLButtonElement).disabled, false));
  await act(async () => { fireEvent.click(next()); });
  await act(async () => { fireEvent.click(next()); });
  await act(async () => { fireEvent.click(next()); });
  await waitFor(() => assert.ok(toasts.some(t => /Successfully migrated|^error/.test(t)), 'the import finished'));
  return { written, bulk: bulk.flat(), toasts };
}

test('QuickBooks Class and Location go on both lines of each entry, as label codes, and never on the entry', async () => {
  const { written, bulk, toasts } = await importFile('owner');
  assert.deepEqual(toasts.filter(t => t.startsWith('error')), []);
  assert.deepEqual(written.axes, [], 'Class and Location are labels the books already have');
  assert.deepEqual(written.nodes.flat().map(node => `${node.dimensionId}/${node.id} ${node.description}`), ['location/L1 Downtown', 'class/C2 Wholesale', 'location/L2 Airport']);
  assert.deepEqual(bulk.map(entry => entry.lines.map(line => [line.accountId, line.amountCents, line.dimensions ?? null])), [
    [['acc-checking', 150000, { class: 'C1', location: 'L1' }], ['acc-consulting', -150000, { class: 'C1', location: 'L1' }]],
    [['acc-checking', -4599, { class: 'C2', location: 'L2' }], ['acc-supplies', 4599, { class: 'C2', location: 'L2' }]],
    [['acc-checking', 80000, { class: 'C1' }], ['acc-consulting', -80000, { class: 'C1' }]],
    [['acc-checking', -120000, null], ['acc-rent', 120000, null]],
  ]);
  assert.ok(bulk.every(entry => !('classId' in entry) && !('locationId' in entry) && !entry.dimensions), 'nothing on the whole entry');
  // by Class on the income and expense lines, as the per-line rule reports them
  const byClass = new Map<string, number>();
  for (const line of bulk.flatMap(entry => entry.lines).filter(line => line.accountId !== 'acc-checking')) {
    const key = line.dimensions?.class ?? 'none';
    byClass.set(key, (byClass.get(key) ?? 0) + line.amountCents);
  }
  assert.deepEqual(Object.fromEntries(byClass), { C1: -230000, C2: 4599, none: 120000 });
  assert.match(toasts.at(-1) || '', /Successfully migrated 4 transactions .*Labels added: 2 label values in Location, 1 label value in Class\./);
});

test('importing the same file again adds no label value', async () => {
  const first = await importFile('owner');
  cleanup();
  const saved = first.written.nodes.flat();
  setComponentWorkspace('owner');
  useLedgerStore.setState({ accounts: accounts.map(a => ({ ...a, workspaceId: 'component-workspace' })), transactions: [], dimensionNodes: [retail, ...saved] } as never);
  const written: DimensionNode[][] = [];
  const bulk: Transaction[][] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input).includes('/transactions/bulk')) bulk.push((JSON.parse(String(init?.body)) as { transactions: Transaction[] }).transactions);
    return new Response(JSON.stringify({ status: 'ok' }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  render(<QBOMigrationWizard isOpen onClose={() => {}} labelsIo={{
    readSaved: async () => ({ axes: DEFAULT_WORKSPACE_DIMENSIONS, nodes: [retail, ...saved] }),
    writes: { saveAxes: async () => { throw new Error('no label type should be written'); }, saveNodes: async (_ws, nodes) => { written.push(nodes); } },
  }} />);
  fireEvent.change(screen.getByLabelText('Upload QuickBooks export'), { target: { files: [new FileCtor([csv], 'classes-locations.csv', { type: 'text/csv' })] } });
  const next = () => screen.getByRole('button', { name: /^(Continue|Record in the books|Importing Transactions)/ });
  await waitFor(() => assert.equal((next() as HTMLButtonElement).disabled, false));
  await act(async () => { fireEvent.click(next()); });
  await act(async () => { fireEvent.click(next()); });
  await act(async () => { fireEvent.click(next()); });
  await waitFor(() => assert.ok(bulk.length > 0));
  assert.deepEqual(written, []);
  assert.deepEqual(bulk.flat()[1].lines[0].dimensions, { class: 'C2', location: 'L2' }, 'the same codes as the first time');
});
