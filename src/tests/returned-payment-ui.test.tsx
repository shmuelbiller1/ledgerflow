/** CE-06 on the Payments page: who may say the bank took a payment back, what is asked, and what is sent. */
import { stubFetchWithBodies } from './helpers/dom';
import test, { afterEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import PaymentsView from '../components/finance/PaymentsView';
import { useLedgerStore } from '../stores/useLedgerStore';
import type { ChartAccount, Payment } from '../types';
import { setComponentWorkspace } from './helpers/componentFixtures';
import { expectedMoney, inputMoney } from './helpers/currencyExpectations';
import { makePayment } from './fixtures';
import { returnedLines } from '../areas/sales/domain/returnedLines';
import type { BankStatementLine } from '../types';

const account = (id: string, name: string, type: string, category: string) => ({ id, workspaceId: 'ws-1', code: id, name, type, category }) as unknown as ChartAccount;
const show = (role: 'owner' | 'viewer', payments: Payment[]) => {
  setComponentWorkspace(role);
  useLedgerStore.setState({ payments, invoices: [], bills: [], customers: [], vendors: [], accounts: [account('1010', 'Checking', 'asset', 'Cash'), account('6990', 'Bank charges', 'expense', 'Other')] });
  render(<PaymentsView />);
};
const open = (name: string) => fireEvent.click(screen.getByRole('button', { name: `Returned by the bank: the payment of ${name}` }));

describe('Returned by the bank', () => {
  afterEach(() => cleanup());

  test('asks for the day and the charge, and sends them', async () => {
    const sent = stubFetchWithBodies(200, { status: 'success', data: {} });
    show('owner', [makePayment({ id: 'p1', contactName: 'Acme', date: '2026-03-02', amountCents: 12_000 })]);
    open('Acme');
    assert.ok(screen.getByRole('dialog', { name: 'Returned by the bank' }));
    assert.equal(screen.queryByLabelText('Account for the bank’s charge'), null, 'no account is asked for without a charge');
    fireEvent.change(screen.getByLabelText('Day the bank returned it'), { target: { value: '2026-03-12' } });
    fireEvent.change(screen.getByLabelText(/What the bank charged for it/), { target: { value: inputMoney(1_500) } });
    assert.equal((screen.getByLabelText('Account for the bank’s charge') as HTMLSelectElement).value, '6990', 'the account for bank charges is offered');
    fireEvent.click(screen.getByRole('button', { name: 'Record the return' }));
    await waitFor(() => assert.equal(screen.queryByRole('dialog'), null));
    const call = sent.find(c => c.url.includes('/void'))!;
    assert.match(call.url, /\/api\/v1\/payments\/p1\/void$/);
    const { date, returnedByBank } = call.body as Record<string, unknown>;
    assert.deepEqual({ date, returnedByBank }, { date: '2026-03-12', returnedByBank: { feeCents: 1_500, feeAccountId: '6990' } });
  });

  test('a returned payment says so and is not offered again; a viewer sees no button', () => {
    const returned = makePayment({ id: 'p1', contactName: 'Acme', status: 'void', returnedByBank: { date: '2026-03-12', bankAccountId: '1010', feeCents: 0 } });
    show('owner', [returned, makePayment({ id: 'p2', contactName: 'Borel', status: 'void' })]);
    assert.ok(screen.getByText(/Returned by the bank on .*12/));
    assert.ok(screen.getByText('Undone'));
    assert.equal(screen.queryByRole('button', { name: /^Returned by the bank:/ }), null);
    cleanup();
    show('viewer', [makePayment({ id: 'p3', contactName: 'Cobalt' })]);
    assert.ok(screen.getByText('Cobalt'));
    assert.equal(screen.queryByRole('button', { name: /^Returned by the bank:/ }), null);
  });

  test('the window says the amount in the payment’s own currency', () => {
    show('owner', [makePayment({ id: 'p1', contactName: 'Acme', amountCents: 12_000 })]);
    open('Acme');
    assert.ok(screen.getByRole('dialog').textContent?.includes(expectedMoney(12_000)));
  });
});

describe('bank lines that look like a returned payment', () => {
  const line = (over: Partial<BankStatementLine>) => ({ id: 'l1', uid: 'u', workspaceId: 'ws-1', status: 'pending', date: '2026-03-12', description: 'RETURNED ITEM 1042', amountCents: -12_000, accountId: '1010', ...over }) as BankStatementLine;
  const paid = makePayment({ id: 'p1', date: '2026-03-02', amountCents: 12_000, currency: 'USD', depositAccountId: '1010' });
  const found = (l: Partial<BankStatementLine>, ...payments: Payment[]) => returnedLines([line(l)], payments.length ? payments : [paid], 'USD').map(r => r.payments.map(p => p.id));

  test('the words, the amount, the way it goes and the days all have to fit', () => {
    assert.deepEqual(found({}), [['p1']]);
    assert.deepEqual(found({ description: 'NSF CHECK' }), [['p1']]);
    for (const words of ['Non-Sufficient Funds', 'DEVOLUCIÓN CHEQUE', 'Rücklastschrift 88']) assert.deepEqual(found({ description: words }), [['p1']], words);
    assert.deepEqual(found({ description: 'Office chairs' }), []);
    assert.deepEqual(found({ amountCents: 12_000 }), []);
    assert.deepEqual(found({ amountCents: -11_999 }), []);
    assert.deepEqual(found({ currency: 'EUR' }), []);
    assert.deepEqual(found({ date: '2026-03-01' }), []);
    assert.deepEqual(found({ date: '2026-07-01' }), []);
    assert.deepEqual(found({ accountId: '1020' }), []);
    assert.deepEqual(found({ status: 'matched' }), []);
  });

  test('a deposited one counts from its deposit, on the bank it went to; one undone is out; our own check comes in again', () => {
    const deposited = { ...paid, id: 'p2', depositAccountId: '1015', depositTransactionId: 'd1', depositedAt: '2026-03-05' };
    assert.deepEqual(found({}, deposited, { ...paid, id: 'p3' }), [['p2', 'p3']], 'two it could be: the person says which');
    assert.deepEqual(found({ date: '2026-03-04' }, deposited), []);
    assert.deepEqual(found({}, { ...paid, status: 'void' }), []);
    assert.deepEqual(found({ amountCents: 12_000 }, { ...paid, id: 'p4', direction: 'made' }), [['p4']]);
  });
});
