/** Settings → Currencies: an owner sees before and after, then corrects a home currency picked wrong; a refusal is said in plain words. */
import './helpers/dom';
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import CorrectHomeCurrency from '../components/platform/settings/CorrectHomeCurrency';
import { useAuthStore } from '../stores/useAuthStore';
import { setComponentWorkspace } from './helpers/componentFixtures';

const realFetch = globalThis.fetch;
afterEach(() => { cleanup(); globalThis.fetch = realFetch; });
const answer = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const home = () => useAuthStore.getState().workspaces[0].currency;
const pick = (code: string) => fireEvent.change(screen.getByLabelText('The right currency'), { target: { value: code } });
const press = async (name: string) => { await act(async () => { fireEvent.click(screen.getByRole('button', { name, hidden: true })); }); };

test('the owner checks, reads what changes, and only then corrects it', async () => {
  setComponentWorkspace('owner', 'USD');
  const sent: Array<[string, unknown]> = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    if (path.includes('correctcurrency')) sent.push([path.endsWith('/preview') ? 'preview' : 'run', JSON.parse(String(init?.body)).input]);
    return answer(path.endsWith('/preview') ? { status: 'success', preview: { title: '', lines: [], counts: { records: 12, sentInvoices: 1, matching: 1 } } } : { status: 'success', data: {} });
  }) as typeof fetch;
  render(<CorrectHomeCurrency />);
  assert.equal((screen.getByRole('button', { name: 'Check what would change', hidden: true }) as HTMLButtonElement).disabled, true, 'nothing is suggested');
  assert.equal(screen.queryByRole('option', { name: 'USD', hidden: true }), null);
  pick('EUR');
  await press('Check what would change');
  await waitFor(() => assert.ok(screen.getByText('12 records change their currency name.')));
  assert.ok(screen.getByText('1 invoice was already sent in USD. Tell that customer.'));
  assert.ok(screen.getByText(/Turn it on again with an amount in EUR/));
  assert.equal(home(), 'USD');
  // another choice needs another look
  pick('GBP');
  assert.equal(screen.queryByText('12 records change their currency name.'), null);
  pick('EUR');
  await press('Check what would change');
  await waitFor(() => assert.ok(screen.getByRole('button', { name: 'Correct it to EUR', hidden: true })));
  await press('Correct it to EUR');
  await waitFor(() => assert.equal(home(), 'EUR'));
  assert.deepEqual(sent, [['preview', { from: 'USD', to: 'EUR' }], ['preview', { from: 'USD', to: 'EUR' }], ['run', { from: 'USD', to: 'EUR' }]]);
});

test('books that show the old currency was right say why, and offer no button to go on', async () => {
  setComponentWorkspace('owner', 'USD');
  globalThis.fetch = (async () => answer({ status: 'error', code: 'CONFLICT', message: 'No', details: { blockers: ['otherCurrency', 'closed'], currencies: ['CAD', 'GBP'] } }, 409)) as typeof fetch;
  render(<CorrectHomeCurrency />);
  pick('EUR');
  await press('Check what would change');
  await waitFor(() => assert.ok(screen.getByText('Something is recorded in another currency: CAD, GBP.')));
  assert.ok(screen.getByText(/A month is closed/));
  assert.ok(screen.getByText(/Did the business move to another currency/));
  assert.equal(screen.queryByRole('button', { name: /Correct it to/, hidden: true }), null);
  assert.equal(home(), 'USD');
});

test('others read that only an owner can do it', () => {
  setComponentWorkspace('accountant', 'USD');
  render(<CorrectHomeCurrency />);
  assert.ok(screen.getByText('Only an owner of these books can correct it.'));
  assert.equal(screen.queryByLabelText('The right currency'), null);
});
