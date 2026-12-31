import test from 'node:test';
import assert from 'node:assert/strict';
import { dashboardFilteredFigures, filterShape, figureAnswer, filterPicksEntry, sanitizeDashboardFilter, filterPeriod, filterSummary, readDashboardFilter, writeDashboardFilter, EMPTY_DASHBOARD_FILTER, type DashboardFilter } from '../areas/dashboard/domain/dashboardFilter';
import { makeChartAccount, makeTransaction, makeInvoice, makeBill } from './fixtures';
import { TEST_CURRENCY } from './helpers/testCurrency';

const accounts = [
  makeChartAccount({ id: 'cash', openingBalanceCents: 1000 }),
  makeChartAccount({ id: 'bank', type: 'asset', category: 'Bank' }),
  makeChartAccount({ id: 'income', type: 'income', category: 'Revenue' }),
  makeChartAccount({ id: 'expense', type: 'expense', category: 'Operating Expenses' }),
  makeChartAccount({ id: 'equity', type: 'equity', category: 'Equity', openingBalanceCents: 1000 }),
];
const tx = (id: string, date: string, amount: number, accountId: string) => makeTransaction({
  id, date, status: 'completed', currency: TEST_CURRENCY,
  lines: [{ accountId: 'cash', amountCents: amount }, { accountId, amountCents: -amount }],
});
// August 2026: 3,000 income, 400 expense → profit 2,600. January 2026: 2,000 income.
const transactions = [
  tx('jan', '2026-01-15', 2000, 'income'),
  tx('aug-income', '2026-08-10', 3000, 'income'),
  tx('aug-expense', '2026-08-20', -400, 'expense'),
];
const period = { startDate: '2026-08-01', endDate: '2026-08-31' };
const invoices = [makeInvoice({ id: 'inv', date: '2026-08-01', dueDate: '2026-09-01', amountCents: 5000 })];
const bills = [makeBill({ id: 'bill', date: '2026-08-01', dueDate: '2026-09-01', amountCents: 700 })];
const customers = [{ id: 'cust', name: 'Customer' }];
const vendors = [{ id: 'vend', name: 'Vendor' }];

const figuresFor = (filter: DashboardFilter, view?: { filter?: Record<string, unknown> }) => dashboardFilteredFigures({
  filter, accounts, transactions, invoices, bills, customers, vendors, period, currency: TEST_CURRENCY,
  ...(view ? { view: view as never } : {}),
});

test('FILTERS: with no filter beyond the dates, every big number follows the dates as today', () => {
  const result = figuresFor(EMPTY_DASHBOARD_FILTER);
  assert.deepEqual(result.answers, { cash: 'follows', owedToYou: 'follows', youOwe: 'follows', profit: 'follows' });
  assert.equal(result.current.profit, 2600);
  assert.equal(result.current.revenue, 3000);
  assert.equal(result.current.expenses, 400);
  // cash is the position at the end date: 1,000 opening + 2,000 January + 2,600 August
  assert.equal(result.current.cash, 5600);
  assert.equal(result.owedToYou, 5000);
  assert.equal(result.youOwe, 700);
});

test('FILTERS: an account filter narrows cash and profit, and says it cannot narrow what you are owed', () => {
  const filter: DashboardFilter = { range: 'month', accountIds: ['income'] };
  const result = figuresFor(filter);
  assert.deepEqual(result.answers, { cash: 'follows', owedToYou: 'cannotNarrow', youOwe: 'cannotNarrow', profit: 'follows' });
  // only the entries touching the income account: 3,000 income, no expense → profit 3,000
  assert.equal(result.current.profit, 3000);
  assert.equal(result.current.expenses, 0);
  // the cash position those entries leave: 1,000 opening + 2,000 + 3,000
  assert.equal(result.current.cash, 6000);
  // balances are the whole books: a filter cannot narrow them
  assert.equal(result.owedToYou, 5000);
  assert.equal(result.youOwe, 700);
});

test('FILTERS: a view that picks by type or amount narrows no figure and says so for every one', () => {
  const view = { filter: { type: 'expense', minAmountCents: 50000 } };
  const shape = filterShape({ range: 'month', viewId: 'view-major-expenses' }, view);
  assert.equal(shape.entriesByOther, true);
  for (const figure of ['cash', 'owedToYou', 'youOwe', 'profit'] as const) {
    assert.equal(figureAnswer(figure, shape), 'cannotNarrow');
  }
  const result = figuresFor({ range: 'month', viewId: 'view-major-expenses' }, view);
  // nothing is narrowed: the figures stay the whole books' own
  assert.equal(result.current.profit, 2600);
  assert.equal(result.current.cash, 5600);
});

