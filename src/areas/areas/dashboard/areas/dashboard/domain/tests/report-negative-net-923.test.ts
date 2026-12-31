/** #923: when refunds exceed charges the period net is negative; each row still shows its share of that net's size. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { computeExpenseByCategory } from '../lib/reportGenerators';
import { makeChartAccount, makeTransaction } from './fixtures';

test('a negative net gives signed shares instead of 0.0% everywhere', () => {
  const accounts = [
    makeChartAccount({ id: 'occ', name: 'Occupancy', type: 'expense', category: 'Occupancy' }),
    makeChartAccount({ id: 'reb', name: 'Rebates', type: 'expense', category: 'Rebates' }),
    makeChartAccount({ id: 'bank', name: 'Bank', type: 'asset', category: 'Cash' }),
  ];
  const ledger = [
    makeTransaction({ id: 't1', date: '2026-03-01', status: 'completed', posted: true, lines: [{ accountId: 'occ', amountCents: 10000 }, { accountId: 'bank', amountCents: -10000 }] }),
    makeTransaction({ id: 't2', date: '2026-03-02', status: 'completed', posted: true, lines: [{ accountId: 'reb', amountCents: -200000 }, { accountId: 'bank', amountCents: 200000 }] }),
  ];
  const rows = computeExpenseByCategory(accounts, ledger, undefined, undefined, 'USD');
  const share = (cat: string) => Number(rows.find(r => r.category === cat)!.percentage.toFixed(1));
  assert.equal(share('Occupancy'), 5.3);
  assert.equal(share('Rebates'), -105.3);
});

test('a positive net is unchanged', () => {
  const accounts = [makeChartAccount({ id: 'a', name: 'A', type: 'expense', category: 'A' }), makeChartAccount({ id: 'b', name: 'B', type: 'expense', category: 'B' }), makeChartAccount({ id: 'bank', name: 'Bank', type: 'asset', category: 'Cash' })];
  const ledger = [
    makeTransaction({ id: 't1', date: '2026-03-01', status: 'completed', posted: true, lines: [{ accountId: 'a', amountCents: 3000 }, { accountId: 'bank', amountCents: -3000 }] }),
    makeTransaction({ id: 't2', date: '2026-03-01', status: 'completed', posted: true, lines: [{ accountId: 'b', amountCents: 1000 }, { accountId: 'bank', amountCents: -1000 }] }),
  ];
  const rows = computeExpenseByCategory(accounts, ledger, undefined, undefined, 'USD');
  assert.deepEqual(rows.map(r => [r.category, r.percentage]).sort(), [['A', 75], ['B', 25]]);
});

// R-9 (lane B): a loss month. Income 1,000.00 (Consulting 600.00, Training 400.00); expenses 1,500.00 (Rent 1,200.00,
// Software 300.00); the month's profit is -500.00. Each share is of total income or of total expenses — never of the
// -500.00 net — so by hand: Consulting 60%, Training 40%; Rent 80%, Software 20%. Nothing reads 0.0%.
test('R-9: in a loss month the shares are of total income and of total expenses, not of the negative profit', async () => {
  const { computeIncomeBySource } = await import('../lib/reportGenerators');
  const accounts = [
    makeChartAccount({ id: 'sales', name: 'Sales', type: 'income', category: 'Revenue' }),
    makeChartAccount({ id: 'rent', name: 'Rent', type: 'expense', category: 'Rent' }),
    makeChartAccount({ id: 'soft', name: 'Software', type: 'expense', category: 'Software' }),
    makeChartAccount({ id: 'bank', name: 'Bank', type: 'asset', category: 'Cash' }),
  ];
  const entry = (id: string, payee: string, account: string, cents: number) => makeTransaction({ id, date: '2026-04-10', status: 'completed', posted: true, payee,
    lines: [{ accountId: account, amountCents: cents }, { accountId: 'bank', amountCents: -cents }] });
  const ledger = [
    entry('i1', 'Consulting', 'sales', -60000), entry('i2', 'Training', 'sales', -40000),
    entry('e1', 'Landlord', 'rent', 120000), entry('e2', 'SaaS Co', 'soft', 30000),
  ];
  const income = computeIncomeBySource(accounts, ledger, '2026-04-01', '2026-04-30', 'USD');
  const expenses = computeExpenseByCategory(accounts, ledger, '2026-04-01', '2026-04-30', 'USD');
  assert.deepEqual(income.map(r => [r.source, r.totalAmountCents, r.percentage]), [['Consulting', 60000, 60], ['Training', 40000, 40]]);
  assert.deepEqual(expenses.map(r => [r.category, r.totalAmountCents, r.percentage]), [['Rent', 120000, 80], ['Software', 30000, 20]]);
});

test('R-9: income refunds over sales in the month — signed shares of the size of the income total, not 0.0%', async () => {
  const { computeIncomeBySource } = await import('../lib/reportGenerators');
  const accounts = [makeChartAccount({ id: 'sales', name: 'Sales', type: 'income', category: 'Revenue' }), makeChartAccount({ id: 'bank', name: 'Bank', type: 'asset', category: 'Cash' })];
  // a 100.00 sale and a 300.00 refund: income -200.00; by hand Sale +50%, Refund -150%
  const ledger = [
    makeTransaction({ id: 's', date: '2026-04-02', status: 'completed', posted: true, payee: 'Sale', lines: [{ accountId: 'sales', amountCents: -10000 }, { accountId: 'bank', amountCents: 10000 }] }),
    makeTransaction({ id: 'r', date: '2026-04-03', status: 'completed', posted: true, payee: 'Refund', lines: [{ accountId: 'sales', amountCents: 30000 }, { accountId: 'bank', amountCents: -30000 }] }),
  ];
  assert.deepEqual(computeIncomeBySource(accounts, ledger, undefined, undefined, 'USD').map(r => [r.source, r.totalAmountCents, r.percentage]), [['Sale', 10000, 50], ['Refund', -30000, -150]]);
});
