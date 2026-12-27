/**
 * Four tools that look for a pattern in the entries: what repeats, which words go with which account, what may be paid twice and
 * what stands apart. Each has to read any alphabet and know the side of an entry that says what it was for. Worked out by hand.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AUTO_SETUP_ALGO } from '../lib/algorithms/auto-setup';
import { DUPLICATE_DETECTION_ALGO } from '../lib/algorithms/duplicate-detection';
import { heuristicPipeline } from '../lib/algorithms/heuristic-pipeline';
import { ISOLATION_FOREST_ALGO } from '../lib/algorithms/isolation-forest-algo';
import { RECEIPT_CAPTURE_ALGO } from '../lib/algorithms/receipt-capture';
import { detectRecurrences } from '../lib/algorithms/recurrence';
import { induceRules, RULE_INDUCTION_ALGO } from '../lib/algorithms/rule-induction';
import { buildAlgorithmContext } from '../lib/algorithms/types';
import type { ChartAccount, Transaction } from '../types';

const accounts = [
  { id: 'bank', name: 'Bank', type: 'asset', category: 'Cash' }, { id: 'owed', name: 'Receivable', type: 'asset', category: 'Accounts Receivable' }, { id: 'payable', name: 'Payable', type: 'liability', category: 'Accounts Payable' },
  { id: 'rent', name: 'Rent', type: 'expense', category: 'Premises' }, { id: 'fuel', name: 'Fuel', type: 'expense', category: 'Vans' }, { id: 'sales', name: 'Sales', type: 'income', category: 'Sales' },
] as unknown as ChartAccount[];
const books = (currency: string) => {
  const entry = (id: string, date: string, description: string, from: string, to: string, cents: number, metadata = {}) => ({
    id, date, description, type: 'journal', status: 'completed', currency, totalAmountCents: cents, metadata, verification: { status: 'verified' },
    // the money side first, as many imports write it
    lines: [{ accountId: from, accountName: 'Old name', amountCents: -cents }, { accountId: to, accountName: 'Old name', amountCents: cents }],
  }) as unknown as Transaction;
  const context = (entries: Transaction[]) => buildAlgorithmContext(entries, accounts, '2026-12-31', { start: '2026-01-01', end: '2026-12-31' }, currency);
  return { entry, context };
};

test('what repeats is told apart in any alphabet, and one taken back does not repeat', () => {
  const { entry } = books('ILS');
  const monthly = (word: string, account: string, cents: number) => ['01', '02', '03'].map(m => entry(`${account}${m}`, `2026-${m}-01`, `${word} ${m}`, 'bank', account, cents));
  const found = (entries: Transaction[]) => detectRecurrences(entries, 'ILS', 3).map(r => [r.medianAmount, r.txCount, r.confidence]);
  assert.deepEqual(found([...monthly('שכר דירה', 'rent', 500_000), ...monthly('דלק', 'fuel', 30_000)]), [[500_000, 3, 'High'], [30_000, 3, 'High']]);
  const undo = entry('undo', '2026-03-02', 'ביטול', 'rent', 'bank', 500_000, { isReversal: true, reversesTxId: 'rent03' });
  assert.deepEqual(found([...monthly('שכר דירה', 'rent', 500_000), undo]), []);
});

test('the words of an entry go with the account it was for, by its name today', () => {
  const { entry, context } = books('EUR');
  const entries = [1, 2, 3].map(n => entry(`f${n}`, `2026-03-0${n}`, 'Diesel', 'bank', 'fuel', 4_000));
  assert.deepEqual(induceRules(entries, 3, 0.85, accounts).map(r => [r.condition, r.targetAccount, r.support, r.confidence]), [['diesel', 'Fuel', 3, 1]]);
  assert.equal(RULE_INDUCTION_ALGO.compute(context(entries), { minSupport: 3, minConfidence: 85 }).metrics[2].value, 1);
});

for (const [currency, unit] of [['USD', 100], ['JPY', 1], ['KWD', 1_000]] as const) {
  test(`paid twice, in ${currency}: not an invoice and its payment, not one taken back, and the sizes are in the books' currency`, () => {
    const { entry, context } = books(currency);
    const run = (entries: Transaction[]) => DUPLICATE_DETECTION_ALGO.compute(context(entries), { timeWindowDays: 3 });
    const counts = (entries: Transaction[]) => run(entries).metrics.slice(0, 2).map(m => m.value);
    const invoice = entry('i', '2026-04-01', 'Invoice INV-1 - Orchard', 'sales', 'owed', 600 * unit);
    assert.deepEqual(counts([invoice, entry('p', '2026-04-02', 'Payment for invoice INV-1', 'owed', 'bank', 600 * unit)]), [0, 0]);
    // the same sale put in again straight to the bank: income moves the same way twice
    assert.deepEqual(counts([invoice, entry('again', '2026-04-02', 'Orchard invoice INV-1', 'sales', 'bank', 600 * unit)]), [0, 1]);
    const twice = [entry('a', '2026-05-01', 'Diesel', 'bank', 'fuel', 600 * unit), entry('b', '2026-05-02', 'Diesel', 'bank', 'fuel', 600 * unit)];
    assert.deepEqual(counts(twice), [1, 0]);
    assert.deepEqual((run(twice).charts[0].data as Array<{ Count: number }>).map(d => d.Count), [0, 0, 1, 0]);
    assert.deepEqual(counts([...twice, entry('undo', '2026-05-03', 'Reversal of Diesel', 'fuel', 'bank', 600 * unit, { isReversal: true, reversesTxId: 'b' })]), [0, 0]);
    // four units is a small fee in any currency; six is not
    assert.deepEqual([4, 6].map(units => counts(twice.map(t => ({ ...t, lines: t.lines.map(l => ({ ...l, amountCents: Math.sign(l.amountCents) * units * unit })) }) as Transaction))[0]), [0, 1]);
  });
}

test('what stands apart is listed under the account it was for', () => {
  const { entry, context } = books('EUR');
  const entries = [...Array.from({ length: 30 }, (_, i) => entry(`n${i}`, '2026-06-01', 'Diesel', 'bank', 'fuel', 4_000)), entry('odd', '2026-06-02', 'Rent', 'bank', 'rent', 9_000_000)];
  const rows = ISOLATION_FOREST_ALGO.compute(context(entries), { trees: 100, threshold: 0.5 }).rows ?? [];
  assert.equal(rows.find(row => row.id === 'odd')?.account, 'Rent');
});

test('a payee that repeats is one supplier by today\'s name, and a whole hundred is one in the books\' currency', () => {
  for (const [currency, unit] of [['USD', 100], ['JPY', 1], ['KWD', 1_000]] as const) {
    const { entry } = books(currency);
    const bills = [1, 2, 3].map(n => ({ ...entry(`b${n}`, `2026-07-0${n}`, `Bill ${n}`, 'payable', 'fuel', 300 * unit, { vendorId: 'v1' }), payee: n === 1 ? 'Old Pump' : 'Pump House' }) as Transaction);
    // 45 units and one smallest coin more is nobody's whole hundred
    const odd = entry('odd', '2026-07-09', 'Something else', 'bank', 'rent', 45 * unit + 1);
    const ctx = buildAlgorithmContext([...bills, odd], accounts, '2026-12-31', { start: '2026-01-01', end: '2026-12-31' }, currency, { vendors: [{ id: 'v1', name: 'Pump House' }] } as never);
    assert.deepEqual(heuristicPipeline.compute(ctx, { automation: 85 }).metrics.map(m => m.value), ['75.0%', 1, 3], currency);
    assert.equal(RECEIPT_CAPTURE_ALGO.compute(ctx, { receiptText: 'PUMP HOUSE\n2026-07-01\nTotal 5' }).metrics[0].value, 'Pump House');
  }
});

test('the words these books use most are drawn, in any alphabet', () => {
  const { entry, context } = books('ILS');
  const result = AUTO_SETUP_ALGO.compute(context([entry('a', '2026-08-01', 'דלק לרכב', 'bank', 'fuel', 100), entry('b', '2026-08-02', 'דלק', 'bank', 'fuel', 100)]), {});
  assert.deepEqual(result.charts[0].data, [{ name: 'דלק', count: 2 }, { name: 'לרכב', count: 1 }]);
});
