import test from 'node:test';
import assert from 'node:assert/strict';
import { computeProjectProfitability } from '../lib/projectProfitability';
import { profitByLabel } from '../server/reports/byLabel';
import { CUR1_CASES, cur1Accounts, cur1Entry } from './helpers/cur1Fixtures';

for (const c of CUR1_CASES) {
  test(`CUR-1a: project expense equals the live label report and conserved whole (${c.books})`, () => {
    const entry = cur1Entry(c);
    const before = JSON.stringify(entry);
    const ignored = [cur1Entry(c, { id: 'draft', status: 'draft' }), cur1Entry(c, { id: 'later', date: '2026-04-01' })];
    const rows = computeProjectProfitability({ invoices: [], accounts: cur1Accounts, transactions: [entry, ...ignored], baseCurrency: c.books,
      startDate: '2026-03-01', endDate: '2026-03-31' });
    const live = profitByLabel(cur1Accounts, [entry, ...ignored], 'project', '2026-03-01', '2026-03-31', c.books);
    for (const [i, name] of ['Alpha', 'Beta'].entries()) {
      assert.equal(rows.find(r => r.project === name)?.expenseCents, c.parts[i]);
      assert.equal(rows.find(r => r.project === name)?.expenseCents, live.columns.find(r => r.value === name)?.expense);
    }
    assert.equal(rows.reduce((s, r) => s + r.expenseCents, 0), c.whole);
    const reversed = { ...entry, id: 'reverse', lines: entry.lines.map(l => ({ ...l, amountCents: -l.amountCents })) };
    assert.ok(computeProjectProfitability({ invoices: [], accounts: cur1Accounts, transactions: [entry, reversed], baseCurrency: c.books }).every(r => r.expenseCents === 0));
    assert.equal(JSON.stringify(entry), before, 'read-only report does not mutate the source');
  });
}
