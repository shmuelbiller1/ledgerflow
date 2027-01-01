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


test('F-26 P1: a $300 receipt split between Company A and B shows each company its share, and the shares add to the whole', () => {
  const splitReceipt = entry([
    ['bank', 30_000],
    ['sales', -10_000, { world: 'A' }],
    ['sales', -20_000, { world: 'B' }],
  ], 'split receipt');
  const overall = computeCashFlow(accounts, [splitReceipt], '2026-05-01', '2026-05-31', 'USD');
  assert.deepEqual([overall.netChange, overall.operating.total], [30_000, 30_000]);
  const shares: Record<string, number> = {};
  for (const [id, expected] of [['A', 10_000], ['B', 20_000]] as const) {
    const scoped = scopeCashFlowToLabels(accounts, [splitReceipt], company(id), 'USD', { startDate: '2026-05-01', endDate: '2026-05-31' });
    assert.equal(scoped.length, 1, `company ${id} keeps its share of the receipt`);
    const cashLines = scoped.flatMap(t => t.lines).filter(l => l.accountId === 'bank');
    assert.deepEqual(cashLines.map(l => l.amountCents), [expected], `company ${id} shows its own cash share`);
    const cf = computeCashFlow(accounts, scoped, '2026-05-01', '2026-05-31', 'USD');
    assert.equal(cf.operating.total, expected);
    assert.equal(cf.netChange, expected);
    shares[id] = cf.netChange;
  }
  assert.equal(shares.A + shares.B, overall.netChange, 'the company shares add to the whole $300 receipt');
});

test('F-26 P1: mixed-direction company movements keep each company sign', () => {
  const mixed = entry([
    ['bank', 10_000],
    ['sales', -20_000, { world: 'A' }],
    ['rent', 10_000, { world: 'B' }],
  ], 'mixed direction receipt and payment');
  const overall = computeCashFlow(accounts, [mixed], '2026-05-01', '2026-05-31', 'USD');
  assert.equal(overall.netChange, 10_000);
  const shares: Record<string, number> = {};
  for (const id of ['A', 'B']) {
    const scoped = scopeCashFlowToLabels(accounts, [mixed], company(id), 'USD', { startDate: '2026-05-01', endDate: '2026-05-31' });
    const cf = computeCashFlow(accounts, scoped, '2026-05-01', '2026-05-31', 'USD');
    shares[id] = cf.netChange;
  }
  assert.equal(shares.A, 20_000, 'company A sold, so its cash share is an inflow');
  assert.equal(shares.B, -10_000, 'company B paid an expense, so its cash share is an outflow');
  assert.equal(shares.A + shares.B, overall.netChange, 'the company shares add to the whole movement');
});

test('F-26 P1: when a split leaves a rounding remainder, each company still shows its share and no cent is dropped', () => {
  const receipt = makeTransaction({
    id: `f26-rounding-${++n}`, date: '2026-05-10', description: '$100 receipt split three ways',
    lines: [
      { accountId: 'bank', amountCents: 10_000 },
      {
        accountId: 'sales', amountCents: -10_000,
        splitAllocations: [
          { weight: 1, dimensions: { world: 'A' } },
          { weight: 1, dimensions: { world: 'B' } },
          { weight: 1, dimensions: { world: 'C' } },
        ],
      },
    ],
  } as never);
  const overall = computeCashFlow(accounts, [receipt], '2026-05-01', '2026-05-31', 'USD');
  assert.equal(overall.netChange, 10_000);
  const shares: number[] = [];
  for (const id of ['A', 'B', 'C']) {
    const scoped = scopeCashFlowToLabels(accounts, [receipt], company(id), 'USD', { startDate: '2026-05-01', endDate: '2026-05-31' });
    const cf = computeCashFlow(accounts, scoped, '2026-05-01', '2026-05-31', 'USD');
    const cashLines = scoped.flatMap(t => t.lines).filter(l => l.accountId === 'bank');
    assert.deepEqual(cashLines.map(l => l.amountCents), [cf.netChange]);
    shares.push(cf.netChange);
  }
  assert.deepEqual(shares, [3_334, 3_333, 3_333], 'the leftover cent is shown on one company, not dropped');
  assert.equal(shares.reduce((sum, share) => sum + share, 0), overall.netChange);
});

