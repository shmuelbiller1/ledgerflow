/**
 * P2-6: a shop moves its books here in the middle of a year, with nothing but the files its old program gives.
 * Fictional: Lantern Corner, 30 June 2026. The same books in euros (2 decimals), yen (none) and dinars (3); amounts are
 * in each currency's smallest unit, so every expected figure is the same number three times.
 *
 * The old trial balance, worked out by hand (debits 5,100,000, credits 5,100,000):
 *   Harbor Bank 2,500,000 · Accounts receivable (A/R) 300,000 · Lamp stock 200,000 · Shop equipment 900,000
 *   Cost of lamps 700,000 · Shop rent 500,000
 *   Worn-out equipment −150,000 · Accounts payable (A/P) −120,000 · Tax we owe −30,000 · Truck loan −600,000
 *   Money the owner put in −2,300,000 · Lamp sales −1,900,000
 * The lamps come in with the items first (10 at 20,000), so their 200,000 is here already and must not come twice.
 */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { startCompanies } from './helpers/companyJourney';
import { callApi } from './helpers/liveApiServer';
import { formatDecimal } from '../lib/moneyFormat';
import { readSourceTrialBalance, sourceLineKey, type LedgerRow } from '../lib/importAcceptance';
import { evaluateMigrationReadiness } from '../lib/migrationTrialBalanceProof';
import { planOpening } from '../lib/openingFromTrialBalance';
import { trialBalanceDay } from '../lib/movedReports';
import type { ChartAccount } from '../types';

const DAY = '2026-06-30';
const OWN = [
  ['1911', 'Harbor Bank', 'asset', 'Cash'], ['1913', 'Shop equipment', 'asset', 'Fixed Assets'],
  ['1914', 'Worn-out equipment', 'asset', 'Fixed Assets'], ['2912', 'Tax we owe', 'liability', 'Taxes'], ['2913', 'Van loan', 'liability', 'Long-Term Liabilities'],
  ['3912', 'Money the owner put in', 'equity', 'Equity'], ['4911', 'Lamp sales', 'revenue', 'Sales'], ['5911', 'Cost of lamps', 'expense', 'COGS'], ['6911', 'Shop rent', 'expense', 'Rent'],
];
const OLD: Array<[string, number]> = [
  ['Harbor Bank', 2_500_000], ['Accounts receivable (A/R)', 300_000], ['Lamp stock', 200_000], ['Shop equipment', 900_000], ['Worn-out equipment', -150_000],
  ['Accounts payable (A/P)', -120_000], ['Tax we owe', -30_000], ['Truck loan', -600_000], ['Money the owner put in', -2_300_000], ['Lamp sales', -1_900_000],
  ['Cost of lamps', 700_000], ['Shop rent', 500_000],
];

