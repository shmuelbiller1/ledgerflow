/**
 * F-26: the cash flow statement's investing and financing lines, their signs, section totals,
 * company filtering, and the translations of every new line.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { computeCashFlow, isCashFlowCashAccount, scopeCashFlowToLabels } from '../server/reports/computeReports';
import { parseLabelExpression, resolveLabelExpression } from '../lib/labelExpression';
import { formatSignedAmount } from '../lib/moneyFormat';
import { makeChartAccount, makeTransaction } from './fixtures';
import type { ChartAccount, DimensionNode, Transaction } from '../types';

const acc = (id: string, type: ChartAccount['type'], category: string, name = id, code = '9999') =>
  makeChartAccount({ id, type, category, name, code });
const accounts = [
  acc('bank', 'asset', 'Cash', 'Bank', '1000'),
  acc('bankA', 'asset', 'Cash', 'Bank A', '1010'),
  acc('bankB', 'asset', 'Cash', 'Bank B', '1020'),
  acc('equipment', 'asset', 'Fixed Assets', 'Equipment', '1500'),
  acc('shares', 'asset', 'Investments', 'Shares', '1600'),
  acc('loan', 'liability', 'Long Term Liabilities', 'Bank Loan', '2500'),
  acc('capital', 'equity', 'Equity', 'Owner Capital', '3000'),
  acc('drawings', 'equity', 'Equity', 'Owner Drawings', '3100'),
  acc('dividends', 'equity', 'Equity', 'Dividends', '3200'),
  acc('sales', 'income', 'Revenue', 'Sales', '4000'),
  acc('rent', 'expense', 'Operating', 'Rent', '6000'),
];
let n = 0;
const entry = (lines: Array<[string, number, Record<string, string>?]>, description = `entry ${n + 1}`, metadata?: Record<string, unknown>) =>
  makeTransaction({
    id: `f26-${++n}`, date: '2026-05-10', description,
    lines: lines.map(([accountId, amountCents, dimensions]) => ({ accountId, amountCents, ...(dimensions ? { dimensions } : {}) })),
    ...(metadata ? { metadata } : {}),
  } as never);

test('F-26: investing and financing lines carry their fixed category, signed amount and section total', () => {
  const ledger: Transaction[] = [
    entry([['equipment', 10_000], ['bank', -10_000]], 'buy equipment'),
    entry([['bank', 4_000], ['equipment', -4_000]], 'sell equipment', { type: 'asset-disposal' }),
    entry([['shares', 2_000], ['bank', -2_000]], 'buy shares'),
    entry([['bank', 5_000], ['capital', -5_000]], 'owner puts money in'),
    entry([['drawings', 1_000], ['bank', -1_000]], 'owner takes money out'),
    entry([['bank', 3_000], ['loan', -3_000]], 'loan money received'),
    entry([['loan', 1_200], ['bank', -1_200]], 'loan repayment'),
    entry([['dividends', 500], ['bank', -500]], 'dividend paid'),
    entry([['bank', 2_500], ['sales', -2_500]], 'cash sale'),
    entry([['rent', 700], ['bank', -700]], 'pay rent'),
  ];
  const cf = computeCashFlow(accounts, ledger, '2026-01-01', '2026-12-31', 'USD');

  // The operating section stays as before.
  assert.deepEqual([cf.operating.total, cf.operating.inflow, cf.operating.outflow], [1_800, 2_500, 700]);
  assert.deepEqual([cf.investing.total, cf.investing.inflow, cf.investing.outflow], [-8_000, 4_000, 12_000]);
  assert.deepEqual([cf.financing.total, cf.financing.inflow, cf.financing.outflow], [5_300, 8_000, 2_700]);
  const cash = new Set(accounts.filter(isCashFlowCashAccount).map(a => a.id));
  const cashChange = ledger.reduce((sum, tx) => sum + tx.lines.filter(l => cash.has(l.accountId))
    .reduce((s, l) => s + Math.round(l.amountCents * (tx.exchangeRate ?? 1)), 0), 0);
  assert.equal(cf.netChange, -900);
  assert.equal(cf.netChange, cashChange);
  assert.equal(cf.operating.total + cf.investing.total + cf.financing.total, cf.netChange);

  const byCategory = (section: 'investing' | 'financing') =>
    Object.fromEntries(cf[section].categories.map(c => [c.key, c.amount]));
  assert.deepEqual(byCategory('investing'), {
    'fixed-asset-purchases': -10_000,
    'fixed-asset-sales': 4_000,
    'other-investing': -2_000,
  });
  assert.deepEqual(byCategory('financing'), {
    'owner-contributions': 5_000,
    'owner-drawings': -1_000,
    'loan-received': 3_000,
    'loan-repayments': -1_200,
    'dividends': -500,
  });

  // Money out is a negative amount and displays with a minus sign; money in is positive.
  for (const section of ['investing', 'financing'] as const) {
    const lines = cf[section].lines;
    assert.equal(lines.reduce((sum, line) => sum + line.amount, 0), cf[section].total);
    for (const category of cf[section].categories) {
      assert.equal(category.lines.reduce((sum, line) => sum + line.amount, 0), category.amount);
      for (const line of category.lines) {
        assert.equal(line.section, section);
        assert.equal(line.category, category.key);
        assert.ok(line.transactionId);
        assert.ok(line.date);
        assert.equal(line.labelKey, category.labelKey);
        if (line.amount < 0) assert.ok(formatSignedAmount(line.amount, 'out', 'USD').startsWith('\u2212$'));
        if (line.amount > 0) assert.ok(formatSignedAmount(line.amount, 'in', 'USD').startsWith('+$'));
      }
    }
  }
});

const books = { dimensions: [{ id: 'world', name: 'Company', isWorld: true }] };
const nodes: DimensionNode[] = ['A', 'B', 'C'].map(id => ({ id, dimensionId: 'world', description: `${id} company` })) as DimensionNode[];
const company = (value: string) => resolveLabelExpression(parseLabelExpression(`world=${value}`), { ...books, nodes });

test('F-26: a company with no investing or financing records has empty investing and financing sections', () => {
  const ledger = [
    entry([['bankA', 20_000, { world: 'A' }], ['sales', -20_000, { world: 'A' }]], 'A sale'),
  ];
  const scoped = scopeCashFlowToLabels(accounts, ledger, company('A'), 'USD', { startDate: '2026-05-01', endDate: '2026-05-31' });
  const cf = computeCashFlow(accounts, scoped, '2026-05-01', '2026-05-31', 'USD');
  assert.equal(cf.operating.total, 20_000);
  assert.deepEqual([cf.investing.total, cf.investing.lines.length, cf.investing.categories.length], [0, 0, 0]);
  assert.deepEqual([cf.financing.total, cf.financing.lines.length, cf.financing.categories.length], [0, 0, 0]);

  const scopedC = scopeCashFlowToLabels(accounts, ledger, company('C'), 'USD', { startDate: '2026-05-01', endDate: '2026-05-31' });
  const cfC = computeCashFlow(accounts, scopedC, '2026-05-01', '2026-05-31', 'USD');
  assert.equal(scopedC.length, 0);
  assert.deepEqual([cfC.investing.total, cfC.financing.total, cfC.netChange], [0, 0, 0]);
});

test('F-26: every new line and control has a non-empty label in en, es and he', () => {
  const keys = [
    'cashFlowView.lineFixedAssetPurchases', 'cashFlowView.lineFixedAssetSales', 'cashFlowView.lineOtherInvesting',
    'cashFlowView.lineOwnerContributions', 'cashFlowView.lineOwnerDrawings', 'cashFlowView.lineLoanReceived',
    'cashFlowView.lineLoanRepayments', 'cashFlowView.lineDividends', 'cashFlowView.company',
    'cashFlowView.allCompanies', 'cashFlowView.viewRecords', 'cashFlowView.noInvestingActivity', 'cashFlowView.noFinancingActivity',
  ];
  for (const locale of ['en', 'es', 'he']) {
    const statements = JSON.parse(readFileSync(new URL(`../locales/${locale}/statements.json`, import.meta.url), 'utf8')) as Record<string, string>;
    for (const key of keys) assert.ok(statements[key]?.trim(), `${locale} is missing ${key}`);
  }
});
