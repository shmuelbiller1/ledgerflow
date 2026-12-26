/**
 * P4.2 list screens: empty, filtered-to-nothing and failed-load states.
 *
 * Focused regression cases for the faults found on the local walk:
 *  - Ledger & Journal failed load showed "No accounts yet" and an endless "Loading journal entries…"
 *    with no notice or Try again;
 *  - Payments search hid the distinction from a truly empty register and showed "No payments recorded";
 *  - Estimates filtered to nothing showed the bare "Nothing here.";
 *  - Chart of Accounts filtered to nothing showed only the table headers;
 *  - Inventory showed the grid's "Nothing here yet" under its failed-load notice.
 */
import './helpers/dom';
import test, { afterEach, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import Ledger from '../components/ledger/Ledger';
import ChartOfAccountsView from '../components/ledger/ChartOfAccountsView';
import EstimatesView from '../components/sales/EstimatesView';
import PaymentsView from '../components/finance/PaymentsView';
import Inventory from '../components/inventory/Inventory';
import { useDataNeedsStore } from '../stores/useDataNeedsStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import { useUIStore } from '../stores/useUIStore';
import { getSupabase } from '../lib/db/client';
import type { LedgerKey } from '../lib/ledgerCollections';
import type { Estimate } from '../types';
import { makeChartAccount, makePayment } from './fixtures';
import { markComponentCollectionsLoaded, setComponentWorkspace } from './helpers/componentFixtures';
import { forgetKeptLists } from '../lib/keptLists';

const realFetch = globalThis.fetch;
let inventoryStatus = 200;

beforeEach(() => {
  inventoryStatus = 200;
  forgetKeptLists();
  useUIStore.setState({ activeTab: 'dashboard' });
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes('/rest/v1/inventory')) {
      if (inventoryStatus >= 400) {
        return new Response(JSON.stringify({ message: 'Simulated load failure' }), { status: inventoryStatus, headers: { 'content-type': 'application/json' } });
      }
      return new Response('[]', { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (url.includes('/rest/v1/')) return new Response('[]', { status: 200, headers: { 'content-type': 'application/json' } });
    if (url.includes('/api/')) return new Response(JSON.stringify({ status: 'error', error: 'unavailable in this test' }), { status: 503, headers: { 'content-type': 'application/json' } });
    return new Response(JSON.stringify({}), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  const workspace = setComponentWorkspace();
  useLedgerStore.setState({
    transactions: [], accounts: [], journalEntries: [], bankLines: [], reconciliations: [],
    invoices: [], bills: [], customers: [], vendors: [], payments: [], creditNotes: [], vendorCredits: [],
    estimates: [], recurring: [], auditLogs: [], budgets: [], inventory: [], assets: [], loans: [], projects: [],
  });
  markComponentCollectionsLoaded(
    'transactions', 'accounts', 'customers', 'vendors', 'invoices', 'creditNotes', 'payments',
    'bills', 'vendorCredits', 'recurring', 'bankLines', 'reconciliations', 'journalEntries', 'taxRates',
    'estimates', 'auditLogs', 'budgets', 'assets', 'loans', 'projects', 'inventory', 'autoRules',
  );
  useDataNeedsStore.setState({ loadedWorkspaceId: workspace.id });
});

afterEach(async () => {
  cleanup();
  globalThis.fetch = realFetch;
  inventoryStatus = 200;
  getSupabase().realtime.disconnect();
  await getSupabase().auth.dispose();
});

function dataNotice(): HTMLElement | undefined {
  return screen.queryAllByRole('status').find(el => el.matches('[data-screen-data-notice]'));
}

async function failCollections(...keys: LedgerKey[]) {
  await act(async () => {
    for (const key of keys) useDataNeedsStore.getState().markFailed(key, 'Could not reach the server.', new TypeError('Failed to fetch'));
  });
}

const money = (cents: number) => `$${(cents / 100).toFixed(2)}`;

describe('P4.2 list screens: empty, filtered and failed-load states', () => {
  test('Ledger & Journal: a failed accounts/entries load is named, never "No accounts yet" or an endless loading line, and Try again works', async () => {
    // the first-load failure: these two collections never arrived
    useDataNeedsStore.setState(state => ({ loaded: { ...state.loaded, accounts: false, transactions: false } }));
    render(<Ledger />);
    await failCollections('accounts', 'transactions');
    const notice = dataNotice();
    assert.ok(notice, 'the shared failed-load notice is shown');
    assert.match(notice!.textContent || '', /Couldn't load accounts and entries/);
    await screen.findByRole('table', { name: 'Chart of accounts' });
    assert.equal(screen.queryByText('No accounts yet'), null, 'a failed chart is not an empty chart');

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'General Journal' })); });
    await screen.findByText('General journal');
    assert.equal(screen.queryByText('Loading journal entries…'), null, 'a failed load does not spin forever');
    assert.equal(screen.queryByText('No entries match'), null, 'a failed load does not claim no entries');

    await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: 'Try again' })[0]); });
    assert.equal(useDataNeedsStore.getState().failed.accounts, undefined);
    assert.equal(useDataNeedsStore.getState().failed.transactions, undefined);
    assert.equal(dataNotice(), undefined);
  });

  test('Payments: truly empty explains how to start, and a search with no matches says so and clears', async () => {
    render(<PaymentsView />);
    assert.ok(await screen.findByText('No payments recorded'));
    assert.match(screen.getByText(/Payments appear here when you receive money/).textContent || '', /pay a bill in Purchases/);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Go to Sales' })); });
    assert.equal(useUIStore.getState().activeTab, 'sales');
    cleanup();

    useLedgerStore.setState({ payments: [makePayment({ id: 'p1', workspaceId: 'component-workspace', contactId: 'c1', contactName: 'Dana', direction: 'received', status: 'posted', amountCents: 1200, date: '2026-03-01' })] });
    render(<PaymentsView />);
    assert.ok(await screen.findByText('Dana'));
    await act(async () => { fireEvent.change(screen.getByLabelText('Search payments by entity, method, or reference'), { target: { value: 'zzzz-no-match' } }); });
    assert.ok(await screen.findByText('No payments match your search'));
    assert.equal(screen.queryByText('No payments recorded'), null, 'a filter is not an empty register');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Clear search' })); });
    assert.ok(await screen.findByText('Dana'));
  });

  test('Estimates: a status filter that hides every estimate says nothing matched and Show all estimates clears it', async () => {
    const estimate = {
      id: 'e1', workspaceId: 'component-workspace', uid: 'test-user', number: 'EST-1',
      customerId: 'c1', customerName: 'Dana', date: '2026-03-01', expiryDate: '2026-04-01',
      amountCents: 20000, currency: 'USD', status: 'accepted', description: 'Order',
    } as unknown as Estimate;
    useLedgerStore.setState({ estimates: [estimate] });
    render(<EstimatesView />);
    assert.ok(await screen.findByText('#EST-1'));
    const emptyFilter = screen.getByRole('button', { name: /Orders to invoice \(0\)/ });
    await act(async () => { fireEvent.click(emptyFilter); });
    assert.ok(await screen.findByText('No estimates match this filter'));
    assert.equal(screen.queryByText('Nothing here.'), null);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Show all estimates' })); });
    assert.ok(await screen.findByText('#EST-1'));
  });

  test('Chart of Accounts: a search that hides every account says so and offers Clear search', async () => {
    let cleared = 0;
    const account = makeChartAccount({ id: 'a1', workspaceId: 'component-workspace', code: '1000', name: 'Cash', type: 'asset' });
    render(<ChartOfAccountsView accounts={[account]} searchTerm="zzzz-no-match" formatCurrency={money} onDrillDown={() => {}} onDeleteAccount={() => {}} onClearSearch={() => { cleared += 1; }} />);
    assert.ok(await screen.findByText('No accounts match your search'));
    assert.match(screen.getByText('Try another account name or code.').textContent || '', /Try another account name or code/);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Clear search' })); });
    assert.equal(cleared, 1);
  });

  test('Inventory: a failed load keeps its notice and does not show the grid\'s "Nothing here yet"', async () => {
    inventoryStatus = 500;
    render(<Inventory />);
    assert.ok(await screen.findByText('Inventory could not be loaded.'));
    assert.equal(screen.queryByText('Nothing here yet'), null, 'a failed load is not an empty list');
    assert.equal(screen.queryByText('Records you add will appear in this list.'), null);
    inventoryStatus = 200;
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Try again' })); });
    await waitFor(() => assert.ok(screen.getByText('No items yet')));
  });
});
