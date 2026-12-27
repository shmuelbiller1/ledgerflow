/**
 * "Plain English Books" (the ledger as its owner reads it) shows the profit and loss of the books, not every document's total.
 * By hand, books in dinars (three decimals, minor units), sales tax 10%:
 *   a sale of 10.000 + 1.000 tax            income 10,000
 *   a credit note of 4.000 + 0.400 tax      income −4,000, so 6,000 in
 *   a bill for rent, 5.000                  costs 5,000
 *   the landlord gives back 2.000           costs −2,000, so 3,000 out
 *   the customer's payment of 11.000        neither
 * Left: 3,000. It showed 15,400 in (the credit note added, tax counted) and 7,000 out.
 */
import './helpers/dom';
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import React from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { setComponentWorkspace } from './helpers/componentFixtures';
import OwnerLens from '../components/ledger/OwnerLens';
import { useLedgerStore } from '../stores/useLedgerStore';
import { formatCurrency, getLocalDateISO } from '../lib/utils';
import type { ChartAccount, Transaction } from '../types';

const ws = 'component-workspace';
const accounts = [
  { id: 'cash', name: 'Cash', type: 'asset', category: 'Cash' }, { id: 'owed', name: 'Accounts Receivable', type: 'asset', category: 'Accounts Receivable' },
  { id: 'tax', name: 'Sales Tax Payable', type: 'liability', category: 'Tax' }, { id: 'sales', name: 'Sales', type: 'income', category: 'Sales' },
  { id: 'rent', name: 'Rent', type: 'expense', category: 'Rent' },
].map((a, i) => ({ ...a, workspaceId: ws, uid: 'owner-1', code: String(1000 + i) })) as ChartAccount[];
const today = getLocalDateISO();
const entry = (description: string, type: string, lines: Array<[string, number]>, more = {}) => ({
  id: description, workspaceId: ws, uid: 'owner-1', date: today, description, type, status: 'completed', currency: 'KWD',
  totalAmountCents: lines.reduce((sum, [, cents]) => sum + Math.max(0, cents), 0), lines: lines.map(([accountId, amountCents]) => ({ accountId, amountCents })), ...more,
}) as Transaction;
const entries = [
  entry('sale', 'income', [['owed', 11_000], ['sales', -10_000], ['tax', -1_000]]),
  entry('credit note', 'income', [['sales', 4_000], ['tax', 400], ['owed', -4_400]]),
  entry('rent', 'expense', [['rent', 5_000], ['cash', -5_000]]),
  entry('rent given back', 'journal', [['cash', 2_000], ['rent', -2_000]]),
  entry('payment', 'journal', [['cash', 11_000], ['owed', -11_000]]),
];
const show = (state: Record<string, unknown>) => {
  setComponentWorkspace('owner', 'KWD');
  useLedgerStore.setState({ accounts, transactions: entries, serverOpening: null, truncatedCollections: {}, ...state } as never);
  render(<OwnerLens />);
};
const card = (title: string) => screen.getByRole('heading', { name: title }).closest('div')!.parentElement!.textContent!;
const money = (cents: number) => formatCurrency(cents, 'KWD');
const row = (name: string) => screen.getByText(name).closest('.justify-between')!.textContent!;

afterEach(cleanup);

test('money in, money out and what is left are the profit and loss', () => {
  show({});
  assert.ok(card('Money In').includes(money(6_000)), card('Money In'));
  assert.ok(card('Money Out').includes(money(3_000)), card('Money Out'));
  assert.ok(card('What is left').includes(money(3_000)), card('What is left'));
});

test('a refund to a customer goes out and one from a supplier comes in', () => {
  show({});
  assert.match(row('sale'), /\+/);
  assert.match(row('credit note'), /[-−]/);
  assert.match(row('rent'), /[-−]/);
  assert.match(row('rent given back'), /\+/);
  assert.doesNotMatch(row('payment'), /[+−]/);
});

test('years that are not loaded come in as the server\'s balances; until they do, the screen says so', () => {
  const closed = { workspaceId: ws, asOf: '2020-12-31', accounts: { sales: -50_000, rent: 20_000, cash: 30_000 } };
  show({ truncatedCollections: { transactions: true } });
  assert.ok(screen.getByTestId('owner-lens-loaded-only'));
  cleanup();
  // the oldest loaded day is in the server's answer, with everything before it
  const older = entry('older', 'journal', [['cash', 7_000], ['sales', -7_000]], { date: '2020-12-31' });
  show({ truncatedCollections: { transactions: true }, serverOpening: closed, transactions: [...entries, older] });
  assert.equal(screen.queryByTestId('owner-lens-loaded-only'), null);
  assert.ok(card('Money In').includes(money(56_000)), card('Money In'));
  assert.ok(card('Money Out').includes(money(23_000)), card('Money Out'));
});

test('the biggest customer and supplier of the month are people, all their documents together, by their names of today', () => {
  const sold = (id: string, customer: string, cents: number) => entry(`Invoice ${id}`, 'journal', [['owed', cents], ['sales', -cents]], { metadata: { invoiceId: id, ...(customer === 'c1' ? {} : { customerId: customer }) } });
  const bought = (id: string, vendor: string, cents: number) => entry(`Bill ${id}`, 'journal', [['rent', cents], ['cash', -cents]], { metadata: { vendorId: vendor, billId: id } });
  show({
    customers: [{ id: 'c1', name: 'Orchard' }, { id: 'c2', name: 'Lantern' }], vendors: [{ id: 'v1', name: 'Harbour' }, { id: 'v2', name: 'Mill' }],
    invoices: [{ id: 'i1', customerId: 'c1', customerName: 'Old Orchard' }, { id: 'i2', customerId: 'c1' }],
    // Orchard 6,000 + 5,000 = 11,000, more than Lantern's one invoice of 9,000; Harbour 2,000 + 2,500 = 4,500, more than Mill's 4,000
    transactions: [sold('i1', 'c1', 6_000), sold('i2', 'c1', 5_000), sold('i3', 'c2', 9_000), bought('b1', 'v1', 2_000), bought('b2', 'v1', 2_500), bought('b3', 'v2', 4_000)],
  });
  const sentence = screen.getByText(/Orchard, |Orchard \(|Orchard.*Harbour/).textContent!;
  assert.ok(sentence.includes(money(11_000)), sentence);
  assert.ok(sentence.includes(`largest: Harbour, ${money(4_500)}`), sentence);
  assert.doesNotMatch(sentence, /Old Orchard|Invoice|Bill/);
  useLedgerStore.setState({ customers: [], vendors: [], invoices: [] } as never);
});
