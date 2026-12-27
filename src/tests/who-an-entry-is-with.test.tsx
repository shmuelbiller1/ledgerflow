/**
 * Who an entry is with, on the screens that list entries: the customer or supplier by their name of today, though the entry says
 * only which invoice or bill it came from. The invoice was written when the customer was called "Old Orchard".
 */
import './helpers/dom';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import CommandPalette from '../components/layout/CommandPalette';
import DrillDownModal from '../components/layout/DrillDownModal';
import QueryView from '../components/ledger/QueryView';
import { useLedgerStore } from '../stores/useLedgerStore';
import { markComponentCollectionsLoaded, setComponentWorkspace } from './helpers/componentFixtures';
import { makeChartAccount } from './fixtures';
import type { Transaction } from '../types';

const entry = (id: string, description: string, lines: Array<[string, string, number]>, metadata: Record<string, string>, currency: string) => ({
  id, workspaceId: 'component-workspace', uid: 'owner-1', date: '2026-03-05', description, status: 'completed', type: 'journal', currency, totalAmountCents: 5_000, metadata,
  lines: lines.map(([accountId, accountName, amountCents]) => ({ accountId, accountName, amountCents })),
}) as unknown as Transaction;
let entries: Transaction[] = [];

beforeEach(() => {
  const currency = String(setComponentWorkspace('owner').currency);
  markComponentCollectionsLoaded('transactions', 'bills', 'customers', 'invoices', 'vendors', 'recurring', 'inventory', 'bankLines', 'payments', 'creditNotes', 'vendorCredits');
  entries = [
    entry('t1', 'Sale one', [['bank', 'Bank', 5_000], ['sales', 'Tickets', -5_000]], { invoiceId: 'i1' }, currency),
    entry('t2', 'Cost one', [['fuel', 'Petrol', 5_000], ['bank', 'Bank', -5_000]], { billId: 'b1' }, currency),
  ];
  useLedgerStore.setState({
    baseCurrency: currency, transactions: entries, truncatedCollections: {},
    accounts: [makeChartAccount({ id: 'bank', name: 'Bank', type: 'asset' }), makeChartAccount({ id: 'sales', name: 'Fares', type: 'income' }), makeChartAccount({ id: 'fuel', name: 'Fuel', type: 'expense' })],
    customers: [{ id: 'c1', name: 'Lantern Orchard' }], vendors: [{ id: 'v1', name: 'Harbour' }],
    invoices: [{ id: 'i1', number: 'INV-7', customerId: 'c1', customerName: 'Old Orchard', amountCents: 5_000, currency, status: 'sent' }],
    bills: [{ id: 'b1', number: 'B-7', vendorId: 'v1', vendorName: 'Old Harbour', amountCents: 5_000, currency, status: 'open' }],
  } as never);
});
afterEach(() => {
  cleanup();
  useLedgerStore.setState({ transactions: [], customers: [], vendors: [], invoices: [], bills: [] } as never);
});

test('the list behind a figure names them', () => {
  render(<DrillDownModal isOpen onClose={() => {}} accountName="Bank" transactions={entries} formatCurrency={c => String(c)} />);
  assert.ok(screen.getByText('Lantern Orchard'));
  assert.ok(screen.getByText('Harbour'));
});

test('the Query screen names them, and its accounts, as they are called today', async () => {
  render(<QueryView />);
  await waitFor(() => assert.ok(screen.getByText('Lantern Orchard')));
  assert.ok(screen.getByText('Harbour'));
  assert.ok(screen.getByText('Fares'));
  assert.equal(screen.queryByText('Tickets'), null);
});

test('the quick search finds the entry, the invoice and the bill by the name of today, and a document by its old one too', async () => {
  render(<CommandPalette isOpen onClose={() => {}} />);
  const found = async (text: string) => {
    await act(async () => { fireEvent.change(screen.getByLabelText('Search commands or enter a transaction'), { target: { value: text } }); });
    return document.body.textContent!;
  };
  const sale = await found('lantern');
  assert.match(sale, /Sale one/);
  assert.match(sale, /INV-7/);
  assert.doesNotMatch(sale, /Cost one|Old Orchard/);
  const bill = await found('harbour');
  assert.match(bill, /Cost one/);
  assert.match(bill, /B-7/);
  assert.match(await found('old orchard'), /INV-7/);
});
