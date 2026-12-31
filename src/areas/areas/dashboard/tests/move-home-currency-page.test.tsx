/** Settings → Currencies: a business moves to another home currency. The person confirms the rates, sees what crosses, and only then opens the new books. */
import './helpers/dom';
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import MovedBooksBanner from '../components/layout/MovedBooksBanner';
import MoveHomeCurrency from '../components/platform/settings/MoveHomeCurrency';
import { useAuthStore } from '../stores/useAuthStore';
import { setComponentWorkspace } from './helpers/componentFixtures';

const realFetch = globalThis.fetch;
afterEach(() => { cleanup(); globalThis.fetch = realFetch; });
const answer = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const button = (name: string | RegExp) => screen.getByRole('button', { name, hidden: true }) as HTMLButtonElement;
const press = async (name: string) => { await act(async () => { fireEvent.click(button(name)); }); };
const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const owner = () => {
  setComponentWorkspace('owner', 'USD');
  const { workspaces, user } = useAuthStore.getState();
  useAuthStore.setState({ workspaces: workspaces.map(w => ({ ...w, uid: user!.uid })) });
};

test('a missing rate is asked for, then the person sees both sides and opens the new books', async () => {
  owner();
  const sent: Array<[string, Record<string, unknown>]> = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    if (path.includes('/currency/')) return answer({ quotes: path.includes('source=USD') ? { USDEUR: 0.9 } : {} });
    if (!path.includes('movecurrency')) return answer({ status: 'success', data: {} });
    const asked = JSON.parse(String(init?.body)).input as { rates: Record<string, number> };
    const step = path.endsWith('/preview') ? 'preview' : 'run';
    sent.push([step, asked]);
    if (!asked.rates.GBP) return answer({ status: 'error', code: 'CONFLICT', message: 'No', details: { blockers: ['rate'], missingRates: ['GBP'] } }, 409);
    if (step === 'run') return answer({ status: 'success', data: { newWorkspaceId: 'new-books', name: 'Harbour Bakery (EUR)' } });
    return answer({ status: 'success', preview: { title: '', lines: [], counts: { records: 12, documents: 2, oldNetCents: 163500, newNetCents: 147250, recurring: 1, budgets: 0 } } });
  }) as typeof fetch;
  render(<><MovedBooksBanner /><MoveHomeCurrency /></>);
  assert.equal(button('Check what would cross').disabled, true, 'nothing is chosen for the person');
  type('The new currency', 'EUR');
  type('First day in the new currency', '2027-01-01');
  await waitFor(() => assert.equal((screen.getByLabelText('1 USD in EUR') as HTMLInputElement).value, '0.9'));
  await press('Check what would cross');
  await waitFor(() => assert.ok(screen.getByText('Fill in the missing exchange rates, then check again.')));
  assert.equal((screen.getByLabelText('1 GBP in EUR') as HTMLInputElement).value, '', 'a rate the service does not have is never made up');
  assert.equal(button('Check what would cross').disabled, true);
  type('1 GBP in EUR', '1.15');
  await press('Check what would cross');
  await waitFor(() => assert.ok(screen.getByText('€1,472.50')));
  assert.ok(screen.getByText('$1,635.00'));
  assert.ok(screen.getByText(/people’s access, bank connections, recurring invoices and bills\.$/));
  // another day needs another look
  type('First day in the new currency', '2027-02-01');
  assert.equal(screen.queryByText('€1,472.50'), null);
  await waitFor(() => assert.equal(button('Check what would cross').disabled, false));
  await press('Check what would cross');
  await waitFor(() => button('Open the new books in EUR'));
  await press('Open the new books in EUR');
  await waitFor(() => assert.ok(screen.getAllByText(/These books are read only\. Since Feb 01, 2027/).length));
  assert.deepEqual(sent.at(-1), ['run', { from: 'USD', to: 'EUR', date: '2027-02-01', rates: { USD: 0.9, GBP: 1.15 } }]);
  await press('Open the new books');
  assert.equal(useAuthStore.getState().currentWorkspaceId, 'new-books');
  await waitFor(() => assert.ok(screen.getByText(/These books continue/)));
  await press('Open the old books');
  assert.notEqual(useAuthStore.getState().currentWorkspaceId, 'new-books');
});

test('an open credit says how much is not on an invoice, and there is no button to go on', async () => {
  owner();
  globalThis.fetch = (async (input: RequestInfo | URL) => (String(input).includes('/currency/') ? answer({ quotes: { USDEUR: 0.9 } })
    : answer({ status: 'error', code: 'CONFLICT', message: 'No', details: { blockers: ['receivables', 'stock'], missingRates: [], receivablesGapCents: -2500 } }, 409))) as typeof fetch;
  render(<MoveHomeCurrency />);
  type('The new currency', 'EUR');
  await waitFor(() => assert.equal(button('Check what would cross').disabled, false));
  await press('Check what would cross');
  await waitFor(() => assert.ok(screen.getByText(/The difference is -\$25\.00/)));
  assert.ok(screen.getByText(/There is stock on hand/));
  assert.equal(screen.queryByRole('button', { name: /Open the new books/, hidden: true }), null);
});

test('others read who can do it', () => {
  setComponentWorkspace('accountant', 'USD');
  render(<MoveHomeCurrency />);
  assert.ok(screen.getByText('Only the person whose account these books belong to can move them.'));
  assert.equal(screen.queryByLabelText('The new currency'), null);
});
