/** Searching the entries by who they are with and by any account they touch. The program's own entries name their customer by id only. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TransactionQueryEngine } from '../lib/TransactionQueryEngine';
import { namedParty } from '../areas/reports/domain/partyOfEntry';
import type { ChartAccount, Transaction } from '../types';

const accounts = [
  { id: 'bank', name: 'Checking', code: '1010', type: 'asset' }, { id: 'ar', name: 'Owed to us', code: '1200', type: 'asset' },
  { id: 'sales', name: 'Sales', code: '4100', type: 'income' }, { id: 'rent', name: 'Rent', code: '6000', type: 'expense' }, { id: 'ap', name: 'We owe', code: '2000', type: 'liability' },
] as unknown as ChartAccount[];
const entry = (id: string, description: string, on: [string, string], metadata: object = {}, extra: object = {}) => ({
  id, date: '2026-04-01', description, status: 'completed', type: 'actual', currency: 'USD', totalAmountCents: 10_000, metadata,
  lines: [{ accountId: on[0], accountName: accounts.find(a => a.id === on[0])!.name, amountCents: 10_000 }, { accountId: on[1], accountName: accounts.find(a => a.id === on[1])!.name, amountCents: -10_000 }],
  _normalized: { absAmount: 100, sanitizedDescription: description.toLowerCase(), primaryCategory: '' }, ...extra,
}) as unknown as Transaction & { _normalized: { absAmount: number; sanitizedDescription: string; primaryCategory: string } };
const books = [
  entry('sold', 'Invoice I-1 - Acme', ['ar', 'sales'], { invoiceId: 'i1', customerId: 'c1' }),
  entry('undone', 'Reversal of prior invoice posting (Invoice I-1)', ['sales', 'ar'], { invoiceId: 'i1', reversesTxId: 'sold' }),
  entry('paid', 'Payment p1', ['bank', 'ar'], { paymentId: 'p1' }),
  entry('billed', 'Bill B-1', ['rent', 'ap'], { billId: 'b1', vendorId: 'v1' }),
  entry('typed', 'Counter sale', ['bank', 'sales'], {}, { payee: 'Acme' }),
  entry('other', 'Landlord', ['rent', 'bank'], {}, { payee: 'Dune' }),
];
const papers = { customers: [{ id: 'c1', name: 'Acme' }], vendors: [{ id: 'v1', name: 'Acme Supplies' }], invoices: [{ id: 'i1', customerId: 'c1' }], payments: [{ id: 'p1', customerId: 'c1' }] };
const find = (searchTerm: string) => TransactionQueryEngine.query({
  normalized: books, filterCriteria: null, searchTerm, accounts, activeView: null, dimensionNodes: [], currency: 'USD',
  thresholds: { avg: 0, totalVolume: 0, percentiles: { top10: 0, top25: 0, bottom10: 0 } },
  parties: { customer: namedParty('customer', papers, books), vendor: namedParty('vendor', papers, books) },
}).map(t => t.id).sort((a, b) => a.localeCompare(b));

test('customer:, vendor: and payee: find the invoice, its reversal and its payment, each on its own side', () => {
  assert.deepEqual(find('customer:acme'), ['paid', 'sold', 'typed', 'undone']);
  assert.deepEqual(find('vendor:acme'), ['billed', 'typed']);
  assert.deepEqual(find('payee:acme'), ['billed', 'paid', 'sold', 'typed', 'undone']);
  assert.deepEqual(find('customer:nobody'), []);
});

test('a plain name finds all of them too, not only the entries with the name in their words', () => {
  assert.deepEqual(find('acme'), ['billed', 'paid', 'sold', 'typed', 'undone']);
  assert.deepEqual(find('-acme'), ['other']);
});

test('account: and code: look at every line of an entry, not only its first', () => {
  assert.deepEqual(find('account:checking'), ['other', 'paid', 'typed']);
  assert.deepEqual(find('code:1010'), ['other', 'paid', 'typed']);
  assert.deepEqual(find('account:rent payee:dune'), ['other']);
});

test('an account clicked in the chart shows the entries on it: not its namesake\'s, and under its name of today', () => {
  const chart = [...accounts, { id: 'rent2', name: 'Rent', code: '6001', type: 'expense' }] as ChartAccount[];
  const second = { ...entry('second', 'Garage', ['rent', 'bank']), lines: [{ accountId: 'rent2', accountName: 'Garage rent', amountCents: 10_000 }, { accountId: 'bank', accountName: 'Checking', amountCents: -10_000 }] };
  const on = (account: string, endDate?: string) => TransactionQueryEngine.query({
    normalized: [...books, second] as typeof books, filterCriteria: { account, endDate }, searchTerm: '', accounts: chart, activeView: null, dimensionNodes: [], currency: 'USD',
    thresholds: { avg: 0, totalVolume: 0, percentiles: { top10: 0, top25: 0, bottom10: 0 } },
  }).map(t => t.id).sort((a, b) => a.localeCompare(b));
  assert.deepEqual(on('rent'), ['billed', 'other']);
  assert.deepEqual(on('rent2'), ['second']);
  assert.deepEqual(on('bank'), ['other', 'paid', 'second', 'typed'], 'any line, not only the first');
  assert.deepEqual(on('Rent'), ['billed', 'other', 'second'], 'a name still works, for all who carry it');
  assert.deepEqual(on('bank', '2026-03-31'), [], 'up to the day of the figure');
});