test('F-26 P2: one entry with two financing categories splits its cash by counterpart amount', () => {
  const mixed = entry([
    ['bank', 8_000],
    ['capital', -5_000],
    ['loan', -3_000],
  ], 'owner contribution and loan');
  const cf = computeCashFlow(accounts, [mixed], '2026-05-01', '2026-05-31', 'USD');
  assert.equal(cf.financing.total, 8_000);
  assert.deepEqual(Object.fromEntries(cf.financing.categories.map(c => [c.key, c.amount])), {
    'owner-contributions': 5_000,
    'loan-received': 3_000,
  });
  assert.equal(cf.netChange, 8_000);
  assert.equal(cf.financing.lines.reduce((sum, line) => sum + line.amount, 0), 8_000);
});

test('F-26 P2: a mixed-section entry also splits its financing categories by counterpart', () => {
  const journal = entry([
    ['bank', 7_990],
    ['capital', -5_000],
    ['loan', -3_000],
    ['rent', 10],
  ], 'owner contribution, loan and bank fee');
  const cf = computeCashFlow(accounts, [journal], '2026-05-01', '2026-05-31', 'USD');
  assert.equal(cf.financing.total, 8_000);
  assert.equal(cf.operating.total, -10);
  assert.deepEqual(Object.fromEntries(cf.financing.categories.map(c => [c.key, c.amount])), {
    'owner-contributions': 5_000,
    'loan-received': 3_000,
  });
  assert.equal(cf.netChange, 7_990);
  assert.equal(cf.financing.lines.reduce((sum, line) => sum + line.amount, 0), 8_000);
});

test('F-26 P2: one entry with an asset purchase and an investment purchase splits its cash by counterpart amount', () => {
  const mixed = entry([
    ['equipment', 8_000],
    ['shares', 3_000],
    ['bank', -11_000],
  ], 'equipment and shares');
  const cf = computeCashFlow(accounts, [mixed], '2026-05-01', '2026-05-31', 'USD');
  assert.equal(cf.investing.total, -11_000);
  assert.deepEqual(Object.fromEntries(cf.investing.categories.map(c => [c.key, c.amount])), {
    'fixed-asset-purchases': -8_000,
    'other-investing': -3_000,
  });
  assert.equal(cf.netChange, -11_000);
  assert.equal(cf.investing.lines.reduce((sum, line) => sum + line.amount, 0), -11_000);
});

