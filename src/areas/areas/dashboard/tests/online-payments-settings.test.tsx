/** LB-04: Settings → Get paid online. What it says and offers in each state, and what it sends. */
import './helpers/dom';
import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { markComponentCollectionsLoaded, setComponentWorkspace } from './helpers/componentFixtures';
import { makeChartAccount } from './fixtures';
import { useAuthStore } from '../stores/useAuthStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import OnlinePaymentsSettings from '../components/platform/settings/OnlinePaymentsSettings';

const accounts = [
  makeChartAccount({ id: 'bank', name: 'Checking', type: 'asset', category: 'Cash' }),
  makeChartAccount({ id: 'clearing', name: 'Stripe Clearing', type: 'asset', category: 'Cash' }),
  makeChartAccount({ id: 'fees', name: 'Bank fees', type: 'expense' }),
  makeChartAccount({ id: 'rev', name: 'Sales', type: 'income' }),
];
const connection = (over: Record<string, unknown> = {}) => ({ id: 'c1', provider: 'stripe', status: 'connected', externalAccountId: 'acct_1', metadata: { chargesEnabled: true, payoutsEnabled: true, payoutBankAccountId: 'bank', feeAccountId: 'fees', revenueAccountId: 'rev' }, ...over });
let status: Record<string, unknown>;
let sent: Array<{ path: string; body: Record<string, unknown> }>;
let answer: (path: string) => unknown;

beforeEach(() => {
  sent = [];
  status = { connections: [], paymentsReady: true };
  answer = () => ({ data: { connection: connection() } });
  globalThis.fetch = (async (input, init) => {
    const path = String(input);
    if (path.includes('/api/v1/integrations')) return Response.json(status);
    sent.push({ path, body: JSON.parse(String(init?.body || '{}')) as Record<string, unknown> });
    return Response.json(answer(path));
  }) as typeof fetch;
  useAuthStore.setState({ workspaces: [setComponentWorkspace('owner', 'USD')] });
  markComponentCollectionsLoaded('accounts');
  useLedgerStore.setState({ accounts });
});
afterEach(() => { cleanup(); window.history.replaceState(null, '', '/'); });

const value = (label: string) => (screen.getByLabelText(label) as HTMLSelectElement).value;
const press = (name: string) => act(async () => { fireEvent.click(screen.getByRole('button', { name })); });

test('before payments open it says so, and offers nothing that cannot work', async () => {
  status = { connections: [], paymentsReady: false };
  render(<OnlinePaymentsSettings />);
  assert.ok(await screen.findByText(/Online payments are not open yet/));
  assert.equal(screen.queryByRole('button'), null);
});

