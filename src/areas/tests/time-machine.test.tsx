/**
 * The Time Machine screen. "Compute Diff" used to answer "0 Delta, 100% synchronized" for any books, and "Merge to
 * Main" said it had merged a what-if into the books and did nothing. Books here: opening bank 100.00; 10 Mar 2026
 * a sale of 250.00; 20 Apr rent of 80.00; a voided sale of 999.00 that never counts.
 */
import { stubFetch } from './helpers/dom';
import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import TimeMachine from '../components/ledger/TimeMachine';
import { useLedgerStore } from '../stores/useLedgerStore';
import { useDataNeedsStore } from '../stores/useDataNeedsStore';
import { useAuthStore } from '../stores/useAuthStore';
import { useScenarioStore } from '../lib/scenarioStore';
import { getSupabase } from '../lib/db/client';

const entry = (id: string, date: string, to: string, from: string, cents: number, status = 'posted') => ({
  id, workspaceId: 'w', date, description: id, status, totalAmountCents: cents,
  lines: [{ accountId: to, amountCents: cents }, { accountId: from, amountCents: -cents }],
});

beforeEach(() => {
  stubFetch(404);
  useAuthStore.setState({ isGuest: true, user: null, currentWorkspaceId: 'w', workspaces: [{ id: 'w', name: 'Books', currency: 'USD' }] as never });
  useDataNeedsStore.setState({ loaded: { accounts: true, transactions: true, scenarios: true } as never });
  useLedgerStore.setState({
    baseCurrency: 'USD',
    accounts: [{ id: 'bank', code: '1000', name: 'Bank', type: 'asset', openingBalanceCents: 10_000 }, { id: 'sales', code: '4000', name: 'Sales', type: 'income' }, { id: 'rent', code: '6000', name: 'Rent', type: 'expense' }] as never,
    transactions: [entry('sale', '2026-03-10', 'bank', 'sales', 25_000), entry('rent', '2026-04-20', 'rent', 'bank', 8_000), entry('gone', '2026-04-21', 'bank', 'sales', 99_900, 'void')] as never,
  });
});
afterEach(async () => { cleanup(); getSupabase().realtime.disconnect(); await getSupabase().auth.dispose(); });

const cells = () => within(screen.getByRole('table')).getAllByRole('row').slice(1).map(row => (row.textContent || ''));

test('two days compared: the balances the entries give, account by account', () => {
  render(<TimeMachine />);
  fireEvent.click(screen.getByRole('button', { name: 'Compare two days' }));
  fireEvent.change(screen.getByLabelText('First day'), { target: { value: '2026-03-31' } });
  fireEvent.change(screen.getByLabelText('Second day'), { target: { value: '2026-04-30' } });
  const rows = cells();
  assert.equal(rows.length, 2, 'Sales did not move, and the void entry does not count');
  assert.match(rows[0], /1000 · Bank\$350\.00\$270\.00-\$80\.00/);
  assert.match(rows[1], /6000 · Rent\$0\.00\$80\.00\$80\.00/);

  fireEvent.change(screen.getByLabelText('Second day'), { target: { value: '2026-04-01' } });
  assert.ok(screen.getByText('No account balance changed between these two days.'));
  fireEvent.change(screen.getByLabelText('Second day'), { target: { value: '2026-03-01' } });
  assert.match(screen.getByRole('alert').textContent || '', /earlier one first/);
});

test('a day in the list opens the comparison from that day', () => {
  render(<TimeMachine />);
  fireEvent.click(screen.getByRole('button', { name: 'Entries by day' }));
  fireEvent.click(screen.getAllByRole('button', { name: 'Compare with today' })[1]);
  assert.equal((screen.getByLabelText('First day') as HTMLInputElement).value, '2026-03-10');
});

test('a what-if in use offers no "merge": planned entries are never posted', () => {
  useScenarioStore.setState({ scenarios: [{ id: 'x', name: 'Hire', description: '', ghosts: [], isActive: true }], activeScenarioId: 'x' });
  render(<TimeMachine />);
  assert.ok(screen.getByText('In use'));
  assert.equal(screen.queryByRole('button', { name: /merge/i }), null);
});