test('F-26 currency: KWD books keep hand-worked category amounts in fils', () => {
  const kwd = (lines: Array<[string, number, Record<string, string>?]>, description: string) =>
    makeTransaction({
      id: `kwd-${++n}`, date: '2026-06-10', description, currency: 'KWD', exchangeRate: 1,
      lines: lines.map(([accountId, amountCents, dimensions]) => ({ accountId, amountCents, ...(dimensions ? { dimensions } : {}) })),
    } as never);
  const ledger: Transaction[] = [
    kwd([['equipment', 12_500, { world: 'A' }], ['bankA', -12_500, { world: 'A' }]], 'equipment 12.500 KWD'),
    kwd([['bankA', 5_000, { world: 'A' }], ['capital', -5_000, { world: 'A' }]], 'owner 5.000 KWD'),
    kwd([['bankB', 4_250, { world: 'B' }], ['equipment', -4_250, { world: 'B' }]], 'sale 4.250 KWD'),
  ];
  const cf = computeCashFlow(accounts, ledger, '2026-06-01', '2026-06-30', 'KWD');
  assert.deepEqual([cf.operating.total, cf.investing.total, cf.financing.total], [0, -8_250, 5_000]);
  assert.deepEqual(Object.fromEntries(cf.investing.categories.map(c => [c.key, c.amount])), {
    'fixed-asset-purchases': -12_500,
    'fixed-asset-sales': 4_250,
  });
  assert.deepEqual(Object.fromEntries(cf.financing.categories.map(c => [c.key, c.amount])), {
    'owner-contributions': 5_000,
  });
  assert.ok(formatSignedAmount(-12_500, 'out', 'KWD').includes('12.500'));

  const scopedA = scopeCashFlowToLabels(accounts, ledger, company('A'), 'KWD', { startDate: '2026-06-01', endDate: '2026-06-30' });
  const cfA = computeCashFlow(accounts, scopedA, '2026-06-01', '2026-06-30', 'KWD');
  assert.deepEqual([cfA.investing.total, cfA.financing.total, cfA.netChange], [-12_500, 5_000, -7_500]);
  assert.deepEqual(Object.fromEntries(cfA.investing.categories.map(c => [c.key, c.amount])), {
    'fixed-asset-purchases': -12_500,
  });

  const scopedB = scopeCashFlowToLabels(accounts, ledger, company('B'), 'KWD', { startDate: '2026-06-01', endDate: '2026-06-30' });
  const cfB = computeCashFlow(accounts, scopedB, '2026-06-01', '2026-06-30', 'KWD');
  assert.deepEqual([cfB.investing.total, cfB.financing.total, cfB.netChange], [4_250, 0, 4_250]);
  assert.deepEqual(Object.fromEntries(cfB.investing.categories.map(c => [c.key, c.amount])), {
    'fixed-asset-sales': 4_250,
  });
});

test('F-26 currency: a JPY book gives the same sections and company shares in yen', () => {
  const jpy = (lines: Array<[string, number, Record<string, string>?]>, description: string, id?: string) =>
    makeTransaction({
      ...(id ? { id } : { id: `jpy-${++n}` }), date: '2026-07-10', description, currency: 'JPY', exchangeRate: 1,
      lines: lines.map(([accountId, amountCents, dimensions]) => ({ accountId, amountCents, ...(dimensions ? { dimensions } : {}) })),
    } as never);
  const ledger: Transaction[] = [
    jpy([['bankA', 30_000], ['sales', -10_000, { world: 'A' }], ['sales', -20_000, { world: 'B' }]], 'split receipt in yen'),
    jpy([['equipment', 125_000, { world: 'A' }], ['bankA', -125_000, { world: 'A' }]], 'equipment in yen'),
    jpy([['bankA', 50_000, { world: 'A' }], ['capital', -50_000, { world: 'A' }]], 'owner contribution in yen'),
  ];
  const cf = computeCashFlow(accounts, ledger, '2026-07-01', '2026-07-31', 'JPY');
  assert.deepEqual([cf.operating.total, cf.investing.total, cf.financing.total, cf.netChange], [30_000, -125_000, 50_000, -45_000]);
  assert.deepEqual(Object.fromEntries(cf.investing.categories.map(c => [c.key, c.amount])), { 'fixed-asset-purchases': -125_000 });
  assert.deepEqual(Object.fromEntries(cf.financing.categories.map(c => [c.key, c.amount])), { 'owner-contributions': 50_000 });
  assert.ok(formatSignedAmount(-125_000, 'out', 'JPY').includes('125,000'));
  assert.ok(!formatSignedAmount(-125_000, 'out', 'JPY').includes('.'), 'yen show no decimal places');

  const scopedA = scopeCashFlowToLabels(accounts, ledger, company('A'), 'JPY', { startDate: '2026-07-01', endDate: '2026-07-31' });
  const cfA = computeCashFlow(accounts, scopedA, '2026-07-01', '2026-07-31', 'JPY');
  assert.deepEqual([cfA.operating.total, cfA.investing.total, cfA.financing.total, cfA.netChange], [10_000, -125_000, 50_000, -65_000]);
  const scopedB = scopeCashFlowToLabels(accounts, ledger, company('B'), 'JPY', { startDate: '2026-07-01', endDate: '2026-07-31' });
  const cfB = computeCashFlow(accounts, scopedB, '2026-07-01', '2026-07-31', 'JPY');
  assert.deepEqual([cfB.operating.total, cfB.investing.total, cfB.financing.total, cfB.netChange], [20_000, 0, 0, 20_000]);
  assert.equal(cfA.netChange + cfB.netChange, cf.netChange, 'the company shares add to the whole yen movement');
});

