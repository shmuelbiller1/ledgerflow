/**
 * TB-9: a labelled cash flow never refuses the whole report because some cash cannot be attributed.
 * It shows the rest on its usual lines and puts the unexplained cash on its own named line, counts every
 * entry that had the pattern, and the same rule holds for cash-only transfers between labels.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import type { ChartAccount, DimensionNode, Transaction, TransactionLine } from '../types';
import { parseLabelExpression, resolveLabelExpression } from '../lib/labelExpression';
import { computeCashFlow, scopeCashFlowToLabels } from '../server/reports/computeReports';

const accounts: ChartAccount[] = [
  { id: 'bank', code: '1000', name: 'Bank', type: 'asset', category: 'Cash' },
  { id: 'sales', code: '4000', name: 'Sales', type: 'income', category: 'Revenue' },
] as ChartAccount[];

const catalog = {
  dimensions: [{ id: 'company', name: 'Company' }],
  nodes: [
    { id: 'A', dimensionId: 'company', description: 'Alpha' },
    { id: 'B', dimensionId: 'company', description: 'Beta' },
  ] as DimensionNode[],
};
const expr = resolveLabelExpression(parseLabelExpression('company=A'), catalog);

const line = (accountId: string, amountCents: number, company?: string): TransactionLine =>
  ({ accountId, amountCents, ...(company ? { dimensions: { company } } : {}) });
const tx = (id: string, date: string, lines: TransactionLine[]): Transaction =>
  ({ id, uid: 'u', workspaceId: 'w', date, description: id, status: 'completed', type: 'actual', lines } as Transaction);

test('TB-9: three mixed entries show the rest and put all three entries’ unexplained cash on one named line', () => {
  const mixed = ['m1', 'm2', 'm3'].map((id, i) => tx(id, `2026-03-0${i + 1}`, [
    line('bank', 10_000),
    line('sales', -6_000, 'A'),
    line('sales', -4_000, 'B'),
  ]));
  const known = tx('known', '2026-03-09', [line('bank', 5_000), line('sales', -5_000, 'A')]);
  const all = [...mixed, known];
  const scoped = scopeCashFlowToLabels(accounts, all, expr, 'USD', { startDate: '2026-03-01', endDate: '2026-03-31' });
  assert.equal(scoped.length, 4, 'the mixed entries are kept, not refused');
  const cf = computeCashFlow(accounts, scoped, '2026-03-01', '2026-03-31', 'USD');
  assert.equal(cf.unexplained.name, 'Unexplained cash');
  assert.equal(cf.unexplained.total, 30_000);
  assert.equal(cf.unexplained.inflow, 30_000);
  assert.equal(cf.unexplainedCashCents, 30_000);
  assert.equal(cf.unexplainedCash.count, 3, 'all three entries are counted, not 1');
  assert.deepEqual(cf.unexplainedCash.entries.map(e => [e.id, e.amountCents]), [['m1', 10_000], ['m2', 10_000], ['m3', 10_000]]);
  assert.equal(cf.operating.total, 5_000, 'the known Alpha receipt stays on its normal line');
  assert.equal(cf.netChange, 35_000, 'the unexplained line is part of the statement');
  assert.equal(cf.operating.total + cf.investing.total + cf.financing.total + cf.unexplained.total, cf.netChange);
});

test('TB-9: a transfer between two labels is shown as unexplained cash, not refused or dropped', () => {
  const transfer = tx('transfer', '2026-03-05', [
    line('bank', 10_000, 'B'),
    line('bank', -10_000, 'A'),
  ]);
  const scoped = scopeCashFlowToLabels(accounts, [transfer], expr, 'USD', { startDate: '2026-03-01', endDate: '2026-03-31' });
  assert.equal(scoped.length, 1, 'the transfer is kept, not refused');
  const cf = computeCashFlow(accounts, scoped, '2026-03-01', '2026-03-31', 'USD');
  assert.equal(cf.unexplained.name, 'Unexplained cash');
  assert.equal(cf.unexplained.total, -10_000);
  assert.equal(cf.unexplainedCash.count, 1);
  assert.equal(cf.netChange, -10_000, 'the labelled cash movement is not dropped');
});
