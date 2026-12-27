/** A card company's payout on the bank screen: invoices of two customers, less a fee, sent as one deposit. */
import { stubFetchWithBodies } from './helpers/dom';
import { afterEach, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import MakeDepositDialog from '../components/banking/MakeDepositDialog';
import BankLineActionDialog from '../components/ledger/BankLineActionDialog';
import { markComponentCollectionsLoaded, setComponentWorkspace } from './helpers/componentFixtures';
import { makeChartAccount, makeInvoice } from './fixtures';
import { useLedgerStore } from '../stores/useLedgerStore';
import { getSupabase } from '../lib/db/client';

const accounts = [
  makeChartAccount({ id: 'bank', code: '1000', name: 'Checking', type: 'asset', category: 'Cash' }),
  makeChartAccount({ id: 'fees', code: '6100', name: 'Card fees', type: 'expense', category: 'Operating Expenses' }),
];
const invoice = (id: string, number: string, customerId: string, customerName: string, amountCents: number) =>
  makeInvoice({ id, number, customerId, customerName, amountCents, amountPaidCents: 0, status: 'sent', currency: 'USD' });
const show = (onClose = () => {}) => render(<BankLineActionDialog onClose={onClose}
  target={{ mode: 'pay', line: { id: 'payout', date: '2026-03-10', description: 'CARDCO', amountCents: 97_00, accountId: 'bank', currency: 'USD' } }} />);
const press = (name: string) => act(async () => { fireEvent.click(screen.getByRole('button', { name })); });

let calls: ReturnType<typeof stubFetchWithBodies>;
const sent = () => calls.filter(c => c.method === 'POST');

beforeEach(() => {
  setComponentWorkspace('owner');
  markComponentCollectionsLoaded('accounts', 'invoices', 'bills', 'payments');
  useLedgerStore.setState({ baseCurrency: 'USD', accounts, bills: [], payments: [], invoices: [invoice('i1', 'INV-1', 'c1', 'Alder', 60_00), invoice('i2', 'INV-2', 'c2', 'Birch', 40_00)] } as never);
  calls = stubFetchWithBodies(200, { status: 'success', data: {} });
});
afterEach(async () => { cleanup(); getSupabase().realtime.disconnect(); await getSupabase().auth.dispose(); });

describe('a deposit of several customers on the bank screen', () => {
  test('each invoice is offered in full once a fee is taken off, and all of it goes in one step', async () => {
    let closed = false;
    show(() => { closed = true; });
    await press('Add a fee, a refund or other money');
    fireEvent.change(screen.getByLabelText('Amount for line 1'), { target: { value: '3.00' } });
    fireEvent.change(screen.getByLabelText('Account for line 1'), { target: { value: 'fees' } });
    fireEvent.click(screen.getByLabelText(/INV-1/));
    fireEvent.click(screen.getByLabelText(/^INV-2/));
    await press('Record payment');
    assert.deepEqual(sent().map(c => [c.url, c.body]), [['/api/v1/commands/reconciliations.banklinedeposit', { workspaceId: 'component-workspace', input: {
      id: 'payout', bankAccountId: 'bank', allocations: [{ documentId: 'i1', amountCents: 60_00 }, { documentId: 'i2', amountCents: 40_00 }], otherLines: [{ accountId: 'fees', amountCents: -3_00 }],
    } }]]);
    assert.equal(closed, true);
  });

  test('nothing is sent while the parts do not add up to the bank line', async () => {
    show();
    await press('Add a fee, a refund or other money');
    fireEvent.click(screen.getByLabelText(/INV-1/));
    await press('Record payment');
    assert.deepEqual(sent(), []);
    fireEvent.change(screen.getByLabelText('Amount for line 1'), { target: { value: '3.00' } });
    fireEvent.change(screen.getByLabelText('Account for line 1'), { target: { value: 'fees' } });
    await press('Record payment');
    assert.deepEqual(sent(), []);
  });

  test('one customer and no fee is the plain payment, as before', async () => {
    show();
    fireEvent.click(screen.getByLabelText(/INV-1/));
    await press('Record payment');
    assert.deepEqual(sent().map(c => c.url), ['/api/v1/transactions/bank-lines/payout/pay']);
  });

  test('two customers without the fee: both are offered in full, and nothing is sent until the fee is there', async () => {
    show();
    fireEvent.click(screen.getByLabelText(/INV-1/));
    fireEvent.click(screen.getByLabelText(/^INV-2/));
    await press('Record payment');
    assert.deepEqual(sent(), [], 'the second customer is not left three short');
  });

  test('one customer whose invoices are more than the line: the last ones get what is left, as before', async () => {
    useLedgerStore.setState({ invoices: [invoice('i1', 'INV-1', 'c1', 'Alder', 60_00), invoice('i2', 'INV-2', 'c1', 'Alder', 40_00), invoice('i3', 'INV-3', 'c1', 'Alder', 20_00)] } as never);
    show();
    for (const number of [/^INV-1/, /^INV-2/, /^INV-3/]) fireEvent.click(screen.getByLabelText(number));
    await press('Record payment');
    assert.deepEqual((sent()[0].body as { allocations: unknown }).allocations, [{ documentId: 'i1', amountCents: 60_00 }, { documentId: 'i2', amountCents: 37_00 }]);
  });

  test('payments that wait in Undeposited Funds are chosen here too, and a fee added later gives a cut invoice its full amount', async () => {
    useLedgerStore.setState({
      accounts: [...accounts, makeChartAccount({ id: 'waiting', code: '1050', name: 'Undeposited Funds', type: 'asset', category: 'Undeposited Funds' })],
      payments: [{ id: 'p1', number: 'PMT-1', contactName: 'Birch', date: '2026-03-01', amountCents: 30_00, currency: 'USD', direction: 'received', status: 'posted', cashAccountId: 'waiting' }],
      invoices: [invoice('i1', 'INV-1', 'c1', 'Alder', 70_00)],
    } as never);
    show();
    fireEvent.click(screen.getByLabelText(/PMT-1/));
    fireEvent.click(screen.getByLabelText(/^INV-1/));
    await press('Add a fee, a refund or other money');
    assert.equal(screen.queryByRole('option', { name: /Undeposited/ }), null, 'waiting money is not another line');
    fireEvent.change(screen.getByLabelText('Amount for line 1'), { target: { value: '3.00' } });
    fireEvent.change(screen.getByLabelText('Account for line 1'), { target: { value: 'fees' } });
    await press('Record payment');
    assert.deepEqual((sent()[0].body as { input: unknown }).input, { id: 'payout', bankAccountId: 'bank', allocations: [{ documentId: 'i1', amountCents: 70_00 }], paymentIds: ['p1'], otherLines: [{ accountId: 'fees', amountCents: -3_00 }] });
  });

  test('"Make deposit" lists the same waiting payments and sends the chosen ones', async () => {
    useLedgerStore.setState({
      accounts: [...accounts, makeChartAccount({ id: 'waiting', code: '1050', name: 'Undeposited Funds', type: 'asset', category: 'Undeposited Funds' })],
      payments: [{ id: 'p1', number: 'PMT-1', contactName: 'Birch', date: '2026-03-01', amountCents: 30_00, currency: 'USD', direction: 'received', status: 'posted', cashAccountId: 'waiting' }],
    } as never);
    render(<MakeDepositDialog onClose={() => {}} />);
    fireEvent.click(screen.getByLabelText(/Birch/));
    fireEvent.change(screen.getByLabelText('Bank account'), { target: { value: 'bank' } });
    fireEvent.change(screen.getByLabelText('Date'), { target: { value: '2026-03-10' } });
    await act(async () => { fireEvent.submit(screen.getByRole('dialog').querySelector('form')!); });
    assert.deepEqual(sent().map(c => c.body), [{ workspaceId: 'component-workspace', bankAccountId: 'bank', date: '2026-03-10', paymentIds: ['p1'] }]);
  });

  test('"Make deposit" shows the shared loading sign while it saves', async () => {
    useLedgerStore.setState({
      accounts: [...accounts, makeChartAccount({ id: 'waiting', code: '1050', name: 'Undeposited Funds', type: 'asset', category: 'Undeposited Funds' })],
      payments: [{ id: 'p1', number: 'PMT-1', contactName: 'Birch', date: '2026-03-01', amountCents: 30_00, currency: 'USD', direction: 'received', status: 'posted', cashAccountId: 'waiting' }],
    } as never);
    globalThis.fetch = (() => new Promise<Response>(resolve => setTimeout(() => resolve(
      new Response(JSON.stringify({ status: 'success', data: {} }), { status: 200, headers: { 'Content-Type': 'application/json' } })), 60))) as typeof fetch;
    render(<MakeDepositDialog onClose={() => {}} />);
    fireEvent.click(screen.getByLabelText(/Birch/));
    fireEvent.change(screen.getByLabelText('Bank account'), { target: { value: 'bank' } });
    const record = screen.getByRole('button', { name: 'Record deposit' }) as HTMLButtonElement;
    await act(async () => { fireEvent.click(record); await new Promise(resolve => setTimeout(resolve, 10)); });
    assert.equal(record.getAttribute('aria-busy'), 'true');
    assert.equal(record.disabled, true);
    assert.ok(record.querySelector('.animate-spin'), 'the waiting button shows the shared spinner');
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 70)); });
  });
});

