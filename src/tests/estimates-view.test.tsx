import { stubFetchWithBodies } from './helpers/dom';
import { extrasOf } from '../areas/sales/domain/quoteExtras';
import { TEST_CURRENCY } from './helpers/testCurrency';
import { TEST_DIGITS, expectedMoney, inputMoney, moneyMatcher } from './helpers/currencyExpectations';
import test, { beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { cleanup, fireEvent, render, waitFor, within } from '@testing-library/react';
import { setComponentWorkspace, markComponentCollectionsLoaded } from './helpers/componentFixtures';
import { makeCustomer } from './fixtures';
import { useLedgerStore } from '../stores/useLedgerStore';
import { getSupabase } from '../lib/db/client';
import EstimatesView from '../components/sales/EstimatesView';

beforeEach(() => {
  setComponentWorkspace();
  markComponentCollectionsLoaded('customers', 'estimates');
  useLedgerStore.setState({ customers: [makeCustomer({ name: 'לקוח Acme' })], estimates: [] });
});
afterEach(async () => { cleanup(); await getSupabase().auth.dispose(); });

test('estimate creation preserves mixed-language fields in the persisted request', async () => {
  const calls = stubFetchWithBodies(200, { number: 'EST-2026-1' });
  const view = render(<EstimatesView />);
  assert.ok(view.getByText(/No estimates yet/));
  fireEvent.click(view.getByRole('button', { name: 'New Estimate' }));
  fireEvent.change(view.getByLabelText('Customer *'), { target: { value: 'cust-1' } });
  fireEvent.change(view.getByLabelText(`Amount (${TEST_CURRENCY === 'USD' ? '$' : TEST_CURRENCY}) *`), { target: { value: inputMoney(12_345) } });
  const amount = view.getByLabelText(`Amount (${TEST_CURRENCY === 'USD' ? '$' : TEST_CURRENCY}) *`) as HTMLInputElement;
  const step = TEST_DIGITS === 0 ? '1' : (1 / 10 ** TEST_DIGITS).toFixed(TEST_DIGITS);
  assert.equal(amount.step, step);
  assert.equal(amount.min, step);
  assert.equal(amount.validity.stepMismatch, false, 'a valid currency amount must not be blocked by HTML validation');
  fireEvent.change(view.getByLabelText('Expiration Date'), { target: { value: '2026-12-31' } });
  fireEvent.change(view.getByLabelText('Description / Project Scope'), { target: { value: 'מערכת ERP / פרויקט א' } });
  fireEvent.click(view.getByRole('button', { name: 'Save Estimate' }));
  await waitFor(() => assert.ok(calls.some(c => c.url.includes('/commands/estimate.save'))));
  const request = calls.find(c => c.url.includes('/commands/estimate.save'))!;
  const body = request.body as { workspaceId: string; input: Record<string, unknown> };
  assert.equal(body.workspaceId, body.input.workspaceId ?? 'component-workspace', 'the write is scoped to the open workspace');
  for (const [key, value] of Object.entries({ number: 'EST-2026-1', customerId: 'cust-1', customerName: 'לקוח Acme', amountCents: 12345, expiryDate: '2026-12-31', description: 'מערכת ERP / פרויקט א', status: 'draft' })) assert.equal(body.input[key], value);
  assert.deepEqual(calls.find(c => c.url.endsWith('/next-number'))!.body, { type: 'estimate' });
  await waitFor(() => assert.equal(view.queryByRole('button', { name: 'Save Estimate' }), null));
});

test('a quote with a letter and an optional extra; the extra taken when it becomes an order', async () => {
  const calls = stubFetchWithBodies(200, { number: 'EST-2026-2' });
  const view = render(<EstimatesView />);
  fireEvent.click(view.getByRole('button', { name: 'New Estimate' }));
  fireEvent.change(view.getByLabelText('Customer *'), { target: { value: 'cust-1' } });
  assert.equal(view.queryByRole('button', { name: 'Add optional extras' }), null, 'one amount has no lines to add to');
  fireEvent.click(view.getByRole('button', { name: /^Add lines/ }));
  fireEvent.change(view.getByLabelText('Item or description, line 1'), { target: { value: 'Kitchen' } });
  fireEvent.change(view.getByLabelText(/^Price, line 1/), { target: { value: inputMoney(100_000) } });
  fireEvent.change(view.getByLabelText(/^A few words to the customer/), { target: { value: ' Thank you. ' } });
  fireEvent.click(view.getByRole('button', { name: 'Add optional extras' }));
  const extra = within(view.getByRole('group', { name: 'Optional extras' }));
  fireEvent.change(extra.getByLabelText('Item or description, line 1'), { target: { value: 'Lights' } });
  fireEvent.change(extra.getByLabelText(/^Price, line 1/), { target: { value: inputMoney(8_000) } });
  fireEvent.click(view.getByRole('button', { name: 'Save Estimate' }));
  await waitFor(() => assert.ok(calls.some(c => c.url.includes('/commands/estimate.save'))));
  const { input } = calls.find(c => c.url.includes('/commands/estimate.save'))!.body as { input: Record<string, unknown> };
  assert.deepEqual([input.amountCents, input.coverLetter, input.optionalLines], [100_000, 'Thank you.', [{ description: 'Lights', quantity: 1, unitPriceCents: 8_000, amountCents: 8_000 }]]);

  cleanup();
  useLedgerStore.setState({ estimates: [{ ...input, id: 'est-2', uid: 'test-user', workspaceId: 'component-workspace', status: 'sent', createdAt: '2026-10-01T00:00:00Z' } as never] });
  const list = render(<EstimatesView />);
  assert.ok(list.getByText(moneyMatcher(`+ ${expectedMoney(8_000)} of optional extras`)));
  fireEvent.click(list.getByRole('button', { name: 'Make it an order: estimate EST-2026-2' }));
  fireEvent.click(list.getByRole('checkbox', { name: /Lights/ }));
  fireEvent.click(list.getByRole('button', { name: 'Make it an order' }));
  await waitFor(() => assert.ok(calls.some(c => c.url.includes('/commands/estimate.status'))));
  assert.deepEqual((calls.find(c => c.url.includes('/commands/estimate.status'))!.body as { input: unknown }).input, { id: 'est-2', status: 'accepted', extras: [extrasOf(input)[0].key] });
});

test('saved estimates have a linked-file panel in the workspace scope', async () => {
  const calls = stubFetchWithBodies(200, []);
  useLedgerStore.setState({ estimates: [{
    id: 'est-1', uid: 'test-user', workspaceId: 'component-workspace', customerId: 'cust-1', customerName: 'לקוח Acme',
    number: 'EST-1', amountCents: 12345, date: '2026-10-01', status: 'draft', lines: [], createdAt: '2026-10-01T00:00:00Z',
  } as never] });
  const view = render(<EstimatesView />);
  fireEvent.click(view.getByRole('button', { name: 'Manage files for estimate EST-1' }));
  await waitFor(() => assert.ok(view.getByRole('region', { name: 'Files of Estimate EST-1' })));
  assert.ok(calls.some(call => call.url.includes('linkedId=eq.est-1')));
});

test('estimate validation and Cancel send no create request', () => {
  const realConfirm = window.confirm;
  window.confirm = () => true;
  try {
    const calls = stubFetchWithBodies(200, {});
    const view = render(<EstimatesView />);
    fireEvent.click(view.getByRole('button', { name: 'New Estimate' }));
    const amount = view.getByLabelText(`Amount (${TEST_CURRENCY === 'USD' ? '$' : TEST_CURRENCY}) *`);
    fireEvent.change(amount, { target: { value: '-1' } });
    fireEvent.submit(amount.closest('form')!);
    fireEvent.change(amount, { target: { value: '10' } });
    fireEvent.submit(amount.closest('form')!);
    assert.equal(calls.length, 0);
    fireEvent.click(view.getByRole('button', { name: 'Cancel' }));
    assert.equal(view.queryByRole('button', { name: 'Save Estimate' }), null);
    assert.equal(calls.length, 0);
  } finally {
    window.confirm = realConfirm;
  }
});

test('without a number from the series nothing is saved (no random EST-1234 that could repeat; L-189)', async () => {
  const calls = stubFetchWithBodies(503, { message: 'unavailable' });
  const view = render(<EstimatesView />);
  fireEvent.click(view.getByRole('button', { name: 'New Estimate' }));
  fireEvent.change(view.getByLabelText('Customer *'), { target: { value: 'cust-1' } });
  fireEvent.change(view.getByLabelText(`Amount (${TEST_CURRENCY === 'USD' ? '$' : TEST_CURRENCY}) *`), { target: { value: '10' } });
  fireEvent.click(view.getByRole('button', { name: 'Save Estimate' }));
  await waitFor(() => assert.ok(calls.some(c => c.url.endsWith('/next-number'))));
  await waitFor(() => assert.ok(view.getByRole('button', { name: 'Save Estimate' })));
  assert.equal(calls.some(c => c.url.includes('/commands/estimate.')), false, 'nothing written');
});

// Run all three even in ordinary npm test: native min/step validation must not reject fils
// before the command handler gets a chance to parse them, or allow fractions of a yen.
for (const [currency, step, values, tooPrecise] of [
  ['USD', '0.01', ['0.01', '123.45'], '0.005'],
  ['JPY', '1', ['1', '12345'], '0.5'],
  ['KWD', '0.001', ['0.001', '12.345'], '0.0005'],
] as const) {
  test(`${currency} estimates accept one minor unit and exact amounts through native form validation`, async () => {
    setComponentWorkspace('owner', currency);
    const calls = stubFetchWithBodies(200, { number: 'EST-CURRENCY-1' });
    const view = render(<EstimatesView />);
    for (const [index, value] of values.entries()) {
      fireEvent.click(view.getByRole('button', { name: 'New Estimate' }));
      fireEvent.change(view.getByLabelText('Customer *'), { target: { value: 'cust-1' } });
      const amount = view.getByLabelText(`Amount (${currency === 'USD' ? '$' : currency}) *`) as HTMLInputElement;
      assert.equal(amount.step, step);
      assert.equal(amount.min, step);
      fireEvent.change(amount, { target: { value: tooPrecise } });
      assert.equal(amount.checkValidity(), false, 'fractional minor units are not valid input');
      fireEvent.change(amount, { target: { value } });
      assert.equal(amount.checkValidity(), true);
      fireEvent.click(view.getByRole('button', { name: 'Save Estimate' }));
      await waitFor(() => assert.equal(view.queryByRole('button', { name: 'Save Estimate' }), null));
      const saves = calls.filter(c => c.url.includes('/commands/estimate.save'));
      assert.equal(saves.length, index + 1);
      const input = (saves[index].body as { input: Record<string, unknown> }).input;
      assert.equal(input.currency, currency);
      assert.equal(input.amountCents, index === 0 ? 1 : 12345);
    }
  });
}
