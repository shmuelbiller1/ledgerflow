/**
 * P2-10 / P2-11: a tool or card shows the books or nothing. Several drew a sample ("Beach House", three made-up
 * grants, "100% Audit Ready") or a fixed claim when the books held nothing for them, with no word that it was one.
 */
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { FINANCIAL_ALGORITHMS } from '../lib/algorithms/index';
import { buildAlgorithmContext } from '../lib/algorithms/types';
import { PROJECT_PROFITABILITY_ALGO, PROPERTY_PNL_ALGO, RESTRICTED_FUND_ALGO, SUBSCRIPTION_AUDIT_ALGO } from '../lib/algorithms/niche-tools';
import { intercompanyPairRows } from '../lib/intercompanyPairs';
import { moneyToSpend } from '../lib/moneyToSpend';
import type { Bill, ChartAccount, Transaction } from '../types';

const accounts = [
  { id: 'bank', type: 'asset', category: 'Cash', role: 'cash', name: 'Bank', balanceCents: 500_000 },
  { id: 'loan', type: 'liability', name: 'Loan', balanceCents: 0 },
  { id: 'inc', type: 'income', name: 'Sales', balanceCents: 0 },
  { id: 'exp', type: 'expense', name: 'Costs', balanceCents: 0 },
] as unknown as ChartAccount[];
type Line = [account: string, cents: number, project?: string];
const entry = (id: string, date: string, lines: Line[], more: Partial<Transaction> = {}) => ({
  id, date, description: id, status: 'completed', currency: 'USD', totalAmountCents: Math.max(...lines.map(l => Math.abs(l[1]))),
  lines: lines.map(([accountId, amountCents, project]) => ({ accountId, amountCents, ...(project ? { dimensions: { project } } : {}) })), ...more,
}) as unknown as Transaction;
const ctx = (transactions: Transaction[], chart = accounts) =>
  buildAlgorithmContext(transactions, chart, '2026-12-31', { start: '2026-01-01', end: '2026-12-31' }, 'USD');
const rows = (r: { charts: Array<{ data: unknown[] }> }) => (r.charts[0]?.data ?? []) as Array<Record<string, unknown>>;

describe('Tools on empty books', () => {
  // calculators: their figures come from the boxes the person fills in, not from the books
  const calculators = new Set(['units-production-preview', 'depreciation-conventions-preview', 'tiered-pricing-preview', 'cost-allocation-preview',
    'standard-cost-variance-preview', 'niche_1', 'ext_loans_installment_split', 'nl_parser', 'receipt_capture', 'valuation_1', 'find_my_error']);
  for (const tool of Object.values(FINANCIAL_ALGORITHMS)) {
    if (calculators.has(tool.id)) continue;
    test(`${tool.id} shows no amount`, () => {
      const result = tool.compute(ctx([], []), Object.fromEntries(tool.inputs.map(i => [i.key, i.defaultValue])));
      const money = result.metrics.map(m => String(m.value)).filter(v => /[$]\s?[\d,.]*[1-9]/.test(v));
      assert.deepEqual(money, []);
      const drawn = result.charts.flatMap(c => c.data).filter((row): row is Record<string, unknown> => typeof row === 'object' && row !== null)
        .filter(row => Object.values(row).some(v => typeof v === 'number' && v !== 0));
      assert.deepEqual(drawn, [], 'no bar or line without entries');
    });
  }
});

describe('Project tools read the lines', () => {
  const books = [
    entry('sale', '2026-02-01', [['bank', 100_000], ['inc', -60_000, 'North'], ['inc', -40_000, 'South']]),
    entry('cost', '2026-02-02', [['exp', 55_000, 'North'], ['bank', -55_000]]),
    entry('refund', '2026-02-03', [['inc', 10_000, 'South'], ['bank', -10_000]]),
    entry('loan payment', '2026-02-04', [['loan', 70_000, 'South'], ['bank', -70_000]]),
    entry('no project', '2026-02-05', [['exp', 5_000], ['bank', -5_000]]),
  ];

  test('one entry for two projects is shared by its lines; a refund lowers income; a loan payment is no cost', () => {
    assert.deepEqual(rows(PROPERTY_PNL_ALGO.compute(ctx(books), {})), [
      { Property: 'South', Revenue: 300, Expenses: 0, NOI: 300 },
      { Property: 'North', Revenue: 600, Expenses: 550, NOI: 50 },
    ]);
  });

  test('a project written as its id, its name or on the entry only is one project, by its name', () => {
    const mixed = [
      entry('by id', '2026-04-01', [['bank', 1_000], ['inc', -1_000, 'p-1']]),
      entry('by name', '2026-04-02', [['bank', 2_000], ['inc', -2_000, 'Harbour House']]),
      entry('on the entry', '2026-04-03', [['bank', 4_000], ['inc', -4_000]], { project: 'Harbour House' }),
    ];
    const context = buildAlgorithmContext(mixed, accounts, '2026-12-31', { start: '2026-01-01', end: '2026-12-31' }, 'USD', { projects: [{ id: 'p-1', name: 'Harbour House' }] });
    assert.deepEqual(rows(PROPERTY_PNL_ALGO.compute(context, {})), [{ Property: 'Harbour House', Revenue: 70, Expenses: 0, NOI: 70 }]);
  });

  test('grants: what is left, and which are nearly spent at the chosen share', () => {
    const at = (warningThreshold: number) => RESTRICTED_FUND_ALGO.compute(ctx(books), { warningThreshold });
    assert.deepEqual(at(90).metrics.map(m => m.value), ['$350.00', 2, 1]);
    assert.equal(at(95).metrics[2].value, 0);
    assert.match(at(90).insights[0], /North: \$550\.00 spent of \$600\.00 received/);
  });

  test('jobs: a job with costs only has no margin, and does not pull the average to zero', () => {
    const result = PROJECT_PROFITABILITY_ALGO.compute(ctx([...books, entry('new job', '2026-03-01', [['exp', 1_000, 'West'], ['bank', -1_000]])]), {});
    assert.deepEqual(result.metrics.map(m => m.value), ['South', '54%', '$300.00']);
  });
});

