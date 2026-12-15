import { stubFetchWithBodies } from './helpers/dom';
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import CashMovementDialog from '../components/banking/CashMovementDialog';
import CreditActionDialog from '../components/finance/CreditActionDialog';
import BankLineActionDialog from '../components/ledger/BankLineActionDialog';
import { setComponentWorkspace, markComponentCollectionsLoaded } from './helpers/componentFixtures';
import { useLedgerStore } from '../stores/useLedgerStore';
import { getSupabase } from '../lib/db/client';
import { makeChartAccount } from './fixtures';
import type { Transaction } from '../types';

const fetchBefore = globalThis.fetch;
afterEach(async () => { cleanup(); globalThis.fetch = fetchBefore; await getSupabase().auth.dispose(); });
const cases = [
  { currency: 'EUR', typed: '12,50', minor: 1250 }, { currency: 'USD', typed: '0,99', minor: 99 },
  { currency: 'JPY', typed: '1.234,00', minor: 1234 }, { currency: 'KWD', typed: '12,50', minor: 12500 },
];
const accounts = [
  makeChartAccount({ id: 'bank', name: 'Bank', type: 'asset', category: 'Cash', code: '1000' }),
  makeChartAccount({ id: 'rent', name: 'Rent', type: 'expense', category: 'Operating Expenses', code: '6000' }),
];
function setup(currency: string) {
  setComponentWorkspace('owner', currency);
  markComponentCollectionsLoaded('accounts', 'transactions', 'bills', 'invoices', 'customers', 'vendors');
  useLedgerStore.setState({ accounts, transactions: [], bills: [], invoices: [], customers: [], vendors: [] });
  return stubFetchWithBodies(200, { status: 'ok' });
}
for (const c of cases) {
  for (const direction of ['in', 'out'] as const) test(`DC1: money ${direction} submits the typed decimal-comma amount (${c.currency})`, async () => {
    const calls = setup(c.currency);
    render(<CashMovementDialog isOpen direction={direction} onClose={() => {}} />);
    fireEvent.change(screen.getByLabelText('Amount'), { target: { value: c.typed } });
    fireEvent.change(screen.getByLabelText(direction === 'in' ? 'Money goes into' : 'Money comes out of'), { target: { value: 'bank' } });
    fireEvent.change(screen.getByLabelText(direction === 'in' ? 'What is it for?' : 'What was it for?'), { target: { value: 'rent' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: `Record money ${direction}` })); });
    const posted = calls.find(call => call.url === '/api/v1/transactions');
    assert.ok(posted);
    const tx = (posted.body as { transaction: Transaction }).transaction;
    assert.equal(tx.totalAmountCents, c.minor);
    assert.equal(tx.currency, c.currency);
    assert.deepEqual(tx.lines.map(l => l.amountCents), direction === 'in' ? [c.minor, -c.minor] : [-c.minor, c.minor]);
  });

  test(`DC1: credit refund submits the same decimal-comma amount (${c.currency})`, async () => {
    const calls = setup(c.currency);
    render(<CreditActionDialog target={{ kind: 'customer', mode: 'refund', id: 'credit', partyId: 'customer', remainingCents: c.minor * 2, currency: c.currency }} onClose={() => {}} />);
    fireEvent.change(screen.getByLabelText('Paid from'), { target: { value: 'bank' } });
    fireEvent.change(screen.getByLabelText('Amount'), { target: { value: c.typed } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Refund credit' })); });
    const call = calls.find(call => call.url === '/api/v1/payments/credits/refund');
    assert.ok(call);
    assert.equal((call.body as { amountCents: number }).amountCents, c.minor);
  });

  test(`DC1: bank split total and submitted line both use decimal comma (${c.currency})`, async () => {
    const calls = setup(c.currency);
    render(<BankLineActionDialog target={{ mode: 'split', line: { id: 'line', date: '2026-03-01', description: 'Rent', amountCents: -c.minor, accountId: 'bank', currency: c.currency } }} onClose={() => {}} />);
    fireEvent.change(screen.getByLabelText('Account for line 1'), { target: { value: 'rent' } });
    fireEvent.change(screen.getByLabelText('Amount for line 1'), { target: { value: c.typed } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Split' })); });
    const call = calls.find(call => call.url === '/api/v1/transactions/bank-lines/line/split');
    assert.ok(call);
    assert.equal((call.body as { splits: Array<{ amountCents: number }> }).splits[0].amountCents, c.minor);
  });
}
