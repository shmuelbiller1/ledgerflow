/**
 * #2001: a viewer may search the palette by typing a sentence — several words, a name with an amount,
 * or a phrase in quotes — and find what they may read. Only the sentence kinds that write (a new entry
 * or a new project) are refused.
 */
import './helpers/dom';
import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import CommandPalette from '../components/layout/CommandPalette';
import { useLedgerStore } from '../stores/useLedgerStore';
import { useUIStore } from '../stores/useUIStore';
import { markComponentCollectionsLoaded, setComponentWorkspace } from './helpers/componentFixtures';
import { makeChartAccount, makeTransaction } from './fixtures';

beforeEach(() => {
  setComponentWorkspace('viewer', 'USD');
  markComponentCollectionsLoaded('transactions', 'bills', 'customers', 'invoices', 'vendors', 'recurring', 'inventory', 'bankLines', 'accounts', 'projects');
  useUIStore.setState({ language: 'en', activeTab: 'dashboard', filterCriteria: null });
  useLedgerStore.setState({
    baseCurrency: 'USD',
    accounts: [
      makeChartAccount({ id: 'repairs', code: '6100', name: 'Repairs', type: 'expense' }),
      makeChartAccount({ id: 'cash', code: '1000', name: 'Cash', type: 'asset' }),
    ],
    transactions: [
      makeTransaction({
        id: 'tx-repairs', date: '2026-03-05', description: 'Repairs at Harbour', payee: 'Maria',
        totalAmountCents: 15_000, currency: 'USD',
        lines: [
          { accountId: 'repairs', accountName: 'Repairs', amountCents: 15_000 },
          { accountId: 'cash', accountName: 'Cash', amountCents: -15_000 },
        ],
      }),
      makeTransaction({
        id: 'tx-chairs', date: '2026-03-06', description: 'Office chairs',
        totalAmountCents: 20_000, currency: 'USD',
        lines: [
          { accountId: 'repairs', accountName: 'Repairs', amountCents: 20_000 },
          { accountId: 'cash', accountName: 'Cash', amountCents: -20_000 },
        ],
      }),
    ],
    customers: [], vendors: [], invoices: [], bills: [], projects: [], inventory: [], dimensionNodes: [], truncatedCollections: {},
  } as never);
});

afterEach(() => cleanup());

async function type(text: string) {
  await act(async () => {
    fireEvent.change(screen.getByLabelText('Search commands or enter a transaction'), { target: { value: text } });
  });
  return document.body.textContent || '';
}

test('viewer types "show repairs" and finds the record, and Enter filters the ledger as a read', async () => {
  let closed = 0;
  render(<CommandPalette isOpen onClose={() => { closed++; }} />);
  const shown = await type('show repairs');
  assert.match(shown, /Repairs at Harbour/);
  await act(async () => {
    fireEvent.keyDown(screen.getByLabelText('Search commands or enter a transaction'), { key: 'Enter' });
    await Promise.resolve();
  });
  assert.equal(useUIStore.getState().filterCriteria?.searchTerm, 'repairs');
  assert.equal(useUIStore.getState().activeTab, 'transactions');
  assert.equal(closed, 1);
});

test('viewer types several words, a name with an amount, and a phrase in quotes', async () => {
  render(<CommandPalette isOpen onClose={() => {}} />);
  assert.match(await type('repairs harbour'), /Repairs at Harbour/);
  assert.match(await type('Maria 150'), /Repairs at Harbour/, 'the payee and the amount are found together');
  assert.match(await type('"office chairs"'), /Office chairs/, 'a quoted phrase is one term without its quotes');
  assert.match(await type('"office chairs" 200'), /Office chairs/, 'a quoted phrase with an amount finds the record');
  assert.doesNotMatch(await type('""'), /Repairs at Harbour/, 'empty quotes have no word to search');
});

test('viewer write sentences show no execution card and do not post', async () => {
  let closed = 0;
  render(<CommandPalette isOpen onClose={() => { closed++; }} />);
  const paid = await type('paid Maria 150 cash');
  assert.doesNotMatch(paid, /Instant Command Execution/i);
  assert.equal(screen.queryByTestId('typed-entry-preview'), null);
  await act(async () => { fireEvent.keyDown(screen.getByLabelText('Search commands or enter a transaction'), { key: 'Enter' }); });
  assert.equal(closed, 0, 'Enter on a refused write sentence does nothing');
  const project = await type('new project: Harbour');
  assert.doesNotMatch(project, /Instant Command Execution/i);
});
