/**
 * ARCH-6: one dimension engine. Every report that groups by a label splits lines the same way
 * (`lineLabelShares`): a line split across values by its allocations is shared out in whole cents, and
 * grouping by any label never gains or loses a cent: the columns add back to the ledger total.
 */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { lineLabelShares } from '../lib/labelShares';
import { profitByLabel } from '../server/reports/byLabel';
import { computeProfitAndLoss } from '../server/reports/computeReports';
import type { Transaction, TransactionLine } from '../types';
import { makeChartAccount, makeTransaction } from './fixtures';

const accounts = [
  makeChartAccount({ id: 'cash', code: '1000', name: 'Cash', type: 'asset', category: 'Cash' }),
  makeChartAccount({ id: 'rent', code: '4000', name: 'Rent', type: 'income', category: 'Revenue' }),
  makeChartAccount({ id: 'repairs', code: '6100', name: 'Repairs', type: 'expense', category: 'Expenses' }),
  makeChartAccount({ id: 'power', code: '6200', name: 'Electricity', type: 'expense', category: 'Expenses' }),
];
const entry = (id: string, lines: TransactionLine[]) =>
  makeTransaction({ id, date: '2026-03-15', lines, totalAmountCents: lines.reduce((s, l) => s + Math.max(0, l.amountCents), 0) }) as Transaction;

describe('ARCH-6: one dimension engine in every report', () => {
  test('a line split across two houses is shared out by weight, never given whole to one', () => {
    const bill = entry('bill', [
      { accountId: 'power', amountCents: 10_001, splitAllocations: [
        { dimensions: { property: 'House 1' }, weight: 0.5 },
        { dimensions: { property: 'House 2' }, weight: 0.5 },
      ] },
      { accountId: 'cash', amountCents: -10_001, dimensions: { property: 'House 1' } },
    ]);
    const report = profitByLabel(accounts, [bill], 'property', '2026-03-01', '2026-03-31', 'USD');
    const expense = Object.fromEntries(report.columns.map(c => [c.value, c.expense]));
    assert.equal(expense['House 1'] + expense['House 2'], 10_001);
    assert.ok(Math.abs(expense['House 1'] - expense['House 2']) <= 1, JSON.stringify(expense));
    assert.equal(report.total.expense, 10_001);
  });

  test("a line's shares add back to the line in both currencies, and merge allocations of one value", () => {
    const line: TransactionLine = { accountId: 'repairs', amountCents: 1_000, baseAmountCents: 3_337, splitAllocations: [
      { dimensions: { property: 'A' }, weight: 1 }, { dimensions: { property: 'B' }, weight: 1 }, { dimensions: { property: 'A' }, weight: 1 },
    ] };
    const parts = lineLabelShares(line, undefined, 'property', 'USD');
    assert.deepEqual(parts.map(p => p.value), ['A', 'B']);
    assert.equal(parts.reduce((s, p) => s + p.line.amountCents, 0), 1_000);
    assert.equal(parts.reduce((s, p) => s + (p.line.baseAmountCents ?? 0), 0), 3_337);
    assert.ok(parts.every(p => p.line.splitAllocations === undefined));
  });

  test('allocations that do not name the label, or weights that cannot share, leave the line whole', () => {
    const other: TransactionLine = { accountId: 'repairs', amountCents: 500, dimensions: { property: 'A' }, splitAllocations: [{ dimensions: { project: 'X' }, weight: 1 }] };
    assert.deepEqual(lineLabelShares(other, undefined, 'property', 'USD').map(p => [p.value, p.line.amountCents]), [['A', 500]]);
    const broken: TransactionLine = { accountId: 'repairs', amountCents: 500, splitAllocations: [{ dimensions: { property: 'A' }, weight: -1 }, { dimensions: { property: 'B' }, weight: 2 }] };
    assert.deepEqual(lineLabelShares(broken, undefined, 'property', 'USD').map(p => p.line.amountCents), [500]);
  });

  test('property: for any ledger and any label, the columns add back to the P&L, account by account', () => {
    let seed = 6;
    const rnd = (n: number) => { seed = (seed * 1103515245 + 12345) % 2 ** 31; return seed % n; };
    const values = ['A', 'B', 'C', ''];
    for (let run = 0; run < 150; run++) {
      const ledger: Transaction[] = [];
      for (let e = 0; e < 1 + rnd(6); e++) {
        const lines: TransactionLine[] = [];
        let net = 0;
        for (let i = 0; i < 1 + rnd(4); i++) {
          const accountId = ['rent', 'repairs', 'power'][rnd(3)];
          const amountCents = (1 + rnd(99_999)) * (accountId === 'rent' ? -1 : 1);
          net += amountCents;
          const v = values[rnd(4)];
          const line: TransactionLine = { accountId, amountCents, ...(v ? { dimensions: { property: v } } : {}) };
          if (rnd(3) === 0) line.splitAllocations = [1, 2, 3].slice(0, 1 + rnd(3)).map(() => ({ dimensions: { property: values[rnd(3)] }, weight: 1 + rnd(5) }));
          lines.push(line);
        }
        lines.push({ accountId: 'cash', amountCents: -net, ...(rnd(2) ? { dimensions: { property: values[rnd(3)] } } : {}) });
        ledger.push(entry(`e${run}-${e}`, lines));
      }
      const report = profitByLabel(accounts, ledger, 'property', '2026-03-01', '2026-03-31', 'USD');
      const pl = computeProfitAndLoss(accounts, ledger, '2026-03-01', '2026-03-31', 'USD');
      for (const key of ['income', 'cogs', 'expense', 'netIncome'] as const) {
        assert.equal(report.columns.reduce((s, c) => s + c[key], 0), report.total[key], `run ${run} ${key}`);
      }
      assert.equal(report.total.netIncome, pl.netIncome, `run ${run} total is the P&L`);
      for (const id of ['rent', 'repairs', 'power']) {
        const fromColumns = report.columns.reduce((s, c) => s + (c.accounts[id] ?? 0), 0);
        const section = id === 'rent' ? pl.income : pl.expense;
        assert.equal(fromColumns, section.accounts[id]?.balance ?? 0, `run ${run} account ${id}`);
      }
    }
  });
});
