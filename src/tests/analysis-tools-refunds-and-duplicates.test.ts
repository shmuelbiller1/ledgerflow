/**
 * The spending tool and the duplicate checks, on what every business has: refunds, entries taken back, equal invoices on one day,
 * and descriptions that are not in Latin letters. Figures worked out by hand.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ANOMALY_DETECTION_ALGO } from '../lib/algorithms/anomaly-detection';
import { EXPENSE_VELOCITY_ALGO } from '../lib/algorithms/expense-velocity';
import { buildAlgorithmContext } from '../lib/algorithms/types';
import { ledgerComplianceStats } from '../lib/forensicChecks';
import { formatCurrency } from '../lib/moneyFormat';
import type { ChartAccount, Transaction } from '../types';

const BOOKS = 'KWD';
const accounts = [
  { id: 'cash', name: 'Cash', type: 'asset', category: 'Cash' }, { id: 'owed', name: 'Receivable', type: 'asset', category: 'Accounts Receivable' },
  { id: 'fuel', name: 'Fuel', type: 'expense', category: 'Vans' }, { id: 'sales', name: 'Sales', type: 'income', category: 'Sales' }, { id: 'payable', name: 'Payable', type: 'liability', category: 'Accounts Payable' },
] as unknown as ChartAccount[];
const entry = (id: string, day: number, debit: string, credit: string, cents: number, more: Record<string, unknown> = {}) => ({
  id, date: `2026-06-${String(day).padStart(2, '0')}`, description: id, type: 'journal', status: 'completed', currency: BOOKS, totalAmountCents: cents,
  lines: [{ accountId: debit, amountCents: cents }, { accountId: credit, amountCents: -cents }], ...more,
}) as unknown as Transaction;
const contextOf = (entries: Transaction[]) => buildAlgorithmContext(entries, accounts, '2026-06-30', { start: '2026-06-01', end: '2026-06-30' }, BOOKS);
const spending = (entries: Transaction[]) => {
  const { metrics, charts } = EXPENSE_VELOCITY_ALGO.compute(contextOf(entries), { spikeThresholdPct: 50, movingAverageDays: 3 });
  return { spikes: metrics[0].value, most: metrics[1].value, latest: metrics[2].value, days: (charts[0].data as Array<Record<string, unknown>>).map(d => d['Daily Volume']) };
};
const money = (cents: number) => formatCurrency(cents, BOOKS);
const daily = [1, 2, 3, 4, 5].map(day => entry(`fuel ${day}`, day, 'fuel', 'cash', 1_000));

test('a refund takes away from the day it came, whatever the entry calls itself', () => {
  // day 4: 1,000 spent and 400 given back; day 5: 1,000. No day is 50% above the three before it
  assert.deepEqual(spending([...daily, entry('refund', 4, 'cash', 'fuel', 400, { type: 'expense' })]), { spikes: 0, most: money(1_000), latest: money(1_000), days: [0.6, 1] });
});

test('paying a bill is not spending a second time, though the entry is an expense by type', () => {
  assert.deepEqual(spending([...daily, entry('bill paid', 5, 'payable', 'cash', 9_000, { type: 'expense' })]).days, [1, 1]);
});

test('an entry taken back is no spike, on either day', () => {
  const wrong = [entry('typed wrong', 4, 'fuel', 'cash', 90_000), entry('taken back', 5, 'cash', 'fuel', 90_000, { metadata: { isReversal: true, reversesTxId: 'typed wrong' } })];
  assert.deepEqual(spending([...daily, ...wrong]), { spikes: 0, most: money(1_000), latest: money(1_000), days: [1, 1] });
});

const duplicates = (entries: Transaction[]) => (ANOMALY_DETECTION_ALGO.compute(contextOf(entries), { windowDays: 3, zScoreThreshold: 3.5 }).rows ?? [])
  .filter(row => row.type === 'Potential Duplicate').map(row => row.sourceIds);

test('duplicates are told by the words of the description in any alphabet, and one taken back is none', () => {
  const said = (id: string, description: string, more = {}) => entry(id, 2, 'fuel', 'cash', 5_000, { description, ...more });
  assert.deepEqual(duplicates([said('a', 'דלק לרכב'), said('b', 'שכר דירה'), said('c', 'Топливо')]), []);
  assert.deepEqual(duplicates([said('a', 'דלק לרכב'), said('b', 'דלק, לרכב')]), [['a', 'b']]);
  assert.deepEqual(duplicates([said('a', 'Fuel!'), said('b', 'fuel')]), [['a', 'b']]);
  assert.deepEqual(duplicates([said('a', 'Fuel'), said('b', 'Fuel'), said('c', 'Reversal of Fuel', { metadata: { isReversal: true, reversesTxId: 'b' } })]), []);
});

test('the audit log: equal invoices to different customers on one day are not duplicates', () => {
  const count = (entries: Transaction[]) => ledgerComplianceStats(entries)[2].count;
  const invoice = (n: number, customerId: string, more = {}) => entry(`Invoice ${n}`, 1, 'owed', 'sales', 7_000, { metadata: { customerId }, ...more });
  assert.equal(count([invoice(1, 'c1'), invoice(2, 'c2'), invoice(3, 'c3')]), 0);
  assert.equal(count([invoice(1, 'c1'), invoice(2, 'c1'), invoice(3, 'c3')]), 1);
  assert.equal(count([entry('Rent', 1, 'fuel', 'cash', 7_000), entry('Water', 1, 'fuel', 'cash', 7_000)]), 0);
  assert.equal(count([invoice(1, 'c1'), invoice(2, 'c1'), entry('undo', 1, 'sales', 'owed', 7_000, { metadata: { isReversal: true, reversesTxId: 'Invoice 2', customerId: 'c1' } })]), 0);
});
