/**
 * EU-E6: a page for one label value. By hand, Property = Maui house: invoice INV-1 (open, a line on Maui) and INV-2
 * (paid) — only INV-1 is open; bill B-1 open on Maui; entries on 2026-03-01 and 2026-04-01 with Maui, one on Aspen.
 * Profit this year is the server's Profit by Label column for Maui: 6,500.00.
 */
import './helpers/dom';
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { labelValueView } from '../lib/labelValuePage';
import LabelValuePageView from '../components/reporting/LabelValuePageView';
import { makeTransaction } from './fixtures';
import { markComponentCollectionsLoaded, setComponentWorkspace } from './helpers/componentFixtures';
import { useAuthStore } from '../stores/useAuthStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import { formatCurrency } from '../lib/utils';
import type { Bill, Invoice } from '../types';

const maui = { property: 'maui' };
const entry = (id: string, date: string, dims: Record<string, string>) => makeTransaction({ id, workspaceId: 'component-workspace', date, status: 'completed', description: id, totalAmountCents: 1000,
  lines: [{ accountId: 'rent', amountCents: -1000, dimensions: dims }, { accountId: 'bank', amountCents: 1000 }] });
const invoices = [
  { id: 'i1', number: 'INV-1', status: 'sent', customerName: 'Tenant', amountCents: 250000, items: [{ description: 'Rent', dimensions: maui }] },
  { id: 'i2', number: 'INV-2', status: 'paid', customerName: 'Tenant', amountCents: 250000, items: [{ description: 'Rent', dimensions: maui }] },
] as unknown as Invoice[];
const bills = [{ id: 'b1', number: 'B-1', status: 'pending', vendorName: 'Roofer', amountCents: 80000, dimensions: maui }] as unknown as Bill[];
const transactions = [entry('march', '2026-03-01', maui), entry('april', '2026-04-01', maui), entry('aspen', '2026-04-02', { property: 'aspen' })];

const realFetch = globalThis.fetch;
// the stores this test changes go back as they were, also when an assertion fails
const authBefore = useAuthStore.getState(), ledgerBefore = useLedgerStore.getState();
afterEach(() => { cleanup(); globalThis.fetch = realFetch; window.history.pushState({}, '', '/'); useAuthStore.setState(authBefore, true); useLedgerStore.setState(ledgerBefore, true); });

test('EU-E6: the open documents and last entries of Maui house, newest first', () => {
  const v = labelValueView({ label: 'property', value: 'maui', currency: 'USD', transactions, invoices, bills });
  assert.deepEqual([v.openInvoices.map(i => i.number), v.openBills.map(b => b.number), v.entries.map(e => e.id)], [['INV-1'], ['B-1'], ['april', 'march']]);
});

test('what older records, imports and split lines carry is on the page too; what is closed is not', () => {
  const nodes = [{ id: 'maui', dimensionId: 'property', description: 'Maui house' }, { id: 'aspen', dimensionId: 'property', description: 'Aspen cabin' }];
  const shared = makeTransaction({ id: 'shared', workspaceId: 'component-workspace', date: '2026-04-05', status: 'completed', description: 'shared', totalAmountCents: 1000,
    lines: [{ accountId: 'rent', amountCents: 1000, splitAllocations: [{ weight: 30, dimensions: { property: 'maui' } }, { weight: 70, dimensions: { property: 'aspen' } }] }, { accountId: 'bank', amountCents: -1000 }] as never });
  const byName = [{ ...invoices[0], id: 'i3', number: 'INV-3', items: [{ description: 'Rent', dimensions: { Property: 'maui HOUSE' } }] }, { ...invoices[0], id: 'i4', number: 'INV-4', status: 'cancelled' }] as unknown as Invoice[];
  const v = labelValueView({ label: 'property', value: 'maui', nodes, currency: 'USD', transactions: [...transactions, entry('named', '2026-04-03', { property: 'Maui house' }), shared], invoices: [...invoices, ...byName], bills });
  assert.deepEqual(v.entries.map(e => e.id), ['shared', 'named', 'april', 'march']);
  assert.equal(v.entries[0], shared, 'the whole entry is shown, not the share');
  assert.deepEqual(v.openInvoices.map(i => i.number), ['INV-1', 'INV-3']);
});

test('EU-E6: the page opens on the value in the address and shows the server profit for it', async () => {
  setComponentWorkspace('owner');
  markComponentCollectionsLoaded('invoices', 'bills', 'transactions');
  const ws = useAuthStore.getState().getCurrentWorkspace()!;
  useAuthStore.setState({ workspaces: [{ ...ws, dimensions: [{ id: 'property', name: 'Property' }] }] as never });
  useLedgerStore.setState({ transactions, invoices, bills, dimensionNodes: [{ id: 'aspen', dimensionId: 'property', description: 'Aspen cabin' }, { id: 'maui', dimensionId: 'property', description: 'Maui house' }] });
  const asked: string[] = [];
  globalThis.fetch = (async (url: string) => { asked.push(String(url)); return new Response(JSON.stringify({ columns: [{ value: 'aspen', netIncome: 100 }, { value: 'maui', netIncome: 650000 }] }), { status: 200 }); }) as typeof fetch;
  window.history.pushState({}, '', '/?report=label-value&label=property&value=maui#reports');
  render(<LabelValuePageView />);
  assert.ok(screen.getByRole('heading', { name: 'Maui house' }));
  await waitFor(() => assert.equal(screen.getByTestId('label-value-profit').textContent, formatCurrency(650000, ws.currency || 'USD')));
  assert.match(asked[0], /\/api\/v1\/reports\/by-label\?.*dimensionId=property/);
  assert.ok(screen.getByText(/Open invoices \(1\)/));
  assert.ok(screen.getByText(/Open bills \(1\)/));
});

test('a project is a value of the Project label on the page, as in the reports', async () => {
  setComponentWorkspace('owner');
  markComponentCollectionsLoaded('invoices', 'bills', 'transactions', 'projects');
  const ws = useAuthStore.getState().getCurrentWorkspace()!;
  useAuthStore.setState({ workspaces: [{ ...ws, dimensions: [{ id: 'project', name: 'Project' }] }] as never });
  useLedgerStore.setState({ transactions: [entry('beam', '2026-03-01', { project: 'p1' })], invoices: [], bills: [], dimensionNodes: [], projects: [{ id: 'p1', name: 'Roof job' }] as never });
  globalThis.fetch = (async () => new Response(JSON.stringify({ columns: [{ value: 'p1', netIncome: 4200 }] }), { status: 200, headers: { 'Content-Type': 'application/json' } })) as typeof fetch;
  window.history.pushState({}, '', '/?report=label-value&label=project&value=p1#reports');
  render(<LabelValuePageView />);
  assert.ok(screen.getByRole('heading', { name: 'Roof job' }));
  await waitFor(() => assert.equal(screen.getByTestId('label-value-profit').textContent, formatCurrency(4200, ws.currency || 'USD')));
  assert.ok(screen.getByText(/beam/));
});
