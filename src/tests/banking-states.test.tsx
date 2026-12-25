/**
 * D-88: the Banking screen's three states, each with one action.
 *  - while the chart of accounts is on its way: LoadingState (its actions stay usable);
 *  - the chart could not be read: what failed and "Try again", which asks for it again;
 *  - nothing yet: EmptyState with the one control that fills the screen (connect a bank);
 *  - the connections list itself: loading, and a failed read with its own "Try again".
 */
import './helpers/dom';
import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import Banking from '../components/banking/Banking';
import ConnectedBanks from '../components/banking/ConnectedBanks';
import { useDataNeedsStore } from '../stores/useDataNeedsStore';
import { useAuthStore } from '../stores/useAuthStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import { useUIStore } from '../stores/useUIStore';
import { getSupabase } from '../lib/db/client';
import { formatCurrency } from '../lib/utils';
import { setComponentWorkspace } from './helpers/componentFixtures';
import { stubFetch } from './helpers/dom';
import { makeChartAccount } from './fixtures';
import type { ChartAccount } from '../types';

const bankAccount = (overrides?: Partial<ChartAccount>) => makeChartAccount({ id: 'bank-1', name: 'Operating Checking', type: 'asset', subtype: 'bank', ...overrides });

beforeEach(() => {
  setComponentWorkspace();
  stubFetch(200, { banks: [] });
  useLedgerStore.setState({ accounts: [], transactions: [] });
  useDataNeedsStore.setState({ asked: [], loaded: {}, failed: {}, loadedWorkspaceId: null });
});
afterEach(async () => { cleanup(); await getSupabase().auth.dispose(); });

test('while the chart of accounts loads, the screen says so and its actions stay reachable', () => {
  render(<Banking />);
  assert.ok(screen.getAllByRole('status').some(el => /Loading bank accounts/.test(el.textContent || '')));
  assert.ok(screen.getByRole('button', { name: 'Import statement' }), 'the header actions are not blocked by the loading state');
});

test('a chart of accounts that could not be read says what failed and offers one action, "Try again"', async () => {
  useDataNeedsStore.setState({ failed: { accounts: 'network unreachable' } });
  render(<Banking />);
  const alert = screen.getByRole('alert');
  assert.match(alert.textContent || '', /couldn't load your bank accounts/);
  assert.equal(screen.queryByRole('button', { name: 'Sync Feed' }), null);
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Try again' })); });
  assert.equal(useDataNeedsStore.getState().failed.accounts, undefined, 'the retry asks for the accounts again');
  assert.ok(screen.getAllByRole('status').some(el => /Loading bank accounts/.test(el.textContent || '')), 'and the screen goes back to loading');
});

test('a demo (no database) is never left waiting: it shows the empty state at once', () => {
  useAuthStore.setState({ isGuest: true, user: null, currentWorkspaceId: 'demo' });
  render(<Banking />);
  assert.equal(screen.queryAllByRole('status').length, 0, 'nothing is "loading" without a database');
  assert.ok(screen.getByText('No bank accounts yet'));
});

test('no bank accounts yet: one empty state and the one control that fills it', () => {
  useDataNeedsStore.setState({ loaded: { accounts: true } });
  render(<Banking />);
  assert.ok(screen.getByText('No bank accounts yet'));
  assert.match(screen.getByText(/Connect a bank to bring its transactions in/).textContent || '', /import a statement/);
  const actions = screen.getAllByRole('button').filter(b => !['Import statement', 'Money in', 'Money out', 'Transfer Funds', 'Make deposit'].includes(b.textContent?.trim() || ''));
  assert.deepEqual(actions.map(b => b.textContent?.trim()), ['Connect Bank'], 'exactly one action in the empty state');
});

test('with a bank account and no connection, the card shows its code and balance, and nothing pretends to sync', async () => {
  useDataNeedsStore.setState({ loaded: { accounts: true } });
  useLedgerStore.setState({ accounts: [bankAccount({ code: '1010', openingBalanceCents: 123_456 } as Partial<ChartAccount>)] });
  render(<Banking />);
  // the store works the balances out a moment (10 ms) after the accounts arrive
  assert.ok(await screen.findByText('Balance in the books'));
  assert.ok(screen.getByText('Operating Checking'));
  assert.ok(screen.getByText('Acct 1010'));
  assert.ok(screen.getByText(formatCurrency(123_456, useAuthStore.getState().workspaces[0].currency).replace(/\s/g, ' ')), 'in the books\' own currency');
  assert.equal(screen.queryByRole('button', { name: /Sync Feed/ }), null);
  assert.equal(screen.queryByText('Ready'), null);
  assert.equal(screen.queryByText('No bank accounts yet'), null);
});

test('a balance of entries that are only partly loaded is not shown', () => {
  useDataNeedsStore.setState({ loaded: { accounts: true } });
  useLedgerStore.setState({ accounts: [bankAccount()], computedAccounts: [bankAccount({ balanceCents: 5 })], truncatedCollections: { transactions: true } });
  render(<Banking />);
  assert.equal(screen.queryByText('Balance in the books'), null);
  useLedgerStore.setState({ truncatedCollections: {} });
});

test('a connected bank is synced by its own id, and the list of connections is read again', async () => {
  useDataNeedsStore.setState({ loaded: { accounts: true } });
  useLedgerStore.setState({ accounts: [bankAccount()] });
  const sent: unknown[] = [];
  let listed = 0;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input).includes('/api/v1/plaid/sync')) { sent.push(JSON.parse(String(init?.body))); return new Response(JSON.stringify({ success: true, synced: 3 }), { status: 200 }); }
    if (String(input).includes('/api/v1/plaid/banks')) listed++;
    return new Response(JSON.stringify({ banks: [{ id: 'conn-1', institutionName: 'First Harbor', status: 'active' }, { id: 'conn-2', institutionName: 'Old Mill', status: 'login_required' }] }), { status: 200 });
  }) as typeof fetch;
  render(<Banking />);
  const sync = await screen.findByRole('button', { name: /Sync Feed First Harbor/ });
  assert.equal(screen.queryByRole('button', { name: /Sync Feed Old Mill/ }), null, 'one that needs a new sign-in offers that instead');
  await act(async () => { fireEvent.click(sync); });
  await act(async () => {});
  assert.deepEqual(sent.map(body => (body as { bankIds?: unknown }).bankIds), [['conn-1']]);
  assert.ok(!('accountId' in (sent[0] as object)));
  assert.equal(listed, 2);
});

