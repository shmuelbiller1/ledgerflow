/**
 * F-13: cash flow has operating, investing and financing sections; every line carries its section;
 * a line that cannot be placed stays in operating and is marked; the company label filter narrows
 * to that company's labelled cash and never refuses the report.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { computeCashFlow, isCashFlowCashAccount, scopeCashFlowToLabels } from '../server/reports/computeReports';
import { parseLabelExpression, resolveLabelExpression } from '../lib/labelExpression';
import { makeChartAccount, makeTransaction } from './fixtures';
import type { ChartAccount, DimensionNode, Transaction } from '../types';

const acc = (id: string, type: ChartAccount['type'], category: string, name = id, code = '9999') =>
  makeChartAccount({ id, type, category, name, code });
const accounts = [
  acc('bank', 'asset', 'Cash', 'Bank', '1000'),
  acc('bankA', 'asset', 'Cash', 'Bank A', '1010'),
  acc('bankB', 'asset', 'Cash', 'Bank B', '1020'),
  acc('equipment', 'asset', 'Fixed Assets', 'Equipment', '1500'),
  acc('investment', 'asset', 'Investments', 'Shares', '1600'),
  acc('loan', 'liability', 'Long Term Liabilities', 'Bank Loan', '2500'),
  acc('equity', 'equity', 'Equity', 'Owner Capital', '3000'),
  acc('sales', 'income', 'Revenue', 'Sales', '4000'),
  acc('rent', 'expense', 'Operating', 'Rent', '6000'),
];
let n = 0;
const entry = (lines: Array<[string, number, Record<string, string>?]>, description = `entry ${n + 1}`) =>
  makeTransaction({
    id: `f13-${++n}`, date: '2026-05-10', description,
    lines: lines.map(([accountId, amountCents, dimensions]) => ({ accountId, amountCents, ...(dimensions ? { dimensions } : {}) })),
  });

test('F-13: owner, loan, asset and investment cash lands in financing/investing; unplaced goes to operating and is marked', () => {
  const ledger: Transaction[] = [
    entry([['bank', 50_000], ['equity', -50_000]], 'owner capital'),
    entry([['bank', 30_000], ['loan', -30_000]], 'loan taken'),
    entry([['loan', 10_000], ['bank', -10_000]], 'loan repaid'),
    entry([['equity', 5_000], ['bank', -5_000]], 'owner draw'),
    entry([['equipment', 20_000], ['bank', -20_000]], 'buy equipment'),
    entry([['investment', 15_000], ['bank', -15_000]], 'buy shares'),
    entry([['bank', 12_000], ['sales', -12_000]], 'cash sale'),
    entry([['rent', 4_000], ['bank', -4_000]], 'pay rent'),
    entry([['missing-account', 1_000], ['bank', -1_000]], 'unknown counterpart'),
  ];
  const cf = computeCashFlow(accounts, ledger, '2026-01-01', '2026-12-31', 'USD');
  assert.deepEqual([cf.financing.total, cf.financing.inflow, cf.financing.outflow], [65_000, 80_000, 15_000]);
  assert.deepEqual([cf.investing.total, cf.investing.inflow, cf.investing.outflow], [-35_000, 0, 35_000]);
  assert.deepEqual([cf.operating.total, cf.operating.inflow, cf.operating.outflow], [7_000, 12_000, 5_000]);
  assert.deepEqual(cf.unplaced, { count: 1, amount: -1_000 });
  const cash = new Set(accounts.filter(isCashFlowCashAccount).map(a => a.id));
  const cashChange = ledger.reduce((sum, tx) => sum + tx.lines.filter(l => cash.has(l.accountId))
    .reduce((s, l) => s + Math.round(l.amountCents * (tx.exchangeRate ?? 1)), 0), 0);
  assert.equal(cf.netChange, 37_000);
  assert.equal(cf.operating.total + cf.investing.total + cf.financing.total, cf.netChange);
  assert.equal(cf.netChange, cashChange);

  // every line says its section and entry, so a figure can be checked against the entry that made it
  const allLines = [...cf.operating.lines, ...cf.investing.lines, ...cf.financing.lines];
  for (const line of allLines) {
    assert.ok(line.transactionId);
    assert.ok(line.date);
    assert.equal(line.section, cf.operating.lines.includes(line) ? 'operating' : cf.investing.lines.includes(line) ? 'investing' : 'financing');
  }
  const unknown = cf.operating.lines.find(l => l.description === 'unknown counterpart');
  assert.equal(unknown?.unplaced, true);
  assert.equal(unknown?.unplacedReason, 'unknown-account');
  assert.equal(unknown?.section, 'operating');
});

const books = { dimensions: [{ id: 'world', name: 'Company', isWorld: true }] };
const nodes: DimensionNode[] = ['A', 'B', 'C'].map(id => ({ id, dimensionId: 'world', description: `${id} company` })) as DimensionNode[];
const company = (value: string) => resolveLabelExpression(parseLabelExpression(`world=${value}`), { ...books, nodes });

test('F-13: company label narrows to that company’s labelled cash and never refuses a shared unlabelled bank line', () => {
  const shared = makeTransaction({
    id: 'f13-shared', date: '2026-05-11', description: 'shared receipt',
    lines: [
      { accountId: 'bank', amountCents: 10_000 },
      { accountId: 'sales', amountCents: -6_000, dimensions: { world: 'A' } },
      { accountId: 'sales', amountCents: -4_000, dimensions: { world: 'B' } },
    ],
  });
  const aSale = makeTransaction({
    id: 'f13-a', date: '2026-05-12', description: 'A sale',
    lines: [
      { accountId: 'bankA', amountCents: 2_000, dimensions: { world: 'A' } },
      { accountId: 'sales', amountCents: -2_000, dimensions: { world: 'A' } },
    ],
  });
  const ledger = [shared, aSale];
  const scopedA = scopeCashFlowToLabels(accounts, ledger, company('A'), 'USD', { startDate: '2026-05-01', endDate: '2026-05-31' });
  const cfA = computeCashFlow(accounts, scopedA, '2026-05-01', '2026-05-31', 'USD');
  assert.equal(cfA.netChange, 2_000, 'A keeps its labelled cash sale, not the unlabelled shared bank line');
  assert.equal(cfA.operating.total, 2_000);
  assert.equal(cfA.operating.lines.some(l => l.transactionId === 'f13-shared'), false);

  const scopedC = scopeCashFlowToLabels(accounts, ledger, company('C'), 'USD', { startDate: '2026-05-01', endDate: '2026-05-31' });
  const cfC = computeCashFlow(accounts, scopedC, '2026-05-01', '2026-05-31', 'USD');
  assert.equal(scopedC.length, 0, 'a company with no cash movement is empty');
  assert.deepEqual([cfC.operating.total, cfC.investing.total, cfC.financing.total, cfC.netChange], [0, 0, 0, 0]);
});

test('F-13: a transfer between two companies’ bank lines stays in each company’s statement as an unplaced operating line', () => {
  const transfer = makeTransaction({
    id: 'f13-transfer', date: '2026-05-13', description: 'transfer between companies',
    lines: [
      { accountId: 'bankA', amountCents: 10_000, dimensions: { world: 'A' } },
      { accountId: 'bankB', amountCents: -10_000, dimensions: { world: 'B' } },
    ],
  });
  const scopedA = scopeCashFlowToLabels(accounts, [transfer], company('A'), 'USD', { startDate: '2026-05-01', endDate: '2026-05-31' });
  const cfA = computeCashFlow(accounts, scopedA, '2026-05-01', '2026-05-31', 'USD');
  assert.equal(cfA.netChange, 10_000);
  assert.equal(cfA.operating.total, 10_000);
  assert.equal(cfA.operating.lines[0].unplaced, true);
  assert.equal(cfA.operating.lines[0].unplacedReason, 'no-counterpart');
});