test('F-26: a split receipt keeps each company share through create, edit and undo, and on an old record too', () => {
  const period = { startDate: '2026-08-01', endDate: '2026-08-31' };
  const shares = (ledger: Transaction[]) => {
    const overall = computeCashFlow(accounts, ledger, period.startDate, period.endDate, 'USD').netChange;
    const parts = ['A', 'B'].map(id => {
      const scoped = scopeCashFlowToLabels(accounts, ledger, company(id), 'USD', period);
      return computeCashFlow(accounts, scoped, period.startDate, period.endDate, 'USD').netChange;
    });
    return { A: parts[0], B: parts[1], overall };
  };
  const receipt = (id: string, bank: number, a: number, b: number, extra: Record<string, unknown> = {}) => makeTransaction({
    id, date: '2026-08-10', description: 'split receipt', status: 'completed', posted: true, ...extra,
    lines: [
      { accountId: 'bank', amountCents: bank },
      { accountId: 'sales', amountCents: -a, dimensions: { world: 'A' } },
      { accountId: 'sales', amountCents: -b, dimensions: { world: 'B' } },
    ],
  } as never);

  // create
  const created = receipt('f26-life', 30_000, 10_000, 20_000);
  assert.deepEqual(shares([created]), { A: 10_000, B: 20_000, overall: 30_000 });

  // edit: the same record now carries a different split
  const edited = receipt('f26-life', 45_000, 15_000, 30_000);
  assert.deepEqual(shares([edited]), { A: 15_000, B: 30_000, overall: 45_000 });

  // undo: the reversal takes the whole receipt back, company shares included
  const undone = makeTransaction({
    id: 'f26-life-undo', date: '2026-08-11', description: 'Reversal of split receipt', status: 'completed', posted: true,
    metadata: { isReversal: true, reversesTxId: edited.id },
    lines: [
      { accountId: 'bank', amountCents: -45_000 },
      { accountId: 'sales', amountCents: 15_000, dimensions: { world: 'A' } },
      { accountId: 'sales', amountCents: 30_000, dimensions: { world: 'B' } },
    ],
  } as never);
  assert.deepEqual(shares([edited, undone]), { A: 0, B: 0, overall: 0 });

  // an old record (stored before this release, with no created/updated timestamps) behaves the same
  const old = receipt('f26-old-record', 30_000, 10_000, 20_000, { createdAt: undefined, updatedAt: undefined });
  const oldUndo = makeTransaction({
    id: 'f26-old-undo', date: '2026-08-12', description: 'Reversal of old split receipt', status: 'completed', posted: true,
    metadata: { isReversal: true, reversesTxId: old.id },
    lines: [
      { accountId: 'bank', amountCents: -30_000 },
      { accountId: 'sales', amountCents: 10_000, dimensions: { world: 'A' } },
      { accountId: 'sales', amountCents: 20_000, dimensions: { world: 'B' } },
    ],
  } as never);
  assert.deepEqual(shares([old]), { A: 10_000, B: 20_000, overall: 30_000 });
  assert.deepEqual(shares([old, oldUndo]), { A: 0, B: 0, overall: 0 });
});
