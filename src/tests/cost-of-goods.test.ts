/** HARD-5: "Cost of Goods Sold" typed as an ordinary expense is above gross profit, in the total as well as in the list. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { isCostOfGoods } from '../lib/costOfGoods';
import { calculateNetIncome } from '../lib/txFilters';
import { computeBalanceSheet, computeProfitAndLoss } from '../server/reports/computeReports';
import type { ChartAccount, Transaction } from '../types';

const account = (id: string, name: string, type: string, more: Partial<ChartAccount> = {}) => ({ id, name, type, code: id, ...more }) as ChartAccount;
const chart = [
  account('bank', 'Checking', 'asset', { category: 'Cash' }), account('sales', 'Sales', 'revenue'), account('cost', 'Cost of Goods Sold', 'expense'),
  account('rent', 'Rent', 'expense'), account('stock', 'COGS clearing', 'asset'),
];
const entry = (id: string, debit: string, credit: string, amountCents: number) =>
  ({ id, date: '2026-05-04', status: 'posted', type: 'actual', currency: 'USD', lines: [{ accountId: debit, amountCents }, { accountId: credit, amountCents: -amountCents }] }) as unknown as Transaction;
const entries = [entry('1', 'bank', 'sales', 1000_00), entry('2', 'cost', 'stock', 400_00), entry('3', 'rent', 'bank', 100_00)];

test('the total is the sum of the accounts listed under it, and gross profit takes the cost off', () => {
  const pl = computeProfitAndLoss(chart, entries, '2026-01-01', '2026-12-31', 'USD');
  assert.deepEqual([pl.income.total, pl.cogs.total, pl.grossProfit, pl.expense.total, pl.netIncome], [1000_00, 400_00, 600_00, 100_00, 500_00]);
  assert.deepEqual(Object.keys(pl.cogs.accounts), ['cost']);
  assert.equal(Object.values(pl.cogs.accounts).reduce((sum, a) => sum + a.balance, 0), pl.cogs.total);
  assert.equal(Object.values(pl.expense.accounts).reduce((sum, a) => sum + a.balance, 0), pl.expense.total);
  assert.equal(calculateNetIncome(entries, chart, undefined, undefined, 'USD').netIncome, 500_00, 'what is left at the end does not change');
});

test('an asset with that name stays on the balance sheet, and the sheet balances', () => {
  assert.equal(isCostOfGoods(chart[4]), false);
  const sheet = computeBalanceSheet(chart, entries, '2026-12-31', undefined, 'USD');
  assert.equal(sheet.totalAssets, 500_00);
  assert.equal(sheet.netIncome, 500_00);
});

test('the type, the category and the role say it too', () => {
  for (const more of [{ type: 'cost_of_goods' }, { category: 'COGS' }, { category: 'Direct Costs' }, { role: 'cogs' }]) assert.equal(isCostOfGoods(account('x', 'Materials', 'expense', more as Partial<ChartAccount>)), true, JSON.stringify(more));
  assert.equal(isCostOfGoods(account('x', 'Rent', 'expense')), false);
});
