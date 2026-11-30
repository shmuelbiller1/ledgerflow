/**
 * CUR-1b (#1081, found by the yen/KWD test run): CUR-1 (#1083) made `lineAmount` take the books' currency;
 * the server's reports and snapshots did not pass it yet, so a line with no stored home amount
 * (`baseAmountCents`) was still converted as if the books were USD. On yen books a €10.00 line at 150
 * came out ¥150,000 instead of ¥1,500 (100×), on KWD books 10× too small. Every report, the balance
 * snapshot and the year close now pass the books' currency.
 */
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { lineAmount, calculateFilteredTotals } from '../lib/txFilters';
import { computeProfitAndLoss, computeBalanceSheet, computeTrialBalance, computeCashFlow, computeGeneralLedger } from '../server/reports/computeReports';
import { computeJournalSheet } from '../server/reports/itemReports';
import { explainFigure } from '../server/reports/explain';
import { profitByLabel } from '../server/reports/byLabel';
import { snapshotFromEntries, sumEntries, bookCurrencyOf } from '../server/services/balanceService';
import { makeChartAccount, makeTransaction } from './fixtures';
import type { Transaction } from '../types';

const cash = makeChartAccount({ id: 'cash', name: 'Bank', type: 'asset', category: 'Bank', code: '1000' });
const sales = makeChartAccount({ id: 'sales', name: 'Sales', type: 'income', category: 'Revenue', code: '4000' });
const accounts = [cash, sales];

/** a €10.00 sale, posted before home amounts were stored (no baseAmountCents) */
const euroSale = (rate: number): Transaction => makeTransaction({
  id: 'eur', date: '2026-03-01', currency: 'EUR', exchangeRate: rate, totalAmountCents: 1000, type: 'income',
  lines: [
    { accountId: 'cash', amountCents: 1000, dimensions: { project: 'P1' } },
    { accountId: 'sales', amountCents: -1000, dimensions: { project: 'P1' } },
  ],
});

// [books, rate of 1 EUR in the books' currency, the sale in the books' minor units]
const CASES: Array<[string, number, number]> = [
  ['USD', 1.1, 1100],   // $11.00
  ['JPY', 150, 1500],   // ¥1,500 (was ¥150,000)
  ['KWD', 0.33, 3300],  // KWD 3.300 (was KWD 0.330)
];

for (const [books, rate, home] of CASES) {
  describe(`a euro sale on ${books} books`, () => {
    const tx = euroSale(rate);
    test('lineAmount and the totals bar', () => {
      assert.equal(lineAmount(tx.lines[0], tx, books), home);
      assert.equal(calculateFilteredTotals([tx], accounts, books).inflowCents, home);
    });
    test('profit and loss, balance sheet, trial balance, cash flow, general ledger', () => {
      assert.equal(computeProfitAndLoss(accounts, [tx], '2026-01-01', '2026-12-31', books).netIncome, home);
      assert.equal(computeBalanceSheet(accounts, [tx], '2026-12-31', undefined, books).totalAssets, home);
      const tb = computeTrialBalance(accounts, [tx], '2026-12-31', undefined, books);
      assert.equal(tb.totalDebit, home);
      assert.equal(tb.totalCredit, home);
      assert.equal(computeCashFlow(accounts, [tx], '2026-01-01', '2026-12-31', books).netChange, home);
      const gl = computeGeneralLedger(accounts, [tx], '2026-01-01', '2026-12-31', 'cash', undefined, books);
      assert.equal(JSON.stringify(gl).includes(`${home}`), true, 'the cash line is in the books\' minor units');
    });
    test('the balance snapshot the year close and the stock close write (accounts and retained earnings)', () => {
      assert.equal(sumEntries([tx], [], books).accounts.cash, home);
      const snap = snapshotFromEntries('w1', '2026-12-31', accounts, [tx], 'test', books);
      assert.equal(snap.accounts.cash, home);
      assert.equal(snap.retainedEarnings, home);
    });
    test('journal sheet, explain a figure, profit by label', () => {
      assert.equal(computeJournalSheet([tx], accounts, '2026-01-01', '2026-12-31', books).entries[0].debitCents, home);
      assert.equal(explainFigure(accounts, [tx], { accountIds: ['cash'], homeCurrency: books }).lines[0].amountCents, home);
      assert.equal(profitByLabel(accounts, [tx], 'project', '2026-01-01', '2026-12-31', books).total.netIncome, home);
    });
  });
}