test('regular charges: an even interval and amount, not two visits to one shop', () => {
  const pay = (name: string, date: string, cents: number) => entry(`${name} ${date}`, date, [['exp', cents], ['bank', -cents]], { description: name, payee: name });
  const books = [
    ...['08', '09', '10', '11', '12'].map(m => pay('Hosting Co', `2026-${m}-05`, 2_000)),
    pay('Hardware shop', '2026-09-01', 90_000), pay('Hardware shop', '2026-11-20', 4_000),
    ...['01', '02', '03'].map(m => pay('Old Gym', `2026-${m}-01`, 5_000)),
  ];
  const audit = (lookbackMonths: number) => rows(SUBSCRIPTION_AUDIT_ALGO.compute(ctx(books), { lookbackMonths })).map(r => [r.payee, r.AnnualEst]);
  assert.deepEqual(audit(6), [['Hosting Co', 240]]);
  assert.deepEqual(audit(12), [['Old Gym', 600], ['Hosting Co', 240]]);
});

test('paired with another book: only entries that carry the shared reference', () => {
  const pair = entry('to sister company', '2026-05-01', [['bank', 100], ['loan', -100]], { metadata: { isIntercompany: true, sharedIdentityHash: 'abcdef0123456789' } } as Partial<Transaction>);
  const plain = entry('bank transfer', '2026-05-01', [['bank', 100], ['loan', -100]], { payee: 'International Paper' });
  assert.deepEqual(intercompanyPairRows([pair, plain]).map(r => [r.txId, r.reference]), [['to sister company', 'abcdef012345']]);
});

describe('What you can spend', () => {
  const bill = (id: string, dueDate: string, amountCents: number, more: Partial<Bill> = {}) => ({ id, dueDate, date: '2026-05-01', amountCents, status: 'unpaid', currency: 'USD', ...more }) as unknown as Bill;
  const input = {
    accounts, currency: 'USD', taxRatePercent: 25, keepCents: 0, yearStart: '2026-01-01', today: '2026-06-01', until: '2026-06-15', bills: [] as Bill[],
    transactions: [
      entry('last year', '2025-12-01', [['bank', 900_000], ['inc', -900_000]]),
      entry('this year', '2026-03-01', [['bank', 80_000], ['inc', -80_000]]),
      entry('later', '2026-06-20', [['bank', 70_000], ['inc', -70_000]]),
    ],
  };

  test('tax on this fiscal year\'s profit so far only', () => {
    const r = moneyToSpend(input);
    assert.deepEqual([r.cashCents, r.profitCents, r.taxCents, r.spendableCents, r.perDayCents], [500_000, 80_000, 20_000, 480_000, 34_285]);
  });

  test('open bills due by the day, less what was paid; closed and later ones are not counted', () => {
    const r = moneyToSpend({ ...input, bills: [
      bill('late', '2026-05-20', 10_000), bill('part', '2026-06-15', 30_000, { amountPaidCents: 12_000 }), bill('next', '2026-06-16', 99_000),
      ...(['paid', 'void', 'draft', 'cancelled', 'rejected'] as const).map(status => bill(status, '2026-06-02', 77_000, { status } as Partial<Bill>)),
    ] });
    assert.deepEqual(r.due.map(d => [d.bill.id, d.cents]), [['late', 10_000], ['part', 18_000]]);
    assert.equal(r.spendableCents, 480_000 - 28_000);
  });

  test('SF-10: a bill with no due date is owed from its own date', () => {
    const r = moneyToSpend({ ...input, bills: [bill('no due date', '', 40_000), bill('dated later', '', 50_000, { date: '2026-06-20' })] });
    assert.deepEqual(r.due.map(d => d.bill.id), ['no due date']);
    assert.equal(r.spendableCents, 480_000 - 40_000);
  });

  test('a foreign bill is converted at its own rate; with none it is named, not counted one for one', () => {
    const r = moneyToSpend({ ...input, bills: [
      bill('euro', '2026-06-02', 10_000, { currency: 'EUR', exchangeRate: 1.1 }), bill('unknown', '2026-06-02', 10_000, { currency: 'EUR', exchangeRate: undefined }),
    ] });
    assert.deepEqual([r.billsCents, r.withoutRate.map(b => b.id)], [11_000, ['unknown']]);
  });

  test('an overdrawn bank is a shortfall, not zero cash', () => {
    const overdrawn = accounts.map(a => (a.id === 'bank' ? { ...a, balanceCents: -30_000 } : a));
    const r = moneyToSpend({ ...input, accounts: overdrawn, keepCents: 5_000 });
    assert.deepEqual([r.cashCents, r.spendableCents, r.perDayCents], [-30_000, -55_000, 0]);
  });
});
