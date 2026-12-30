import { test } from 'node:test';
import assert from 'node:assert/strict';
import { calculateFilteredTotals } from '../lib/txFilters';
import type { ChartAccount, Transaction } from '../types';

// BUG-01: the transaction list's money in / money out keep the side of each line.
const accounts = [
  { id: 'bank', name: 'Bank', type: 'asset', category: 'Cash' },
  { id: 'sales', name: 'Sales', type: 'income', category: 'Revenue' },
  { id: 'rent', name: 'Rent', type: 'expense', category: 'Operating' },
] as ChartAccount[];
const tx = (id: string, lines: Array<[string, number]>, type?: string, extra: Record<string, unknown> = {}) =>
  ({ id, date: '2026-05-01', status: 'completed', type, lines: lines.map(([accountId, amountCents]) => ({ accountId, amountCents })), ...extra }) as unknown as Transaction;

test('a sale and its exact reversal: 1,000 in and 1,000 out', () => {
  const r = calculateFilteredTotals([tx('s', [['bank', 1000], ['sales', -1000]], 'income'), tx('sr', [['bank', -1000], ['sales', 1000]], 'income')], accounts, 'USD');
  assert.deepEqual([r.inflowCents, r.outflowCents], [1000, 1000]);
});

test('rent and its exact reversal: 200 out and 200 in', () => {
  const r = calculateFilteredTotals([tx('r', [['rent', 200], ['bank', -200]], 'expense'), tx('rr', [['rent', -200], ['bank', 200]], 'expense')], accounts, 'USD');
  assert.deepEqual([r.inflowCents, r.outflowCents], [200, 200]);
});

test('an ordinary sale and expense are counted once each', () => {
  const r = calculateFilteredTotals([tx('s', [['bank', 1000], ['sales', -1000]]), tx('r', [['rent', 300], ['bank', -300]])], accounts, 'USD');
  assert.deepEqual([r.inflowCents, r.outflowCents], [1000, 300]);
});

test('In/Out views differ for a reversed entry: all activity keeps it, effective activity leaves out the pair', () => {
  const original = tx('s', [['bank', 1000], ['sales', -1000]], 'income', { metadata: { reversalEventId: 'rev-1' } });
  const reversal = tx('sr', [['bank', -1000], ['sales', 1000]], 'income', { metadata: { isReversal: true, reversesTxId: 's' } });
  const all = calculateFilteredTotals([original, reversal], accounts, 'USD');
  const effective = calculateFilteredTotals([original, reversal], accounts, 'USD', { includeReversed: false });
  assert.deepEqual([all.inflowCents, all.outflowCents], [1000, 1000]);
  assert.deepEqual([effective.inflowCents, effective.outflowCents], [0, 0]);
  // a corrected replacement counts once in effective activity and adds to the audit view
  const replacement = tx('s2', [['bank', 1000], ['sales', -1000]], 'income');
  const corrected = calculateFilteredTotals([original, reversal, replacement], accounts, 'USD', { includeReversed: false });
  assert.deepEqual([corrected.inflowCents, corrected.outflowCents], [1000, 0]);
  const correctedAll = calculateFilteredTotals([original, reversal, replacement], accounts, 'USD');
  assert.deepEqual([correctedAll.inflowCents, correctedAll.outflowCents], [2000, 1000]);
});

test('effective activity also leaves out a reversal that names its original only by id', () => {
  const original = tx('r', [['rent', 200], ['bank', -200]], 'expense');
  const reversal = tx('rr', [['rent', -200], ['bank', 200]], 'expense', { metadata: { isReversal: true, reversesTxId: 'r' } });
  const all = calculateFilteredTotals([original, reversal], accounts, 'USD');
  const effective = calculateFilteredTotals([original, reversal], accounts, 'USD', { includeReversed: false });
  assert.deepEqual([all.inflowCents, all.outflowCents], [200, 200]);
  assert.deepEqual([effective.inflowCents, effective.outflowCents], [0, 0]);
});