test('connecting asks for the accounts first, suggests what it can, and sends them', async () => {
  answer = () => ({ data: { onboardingUrl: 'about:blank#stripe', connection: connection({ status: 'pending_auth' }) } });
  render(<OnlinePaymentsSettings />);
  const button = await screen.findByRole('button', { name: 'Connect with Stripe' }) as HTMLButtonElement;
  assert.equal(button.disabled, true, 'the bank account is the person\'s choice');
  assert.deepEqual([value('Fees go to'), value('Other Stripe sales go to')], ['fees', 'rev']);
  assert.equal(screen.queryByRole('option', { name: 'Stripe Clearing' }), null, 'a payout does not go to the account it leaves');
  fireEvent.change(screen.getByLabelText('Bank account Stripe pays into'), { target: { value: 'bank' } });
  fireEvent.change(screen.getByLabelText('Country of the business'), { target: { value: 'CA' } });
  await press('Connect with Stripe');
  const input = sent[0].body.input as Record<string, string>;
  assert.deepEqual([input.country, input.payoutBankAccountId, input.feeAccountId, input.revenueAccountId], ['CA', 'bank', 'fees', 'rev']);
  assert.match(input.returnUrl, /\?stripe=return#settings$/);
});

test('connected: it says customers can pay, and the accounts can be changed here', async () => {
  status = { connections: [connection()], paymentsReady: true, canBePaidOnline: true };
  useLedgerStore.setState({ accounts: [...accounts, makeChartAccount({ id: 'bank2', name: 'Savings', type: 'asset', category: 'Cash' })] });
  render(<OnlinePaymentsSettings />);
  assert.ok(await screen.findByText('Ready. Customers can pay your invoices online.'));
  assert.equal(screen.queryByRole('button', { name: 'Continue in Stripe' }), null);
  fireEvent.change(screen.getByLabelText('Bank account Stripe pays into'), { target: { value: 'bank2' } });
  await press('Save accounts');
  assert.deepEqual(sent[0].body.input, { connectionId: 'c1', payoutBankAccountId: 'bank2', feeAccountId: 'fees', revenueAccountId: 'rev' });
});

test('back from Stripe it asks for the state now; unfinished says what is missing', async () => {
  window.history.replaceState(null, '', '/?stripe=return#settings');
  const unfinished = { connections: [connection({ status: 'pending_auth', metadata: { chargesEnabled: false } })], paymentsReady: true };
  status = unfinished;
  answer = () => { status = { connections: [connection()], paymentsReady: true, canBePaidOnline: true }; return { data: {} }; };
  render(<OnlinePaymentsSettings />);
  assert.ok(await screen.findByText('Ready. Customers can pay your invoices online.'));
  assert.match(sent[0].path, /stripeconnectrefresh/);
  assert.equal(window.location.search, '', 'a reload does not ask again');
  assert.equal(window.location.hash, '#settings');
  cleanup(); sent = []; status = unfinished;
  render(<OnlinePaymentsSettings />);
  assert.ok(await screen.findByText(/Not finished/));
  assert.ok(screen.getByRole('button', { name: 'Continue in Stripe' }));
  assert.equal(sent.length, 0);
});

test('someone who cannot change it is told who can; a failed load can be tried again', async () => {
  useAuthStore.setState({ workspaces: [setComponentWorkspace('viewer', 'USD')] });
  render(<OnlinePaymentsSettings />);
  assert.ok(screen.getByText('An owner or accountant can set this up.'));
  cleanup();
  useAuthStore.setState({ workspaces: [setComponentWorkspace('owner', 'USD')] });
  const works = globalThis.fetch;
  globalThis.fetch = (async () => Response.json({ message: 'no' }, { status: 500 })) as typeof fetch;
  render(<OnlinePaymentsSettings />);
  assert.ok(await screen.findByRole('alert'));
  globalThis.fetch = works;
  await press('Try again');
  await waitFor(() => assert.ok(screen.getByRole('button', { name: 'Connect with Stripe' })));
});

test('only the owner connects Stripe; an accountant chooses the accounts of one that is connected', async () => {
  useAuthStore.setState({ workspaces: [setComponentWorkspace('accountant', 'USD')] });
  render(<OnlinePaymentsSettings />);
  assert.ok(await screen.findByText(/Only the owner can connect the Stripe account/));
  assert.equal(screen.queryByRole('button'), null);
  cleanup();
  status = { connections: [connection({ status: 'pending_auth', metadata: { chargesEnabled: false } })], paymentsReady: true };
  render(<OnlinePaymentsSettings />);
  assert.ok(await screen.findByRole('button', { name: 'Save accounts' }));
  assert.equal(screen.queryByRole('button', { name: 'Continue in Stripe' }), null, 'Stripe asks for the bank details there');
});

test('Stripe is done but customers still cannot pay: it never says ready', async () => {
  for (const [state, text] of [[{ paymentsReady: false }, /online payments are not open yet/], [{ paymentsReady: true }, /more than one Stripe account/]] as const) {
    status = { connections: [connection()], canBePaidOnline: false, ...state };
    render(<OnlinePaymentsSettings />);
    assert.ok(await screen.findByText(text));
    assert.equal(screen.queryByText(/^Ready/), null);
    cleanup();
  }
});

test('Stripe cannot be asked after coming back: what is saved is shown, with a way to check again', async () => {
  window.history.replaceState(null, '', '/?stripe=return#settings');
  status = { connections: [connection({ status: 'pending_auth', metadata: { chargesEnabled: false } })], paymentsReady: true };
  const works = globalThis.fetch;
  globalThis.fetch = (async (input, init) => (String(input).includes('stripeconnectrefresh') ? Response.json({ message: 'no' }, { status: 502 }) : works(input, init))) as typeof fetch;
  render(<OnlinePaymentsSettings />);
  assert.ok(await screen.findByText(/Not finished/));
  assert.ok(screen.getByRole('button', { name: 'Check again' }));
});

test('another company never shows the last one\'s Stripe account, not even from a late answer', async () => {
  status = { connections: [connection({ externalAccountId: 'acct_first' })], paymentsReady: true, canBePaidOnline: true };
  render(<OnlinePaymentsSettings />);
  assert.ok(await screen.findByText('acct_first'));
  let late = () => {};
  const works = globalThis.fetch;
  globalThis.fetch = (async (input, init) => { if (String(input).includes('stripeconnectrefresh')) await new Promise<void>(done => { late = done; }); return works(input, init); }) as typeof fetch;
  await press('Check again');
  status = { connections: [], paymentsReady: true };
  const ws = useAuthStore.getState().workspaces[0];
  act(() => { useAuthStore.setState({ workspaces: [ws, { ...ws, id: 'second' }], currentWorkspaceId: 'second' }); });
  assert.equal(screen.queryByText('acct_first'), null);
  await act(async () => { late(); });
  assert.ok(await screen.findByRole('button', { name: 'Connect with Stripe' }));
  assert.equal(screen.queryByText('acct_first'), null);
});