describe('splitting a bank line in another currency', () => {
  const split = (currency: string) => render(<BankLineActionDialog onClose={() => {}}
    target={{ mode: 'split', line: { id: 'pounds', date: '2026-03-10', description: 'PRINT SHOP', amountCents: -10_00, accountId: 'bank', currency } }} />);
  const fill = () => {
    fireEvent.change(screen.getByLabelText('Account for line 1'), { target: { value: 'fees' } });
    fireEvent.change(screen.getByLabelText('Amount for line 1'), { target: { value: '10.00' } });
  };

  test('a rate may be given; without one the server reads the rate of the day', async () => {
    split('GBP');
    fill();
    const rate = screen.getByLabelText<HTMLInputElement>('Exchange rate: 1 GBP in USD');
    assert.ok(screen.getByText('Empty: the rate of Mar 10, 2026'));
    fireEvent.change(rate, { target: { value: '1.25' } });
    assert.ok(screen.getByText('£10.00 = $12.50'), 'what the rate makes of it is shown before it is saved');
    await press('Split');
    assert.deepEqual(sent().map(c => c.body), [{ workspaceId: 'component-workspace', bankAccountId: 'bank', exchangeRate: 1.25, splits: [{ accountId: 'fees', amountCents: 10_00 }] }]);
  });

  test('a line in the books\' own money asks for no rate', async () => {
    split('USD');
    fill();
    assert.equal(screen.queryByLabelText(/Exchange rate/), null);
    await press('Split');
    assert.deepEqual(Object.keys(sent()[0].body as object).sort(), ['bankAccountId', 'splits', 'workspaceId']);
  });
});