describe('books moved from another program', { skip: !process.env.LF_TEST_DATABASE_URL && 'LF_TEST_DATABASE_URL not set' }, () => {
  for (const currency of ['EUR', 'JPY', 'KWD']) test(`${currency}: the old trial balance, the items, the unpaid invoices and bills, and both programs agree`, async t => {
    const companies = await startCompanies('move-books');
    t.after(() => companies.stop());
    const shop = await companies.company({ name: 'Lantern Corner', kinds: ['retail'], currency, timezone: 'UTC', labels: {} });
    for (const [code, name, type, category] of OWN) await shop.addAccount(code, name, type, category);
    const money = (minor: number) => formatDecimal(minor, currency);
    const total = money(5_100_000);
    // as QuickBooks writes it: a title, the day, no heading over the names, a total and a footer
    const file = [
      ['Lantern Corner'], ['Trial Balance'], ['As of June 30, 2026'], [], ['', 'Debit', 'Credit'],
      ...OLD.map(([name, amount]) => [name, amount > 0 ? money(amount) : '', amount < 0 ? money(-amount) : '']),
      ['TOTAL', total, total], ['Accrual Basis Wednesday, July 1, 2026 09:00 AM'],
    ];
    assert.equal(trialBalanceDay(file), DAY);
    const source = readSourceTrialBalance(file, currency);
    assert.deepEqual([source.lines.length, source.totalDebitCents, source.totalCreditCents, source.problems], [12, 5_100_000, 5_100_000, []]);
    const key = (name: string) => sourceLineKey(source.lines.find(l => l.account === name)!);
    const stock = shop.codeOf('Inventory');
    const choices = { [key('Truck loan')]: shop.account('2913'), [key('Lamp stock')]: shop.account(stock) };
    const look = async () => {
      const server = await shop.get('/api/v1/reports/trial-balance', { asOfDate: DAY, includeMigrationControls: '1' });
      const accounts = await shop.rows('chartAccounts') as unknown as ChartAccount[];
      return {
        plan: planOpening(source, accounts, server.accounts as LedgerRow[], choices),
        unpicked: planOpening(source, accounts, server.accounts, {}).unknown.map(l => l.account),
        proof: evaluateMigrationReadiness(file, server as Parameters<typeof evaluateMigrationReadiness>[1], currency, choices),
      };
    };

    await shop.importRows('items', [{ name: 'Lamp', unitCostCents: money(20_000), unitPriceCents: money(35_000), quantityAtHand: '10' }], { openingDate: DAY });

    const first = await look();
    assert.deepEqual(first.unpicked, ['Lamp stock', 'Truck loan'], 'only these have another name here');
    assert.equal(first.proof.ready, false);
    assert.deepEqual(first.plan.unknown, []);
    assert.equal(first.plan.rows.some(r => r.account.code === stock), false, 'the lamps are here already');
    assert.equal(first.plan.hasResult, true);
    const missing = Object.fromEntries(first.plan.rows.map(r => [r.account.code, r.missingCents]));
    assert.deepEqual(missing, {
      1911: 2_500_000, 1913: 900_000, 1914: -150_000, 2912: -30_000, 2913: -600_000, 3912: -2_300_000, 4911: -1_900_000, 5911: 700_000, 6911: 500_000,
    });
    await shop.run('workspace.openingbalances', { date: DAY, balances: first.plan.balances });

    const second = await look();
    assert.deepEqual(second.plan.rows, [], 'nothing is asked for twice');
    const owed = Object.fromEntries(second.proof.checks.map(c => [c.key, c.differenceCents]));
    assert.deepEqual([owed.ar, owed.ap, owed.cash, owed.tax], [-300_000, -120_000, 0, 0]);

    await shop.importRows('customers', [{ name: 'Oak Cafe' }, { name: 'Mill Studio' }]);
    await shop.importRows('vendors', [{ name: 'Glass Works' }]);
    const head = 'number,contact,date,due date,currency,amount,amount still open';
    const add = async (side: string, lines: string[]) => {
      const answer = await callApi(companies.base, 'POST', '/api/v1/open-items/confirm', { token: companies.token, body: { workspaceId: shop.id, side, csv: [head, ...lines].join('\n') } });
      assert.equal(answer.status, 200, JSON.stringify(answer.json));
    };
    await add('customer', [`A-1,Oak Cafe,2026-05-20,2026-06-20,${currency},${money(180_000).replaceAll(',', '')},${money(180_000).replaceAll(',', '')}`, `A-2,Mill Studio,2026-06-25,2026-07-25,${currency},${money(120_000).replaceAll(',', '')},${money(120_000).replaceAll(',', '')}`]);
    await add('vendor', [`G-7,Glass Works,2026-06-10,2026-07-10,${currency},${money(120_000).replaceAll(',', '')},${money(120_000).replaceAll(',', '')}`]);

    const last = await look();
    assert.deepEqual(last.proof.problems, []);
    assert.deepEqual(last.proof.differences, []);
    assert.equal(last.proof.ready, true, 'both programs agree, account by account');

    // the year's profit so far came along: 1,900,000 − 700,000 − 500,000
    const year = await shop.get('/api/v1/reports/profit-and-loss', { startDate: '2026-01-01', endDate: '2026-12-31' });
    assert.equal(year.netIncome, 700_000);
    assert.deepEqual(await shop.healthProblems(DAY), []);
  });
});
