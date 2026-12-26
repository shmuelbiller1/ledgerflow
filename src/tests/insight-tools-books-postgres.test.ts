/**
 * The ratio, customer, supplier and currency tools on books made by the program's own commands. Every figure is worked out by hand
 * below; the books are in LF_TEST_CURRENCY (EUR by default) and one customer and one supplier trade in another currency.
 *
 * Before: equity was read with its sign turned round (no return on equity, ever), yearly ratios added up every year there was,
 * each invoice and bill counted as a customer or supplier of its own, a voided sale kept its customer "active", and an unpaid
 * foreign invoice was no exposure at all while a foreign bill was exposure twice.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { FINANCIAL_ALGORITHMS } from '../lib/financial-algorithms';
import { buildAlgorithmContext } from '../lib/algorithms/types';
import { algorithmReportPeriod } from '../lib/algorithmReportPeriod';
import { formatCurrency } from '../lib/moneyFormat';
import { isCostOfGoods } from '../lib/costOfGoods';
import { currencyDigits } from '../lib/currencyMinorUnits';
import { startCompanies, type Company, type Row } from './helpers/companyJourney';

const HOME = process.env.LF_TEST_CURRENCY || 'EUR';
const TODAY = '2026-12-31';
let app: Awaited<ReturnType<typeof startCompanies>>, c: Company;
let run: (id: string, inputs?: Row) => { value: (label: string) => string; text: string };

before(async () => {
  app = await startCompanies('insight-tools');
  c = await app.company({ name: 'Quill & Oak', kinds: ['multi_brand_ecommerce'], currency: HOME, timezone: 'UTC', labels: {} });
  await c.importRows('customers', [{ name: 'Acme' }, { name: 'Birch' }]);
  await c.importRows('vendors', [{ name: 'Claywork' }, { name: 'Dune' }]);
  const chart = await c.rows('chartAccounts');
  const code = (pick: (a: Row) => boolean) => String(chart.find(pick)!.code);
  const sales = code(a => a.type === 'income'), cost = code(a => a.type === 'expense' && !isCostOfGoods(a as never)), goods = code(a => isCostOfGoods(a as never)), capital = code(a => a.type === 'equity');
  // 100 Danish kroner is 0.8 of a home unit each: 50,000 øre → 400 major units of the home currency
  const foreign = { currency: 'DKK', exchangeRate: 0.8 };
  await c.entry('2024-11-05', 'Old sale', [['1010', 500_000], [sales, -500_000]]);
  await c.entry('2026-01-02', 'Capital', [['1010', 1_000_000], [capital, -1_000_000]]);
  await c.invoice('I1', 'Acme', '2026-02-05', '2026-03-05', [[sales, 60_000]]);
  await c.invoice('I2', 'Acme', '2026-02-06', '2026-03-05', [[sales, 40_000]]);
  await c.invoice('I3', 'Birch', '2026-03-05', '2026-04-05', [[sales, 50_000]], foreign);
  await c.invoice('I4', 'Birch', '2026-03-06', '2026-04-05', [[sales, 77_777]], { ...foreign, status: 'draft' });
  const voided = await c.invoice('I5', 'Acme', '2026-05-20', '2026-06-20', [[sales, 33_333]]);
  const row = (await c.rows('invoices')).find(r => r.id === voided)!;
  await c.run('document.post', { action: 'update', collection: 'invoices', docId: voided, data: { ...row, status: 'void' } });
  for (const [i, day] of ['2026-02-01', '2026-02-11', '2026-02-21'].entries()) await c.bill(`B${i}`, 'Claywork', day, '2026-03-10', [[cost, 10_000]]);
  await c.bill('B9', 'Dune', '2026-04-10', '2026-05-10', [[goods, 10_000]], foreign);
  await c.entry('2026-06-01', 'Counter sale', [['1010', 20_000], [sales, -20_000]]);

  const names = ['transactions', 'invoices', 'bills', 'vendors', 'customers'];
  const books = Object.fromEntries(await Promise.all(names.map(async name => [name, await c.rows(name)])));
  // the screen gives each tool the accounts with their balance, each in the account's own direction
  const trial = await c.trialBalance(TODAY);
  const accounts = chart.map(a => ({ ...a, balanceCents: (['asset', 'expense', 'cost_of_goods'].includes(a.type) ? 1 : -1) * (trial[String(a.code)] ?? 0) }));
  run = (id, inputs = {}) => {
    const tool = FINANCIAL_ALGORITHMS[id];
    const params = { ...Object.fromEntries(tool.inputs.map(i => [i.key, i.defaultValue])), ...inputs };
    const p = algorithmReportPeriod(tool, params as never, TODAY);
    const result = tool.compute(buildAlgorithmContext(books.transactions as never, accounts as never, p.asOfDate, p.period, HOME, books as never), params);
    return { value: label => String(result.metrics.find(m => m.label === label)?.value), text: JSON.stringify(result) };
  };
});
after(() => app.stop());

// A DKK amount in home minor units: øre are hundredths, the home currency has its own number of digits
const fromDkk = (ore: number) => Math.round((ore / 100) * 0.8 * 10 ** currencyDigits(HOME));
const birch = fromDkk(50_000), dune = fromDkk(10_000);
const sales = 60_000 + 40_000 + birch + 20_000, profit = sales - 30_000 - dune;
const assets = 500_000 + 1_000_000 + 20_000 + 100_000 + birch, owed = 30_000 + dune, equity = 1_500_000 + profit;

test('return on equity: this year\'s profit on what the owners have in the business', () => {
  assert.equal(assets, owed + equity, 'the hand calculation balances');
  const r = run('valuation_3');
  assert.equal(r.value('Return on Equity (ROE)'), `${((profit / equity) * 100).toFixed(2)}%`);
  assert.equal(r.value('Net Profit Margin'), `${((profit / sales) * 100).toFixed(2)}%`);
  assert.equal(r.value('Asset Turnover'), `${(sales / assets).toFixed(2)}x`);
  assert.equal(r.value('Equity Multiplier (Leverage)'), `${(assets / equity).toFixed(2)}x`);
});

test('solvency score: working capital, and a year\'s profit, over the assets', () => {
  const r = run('valuation_2');
  assert.equal(r.value('Working Capital / Assets'), `${(((assets - owed) / assets) * 100).toFixed(1)}%`);
  assert.equal(r.value('EBIT / Assets'), `${((profit / assets) * 100).toFixed(1)}%`);
});

test('the cash cycle compares what is owed with a year\'s sales, not with every sale ever', () => {
  const r = run('ops_1');
  assert.equal(r.value('DSO (Receivables)'), `${Math.round(((100_000 + birch) / sales) * 365)} Days`);
});

test('currency exposure: what is open in kroner, bills taken away; drafts and voids are nothing', () => {
  const r = run('treasury_1');
  assert.equal(r.value('Total FX Exposure'), formatCurrency(birch - dune, HOME));
});

test('income by source: a customer is one source, whatever its invoices are called; the voided sale is nothing', async () => {
  const { sources } = await c.report('../balances/income-by-source', { from: '2026-01-01', to: TODAY });
  const got = Object.fromEntries((sources as Row[]).map(s => [s.source, [s.totalAmountCents, s.transactionCount]]));
  assert.deepEqual([got.Acme, got.Birch, sources.length], [[100_000, 2], [birch, 1], 3], 'and the counter sale');
});

test('two invoices are one customer, three bills one supplier, and a voided sale is no visit', () => {
  // last entry 1 June. Acme last bought 6 Feb (115 days), Birch 5 March (88), the counter that day, the old sale in 2024
  const customers = run('intelligence_6', { churnThresholdDays: 90 });
  assert.deepEqual(['Total Customers', 'Active', 'At Risk', 'Churned'].map(customers.value), ['4', '1', '1', '2']);
  assert.ok(customers.text.includes('"ACME"') && !customers.text.includes('INVOICE'));
  assert.equal(run('intelligence_4').value('Top Vendor Reliance'), `${((Math.max(30_000, dune) / (30_000 + dune)) * 100).toFixed(1)}%`);
  const silent = run('ops_4', { inactivityDays: 90 });
  assert.equal(silent.value('Silent Vendors'), '1');
  assert.ok(silent.text.includes('Claywork') && !silent.text.includes('Birch'));
  assert.ok(run('intelligence_3', { analyzeRevenue: 1 }).text.includes('Acme'));
});