test('the connections list shows a loading state, and a failed read offers "Try again" that reads again', async () => {
  let finish: ((value: Response) => void) | undefined;
  const asked: string[] = [];
  globalThis.fetch = ((input: RequestInfo | URL) => {
    asked.push(String(input));
    return new Promise<Response>(resolve => { finish = resolve; });
  }) as typeof fetch;
  render(<ConnectedBanks />);
  await act(async () => {}); // the request starts after the signed-in token resolves
  assert.match(screen.getByRole('status').textContent || '', /Loading bank connections/);
  await act(async () => { finish?.(new Response(JSON.stringify({ banks: [] }), { status: 500 })); });
  const alert = screen.getByRole('alert');
  assert.match(alert.textContent || '', /couldn't check your bank connections/);
  assert.match(alert.textContent || '', /could not list your bank connections/);
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Try again' })); });
  assert.equal(asked.length, 2, 'Try again asks the server once more');
  assert.match(screen.getByRole('status').textContent || '', /Loading bank connections/);
});

test('the connections list renders nothing when the workspace has no connections', async () => {
  render(<ConnectedBanks />);
  await act(async () => {});
  assert.equal(document.querySelector('[aria-labelledby="connected-banks-title"]'), null);
  assert.equal(screen.queryByRole('alert'), null);
});

test('guest import refusal is explained beside the disabled action without granting access', () => {
  useAuthStore.setState({ isGuest: true, user: null, currentWorkspaceId: 'demo' });
  useUIStore.setState({ isImporterOpen: false });
  render(<Banking />);
  const button = screen.getByRole('button', { name: 'Import statement' }) as HTMLButtonElement;
  assert.equal(button.disabled, true);
  const explanation = document.getElementById(button.getAttribute('aria-describedby')!);
  assert.match(explanation?.textContent || '', /Guest and viewer sessions cannot import bank data/);
  fireEvent.click(button);
  assert.equal(useUIStore.getState().isImporterOpen, false);
});

test('stale-async: a bank sync that answers after the books changed says nothing in the new books', async t => {
  const { toast } = await import('sonner');
  const said: string[] = [];
  for (const kind of ['success', 'info', 'warning', 'error'] as const) t.mock.method(toast, kind, (message: string) => { said.push(String(message)); return kind; });
  useDataNeedsStore.setState({ loaded: { accounts: true } });
  useLedgerStore.setState({ accounts: [bankAccount()] });
  let answer: ((r: Response) => void) | undefined;
  globalThis.fetch = (async (input: RequestInfo | URL) => String(input).includes('/api/v1/plaid/sync')
    ? new Promise<Response>(resolve => { answer = resolve; })
    : new Response(JSON.stringify({ banks: [{ id: 'conn-1', institutionName: 'Old Books Bank', status: 'active' }] }), { status: 200 })) as typeof fetch;
  render(<Banking />);
  // found first, clicked after: inside act() the list of banks cannot be drawn while the test waits for it
  const sync = await screen.findByRole('button', { name: /Sync Feed/ });
  await act(async () => { fireEvent.click(sync); });
  await act(async () => {});
  assert.ok(answer, 'the sync was asked for');
  // the person moves to other books while the bank answers
  act(() => { useAuthStore.setState({ currentWorkspaceId: 'other-books' }); });
  await act(async () => {
    answer!(new Response(JSON.stringify({ success: true, needsReconnect: [{ bankId: 'b1', institutionName: 'Late Answer Bank' }], failed: ['x'] }), { status: 200 }));
  });
  await act(async () => {});
  assert.equal(screen.queryByText(/Late Answer Bank/), null, 'the other books\' reconnect list is not shown here');
  assert.deepEqual(said, [], 'no toast about the other books\' sync');
});