test('a line with a stored home amount is read as stored, whatever the books', () => {
  const tx = euroSale(150);
  const stored = { ...tx.lines[0], baseAmountCents: 1234 };
  for (const [books] of CASES) assert.equal(lineAmount(stored, tx, books), 1234);
});

test('the workspace currency the snapshot builders read: the stored code, or none for an old workspace', () => {
  assert.equal(bookCurrencyOf({ currency: 'JPY' }), 'JPY');
  assert.equal(bookCurrencyOf({ currency: '' }), undefined);
  assert.equal(bookCurrencyOf({}), undefined);
  assert.equal(bookCurrencyOf(undefined), undefined);
});

// Codex #1086 (P1): the snapshot stores home figures; the entries after it must be added in the same currency.
// Since migration 20261130010000 the database stores the home amount itself when the two currencies have a
// different number of decimals (€ on ¥ books), so there the bug only shows on rows written before it. Between
// currencies with the same number of decimals (₩ on ¥ books) nothing is stored: the reports convert, always.
describe('balancesAsOf on yen books: a snapshot plus the entries after it, both converted with the books\' currency', { skip: !process.env.LF_TEST_DATABASE_URL && 'LF_TEST_DATABASE_URL not set' }, () => {
  /** one sale inside the snapshot (to 31 Jan) and one after it; returns the cash balance and retained earnings at 31 Mar */
  async function snapshotPlusOneAfter(currency: string, rate: number, amountCents: number) {
    process.env.DATABASE_URL = process.env.LF_TEST_DATABASE_URL;
    const { getDb } = await import('../server/db/firestore');
    const svc = await import('../server/services/balanceService');
    const db = getDb();
    const ws = `cur1b-${currency}-${Date.now()}-${Math.round(Math.random() * 1e6)}`;
    await db.collection('workspaces').doc(ws).set({ uid: 'owner-1', name: 'Yen books', currency: 'JPY', timezone: 'UTC', members: ['owner-1'] });
    for (const a of accounts) await db.collection('chartAccounts').doc(`${ws}-${a.id}`).set({ ...a, id: `${ws}-${a.id}`, workspaceId: ws });
    const sale = (id: string, date: string) => ({
      ...euroSale(rate), id: `${ws}-${id}`, workspaceId: ws, date, status: 'posted', currency, totalAmountCents: amountCents,
      lines: [
        { accountId: `${ws}-cash`, amountCents },
        { accountId: `${ws}-sales`, amountCents: -amountCents },
      ],
    });
    await db.collection('transactions').doc(`${ws}-in`).set(sale('in', '2026-01-10'));
    await svc.buildSnapshot(db, ws, '2026-01-31', 'test');
    await db.collection('transactions').doc(`${ws}-after`).set(sale('after', '2026-02-10'));
    const got = await svc.balancesAsOf(db, ws, '2026-03-31');
    assert.equal(got.snapshot?.asOf, '2026-01-31', 'the snapshot was read');
    return { cash: got.accounts[`${ws}-cash`], retainedEarnings: got.retainedEarnings };
  }

  test('two ₩10,000 sales at 0.11 (no home amount stored): ¥1,100 + ¥1,100', async () => {
    // before the fix the second one was converted as if the books were USD: ¥110,000, total ¥111,100
    assert.deepEqual(await snapshotPlusOneAfter('KRW', 0.11, 10000), { cash: 2200, retainedEarnings: 2200 });
  });

  test('two €10 sales at 150, one inside the snapshot and one after, are ¥3,000', async () => {
    assert.deepEqual(await snapshotPlusOneAfter('EUR', 150, 1000), { cash: 3000, retainedEarnings: 3000 });
  });
});
