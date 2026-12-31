import test from 'node:test';
import assert from 'node:assert/strict';
import { scopeTransactionsToLabel, scopeEntriesContainingLabel } from '../lib/reportLabelScope';
import { computeProfitAndLoss } from '../server/reports/computeReports';
import { profitByLabel } from '../server/reports/byLabel';
import { CUR1_CASES, cur1Accounts, cur1Entry, cur1Nodes } from './helpers/cur1Fixtures';

for (const c of CUR1_CASES) {
  test(`CUR-1c: offline label scope equals server P&L, preserving stored home and reversal (${c.books})`, () => {
    for (const stored of [false, true]) {
      const entry = cur1Entry(c);
      if (stored) entry.lines = entry.lines.map(l => ({ ...l, baseAmountCents: l.amountCents > 0 ? 9 : -9 }));
      const want = stored ? [5, 4] : c.parts;
      for (const [i, value] of ['Alpha', 'Beta'].entries()) {
        const filter = { dimensionId: 'project', value };
        for (const scope of [scopeTransactionsToLabel, scopeEntriesContainingLabel]) {
          const kept = scope([entry], filter, cur1Nodes, c.books);
          const pl = computeProfitAndLoss(cur1Accounts, kept, '2026-03-01', '2026-03-31', c.books);
          assert.equal(pl.expense.total, want[i]);
          const reversed = { ...entry, id: 'reverse', lines: entry.lines.map(l => ({ ...l, amountCents: -l.amountCents,
            ...(l.baseAmountCents !== undefined ? { baseAmountCents: -l.baseAmountCents } : {}) })) };
          const cancelled = scope([entry, reversed], filter, cur1Nodes, c.books);
          assert.equal(computeProfitAndLoss(cur1Accounts, cancelled, '2026-03-01', '2026-03-31', c.books).expense.total, 0);
        }
        const live = profitByLabel(cur1Accounts, [entry], 'project', '2026-03-01', '2026-03-31', c.books);
        assert.equal(live.columns.find(col => col.value === value)?.expense, want[i]);
      }
    }
  });
}