test('FILTERS: a cash-only view is an account question, so cash and profit follow it', () => {
  const view = { filter: { cashOnly: true } };
  const result = figuresFor({ range: 'month', viewId: 'view-liquid-cash' }, view);
  assert.deepEqual(result.answers, { cash: 'follows', owedToYou: 'cannotNarrow', youOwe: 'cannotNarrow', profit: 'follows' });
  assert.equal(result.current.profit, 2600);
});

test('FILTERS: a label filter keeps only labelled entries and narrows profit and cash', () => {
  const labelled = [
    makeTransaction({ id: 'labelled', date: '2026-08-05', status: 'completed', currency: TEST_CURRENCY,
      lines: [{ accountId: 'cash', amountCents: 900, dimensions: { branch: 'north' } }, { accountId: 'income', amountCents: -900 }] }),
    ...transactions,
  ];
  const result = dashboardFilteredFigures({ filter: { range: 'month', labels: 'branch=north' }, accounts, transactions: labelled, invoices, bills, customers, vendors, period, currency: TEST_CURRENCY });
  assert.equal(result.answers.profit, 'follows');
  assert.equal(result.answers.cash, 'follows');
  assert.equal(result.answers.owedToYou, 'cannotNarrow');
  // only the labelled entry counts: 900 income
  assert.equal(result.current.revenue, 900);
  assert.equal(result.current.profit, 900);
  assert.equal(result.current.cash, 1000 + 900);
});

test('FILTERS: the entry picker asks the same question as the list, and labels match by dimension and prefix', () => {
  const accountsList = accounts;
  const picks = filterPicksEntry({ range: 'month', accountIds: ['expense'] }, { accounts: accountsList });
  assert.equal(picks(transactions[2]), true);
  assert.equal(picks(transactions[1]), false);
  const byLabel = filterPicksEntry({ range: 'month', labels: 'branch=north*' }, { accounts: accountsList });
  assert.equal(byLabel(makeTransaction({ id: 'x', lines: [{ accountId: 'cash', amountCents: 1, dimensions: { branch: 'north/main' } }] })), true);
  assert.equal(byLabel(makeTransaction({ id: 'y', lines: [{ accountId: 'cash', amountCents: 1, dimensions: { branch: 'south' } }] })), false);
  // a view the person no longer has is not a filter
  const picksView = filterPicksEntry({ range: 'month', viewId: 'gone' }, { accounts: accountsList, view: undefined });
  assert.equal(picksView(transactions[0]), true);
});

test('FILTERS: a stored filter is made safe: unknown view and account dropped, a bad custom period falls back', () => {
  assert.deepEqual(sanitizeDashboardFilter(null), EMPTY_DASHBOARD_FILTER);
  assert.deepEqual(sanitizeDashboardFilter({ range: 'year', viewId: 'gone', accountIds: ['cash', 'nope'] }, { viewIds: ['v1'], accountIds: ['cash', 'bank'] }), { range: 'year', accountIds: ['cash'] });
  assert.deepEqual(sanitizeDashboardFilter({ range: 'custom', period: { startDate: '2026-01-01', endDate: '2026-01-31' } }), { range: 'custom', period: { startDate: '2026-01-01', endDate: '2026-01-31' } });
  assert.equal(filterPeriod({ range: 'custom' }, '2026-08-15').endDate, '2026-08-31');
  assert.equal(filterPeriod({ range: 'month' }, '2026-08-15').startDate, '2026-08-01');
});

test('FILTERS: the stored filter round-trips per person and per workspace, and the summary names what is shown', () => {
  const store = new Map<string, string>();
  (globalThis as { localStorage?: unknown }).localStorage = {
    getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); }, removeItem: (k: string) => { store.delete(k); },
  };
  writeDashboardFilter('u1', 'w1', { range: 'year', viewId: 'v1', labels: 'branch=north' });
  assert.deepEqual(readDashboardFilter('u1', 'w1'), { range: 'year', viewId: 'v1', labels: 'branch=north' });
  assert.deepEqual(readDashboardFilter('u2', 'w1'), EMPTY_DASHBOARD_FILTER);
  assert.deepEqual(readDashboardFilter('u1', 'w2'), EMPTY_DASHBOARD_FILTER);
  writeDashboardFilter('u1', 'w1', EMPTY_DASHBOARD_FILTER);
  assert.deepEqual(readDashboardFilter('u1', 'w1'), EMPTY_DASHBOARD_FILTER);
  assert.equal(filterSummary({ range: 'custom', period: { startDate: '2026-08-01', endDate: '2026-08-31' }, viewId: 'v1' }, { view: 'Major Outflows' }, { startDate: '2026-08-01', endDate: '2026-08-31' }), '2026-08-01 – 2026-08-31 · Major Outflows');
  delete (globalThis as { localStorage?: unknown }).localStorage;
});
