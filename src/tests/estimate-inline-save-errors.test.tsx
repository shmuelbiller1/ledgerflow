import './helpers/dom';
import { inputMoney } from './helpers/currencyExpectations';
import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { cleanup, fireEvent, render, waitFor, within } from '@testing-library/react';
import { markComponentCollectionsLoaded, setComponentWorkspace } from './helpers/componentFixtures';
import { makeCustomer } from './fixtures';
import { useLedgerStore } from '../stores/useLedgerStore';
import { getSupabase } from '../lib/db/client';
import EstimatesView from '../components/sales/EstimatesView';

function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

beforeEach(() => {
  setComponentWorkspace();
  markComponentCollectionsLoaded('customers', 'estimates');
  useLedgerStore.setState({ customers: [makeCustomer({ name: 'Acme Corp' })], estimates: [] });
});
afterEach(async () => { cleanup(); await getSupabase().auth.dispose(); });

test('an invalid estimate line shows a lasting error beside the lines and keeps the typed values', async () => {
  const calls: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    calls.push(url);
    if (url.endsWith('/next-number')) return json(200, { number: 'EST-2026-7' });
    if (url.includes('/commands/estimate.save')) return json(200, { status: 'success', data: { id: 'est-1' } });
    return json(200, {});
  }) as typeof fetch;
  const view = render(<EstimatesView />);
  fireEvent.click(view.getByRole('button', { name: 'New Estimate' }));
  fireEvent.change(view.getByLabelText('Customer *'), { target: { value: 'cust-1' } });
  fireEvent.click(view.getByRole('button', { name: /^Add lines/ }));
  fireEvent.change(view.getByLabelText('Item or description, line 1'), { target: { value: 'Design work' } });
  fireEvent.click(view.getByRole('button', { name: 'Save Estimate' }));

  const form = view.getByRole('button', { name: 'Save Estimate' }).closest('form')!;
  const alert = await within(form).findByRole('alert');
  assert.match(alert.textContent || '', /Enter the price of Design work/);
  assert.equal((view.getByLabelText('Item or description, line 1') as HTMLInputElement).value, 'Design work');
  assert.equal(calls.some(url => url.endsWith('/next-number')), false, 'an invalid line must not ask for a number');

  fireEvent.change(view.getByLabelText(/^Price, line 1/), { target: { value: inputMoney(10000) } });
  fireEvent.click(view.getByRole('button', { name: 'Save Estimate' }));
  await waitFor(() => assert.ok(calls.some(url => url.includes('/commands/estimate.save'))));
  await waitFor(() => assert.equal(view.queryByRole('button', { name: 'Save Estimate' }), null));
});

test('a failed next-number call shows a lasting error in the form and keeps the typed values', async () => {
  const calls: string[] = [];
  let numberFails = true;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    calls.push(url);
    if (url.endsWith('/next-number')) {
      return numberFails
        ? json(503, { error: 'Numbering service is unavailable' })
        : json(200, { number: 'EST-2026-7' });
    }
    if (url.includes('/commands/estimate.save')) return json(200, { status: 'success', data: { id: 'est-1' } });
    return json(200, {});
  }) as typeof fetch;
  const typedAmount = inputMoney(12345);
  const view = render(<EstimatesView />);
  fireEvent.click(view.getByRole('button', { name: 'New Estimate' }));
  fireEvent.change(view.getByLabelText('Customer *'), { target: { value: 'cust-1' } });
  fireEvent.change(view.getByLabelText(/^Amount \(/), { target: { value: typedAmount } });
  fireEvent.change(view.getByLabelText('Description / Project Scope'), { target: { value: 'Keep this description' } });
  fireEvent.click(view.getByRole('button', { name: 'Save Estimate' }));

  const form = view.getByRole('button', { name: 'Save Estimate' }).closest('form')!;
  const alert = await within(form).findByRole('alert');
  assert.match(alert.textContent || '', /Not saved: no estimate number/);
  assert.equal((view.getByLabelText('Customer *') as HTMLSelectElement).value, 'cust-1');
  assert.equal((view.getByLabelText(/^Amount \(/) as HTMLInputElement).value, typedAmount);
  assert.equal((view.getByLabelText('Description / Project Scope') as HTMLInputElement).value, 'Keep this description');
  assert.equal(calls.some(url => url.includes('/commands/estimate.save')), false, 'nothing is saved without a number');
  await waitFor(() => assert.equal((view.getByRole('button', { name: 'Save Estimate' }) as HTMLButtonElement).disabled, false));

  numberFails = false;
  fireEvent.click(view.getByRole('button', { name: 'Save Estimate' }));
  await waitFor(() => assert.ok(calls.some(url => url.includes('/commands/estimate.save'))));
  await waitFor(() => assert.equal(view.queryByRole('button', { name: 'Save Estimate' }), null));
});
