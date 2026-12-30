/**
 * TB-6 (#2086) — the balance sheet's Net Income was the all-time profit: last year's profit stayed in that line
 * instead of moving to Retained Earnings, so the balance sheet disagreed with the profit and loss.
 *
 * Hand-worked books (minor units), the same figures in each book's own currency (dollars, yen, dinar):
 *   2024-06-01  sale      1,000,000   bank +1,000,000 · sales −1,000,000
 *   2024-07-01  salary     −400,000   salary +400,000 · bank −400,000        → 2024 profit   600,000
 *   2025-03-01  sale        250,000   bank +250,000 · sales −250,000
 *   2025-03-02  salary       −50,000  salary +50,000 · bank −50,000          → 2025 profit   200,000
 *   as on 2025-12-31: bank 800,000 · all-time profit 800,000
 *   the sheet must say: Retained Earnings 600,000 · Net Income (this year) 200,000 · claims 800,000
 *
 * The 2025 profit is also the profit and loss of 2025, which is the disagreement the owner reported.
 */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { computeBalanceSheet, computeProfitAndLoss, splitBalanceSheetEarnings } from '../server/reports/computeReports';
import { balanceSheetEarningsRows, balanceSheetEarningsTotal } from '../areas/reports/domain/balanceSheetEarnings';
import type { ChartAccount, Transaction } from '../types';
import { makeChartAccount, makeTransaction } from './fixtures';
import { expectedMoney } from './helpers/currencyExpectations';
import { TEST_CURRENCY } from './helpers/testCurrency';

const ACCOUNTS: ChartAccount[] = [
  makeChartAccount({ id: 'bank', code: '1010', name: 'Bank', type: 'asset', category: 'Cash' }),
  makeChartAccount({ id: 'sales', code: '4000', name: 'Sales', type: 'income', category: 'Revenue' }),
  makeChartAccount({ id: 'salary', code: '5000', name: 'Salaries', type: 'expense', category: 'Expenses' }),
];

function entry(id: string, date: string, currency: string, lines: Array<{ accountId: string; amountCents: number }>): Transaction {
  return makeTransaction({
    id,
    date,
    currency,
    totalAmountCents: lines.reduce((sum, line) => sum + Math.abs(line.amountCents), 0),
    lines,
  }) as Transaction;
}

/** The four entries above, in `currency`. */
function books(currency: string): Transaction[] {
  return [
    entry('sale-2024', '2024-06-01', currency, [{ accountId: 'bank', amountCents: 1_000_000 }, { accountId: 'sales', amountCents: -1_000_000 }]),
    entry('salary-2024', '2024-07-01', currency, [{ accountId: 'salary', amountCents: 400_000 }, { accountId: 'bank', amountCents: -400_000 }]),
    entry('sale-2025', '2025-03-01', currency, [{ accountId: 'bank', amountCents: 250_000 }, { accountId: 'sales', amountCents: -250_000 }]),
    entry('salary-2025', '2025-03-02', currency, [{ accountId: 'salary', amountCents: 50_000 }, { accountId: 'bank', amountCents: -50_000 }]),
  ];
}

const AS_OF = '2025-12-31';
const YEAR_START = '2025-01-01';

// the run's own currency first (CI runs the suite in yen and in dinar too), then the other two by hand
const CURRENCIES = [TEST_CURRENCY, ...['USD', 'JPY', 'KWD'].filter(code => code !== TEST_CURRENCY)];
for (const currency of CURRENCIES) {
  describe(`TB-6 balance sheet: last year's profit is Retained Earnings (${currency})`, () => {
    test('equity says 600,000 of earlier years and 200,000 of this year, and the sheet still balances', () => {
      const sheet = computeBalanceSheet(ACCOUNTS, books(currency), AS_OF, undefined, currency, YEAR_START);
      assert.equal(sheet.netIncome, 800_000);
      assert.equal(sheet.retainedEarnings, 600_000, `earlier years' profit, in ${currency}: ${expectedMoney(600_000)}`);
      assert.equal(sheet.netIncomeThisYear, 200_000, `this year's profit, in ${currency}: ${expectedMoney(200_000)}`);
      assert.equal(sheet.fiscalYearStart, YEAR_START);
      // the two lines are the one all-time figure: nothing was invented, only said in two parts
      assert.equal((sheet.retainedEarnings || 0) + (sheet.netIncomeThisYear || 0), sheet.netIncome);
      // and the sheet still claims what it owns
      assert.equal(sheet.totalAssets, 800_000);
      assert.equal(sheet.totalAssets, sheet.totalClaims);
      assert.equal(sheet.totalEquity + balanceSheetEarningsTotal(sheet), sheet.totalAssets);
      assert.equal(sheet.isBalanced, true);
    });

    test("this year's line is the profit and loss of that year (the disagreement the owner saw)", () => {
      const sheet = computeBalanceSheet(ACCOUNTS, books(currency), AS_OF, undefined, currency, YEAR_START);
      const pl2025 = computeProfitAndLoss(ACCOUNTS, books(currency), YEAR_START, AS_OF, currency);
      assert.equal(sheet.netIncomeThisYear, pl2025.netIncome);
      const pl2024 = computeProfitAndLoss(ACCOUNTS, books(currency), '2024-01-01', '2024-12-31', currency);
      assert.equal(sheet.retainedEarnings, pl2024.netIncome);
    });

    test("the line is drawn at the book's own fiscal year start, not at January", () => {
      // a fiscal year beginning on 2 Mar 2025 holds the March salary but not the March sale: a loss of 50,000
      const sheet = computeBalanceSheet(ACCOUNTS, books(currency), AS_OF, undefined, currency, '2025-03-02');
      assert.equal(sheet.netIncomeThisYear, -50_000, `this year's loss, in ${currency}: ${expectedMoney(-50_000)}`);
      assert.equal(sheet.retainedEarnings, 850_000);
      assert.equal((sheet.retainedEarnings || 0) + (sheet.netIncomeThisYear || 0), sheet.netIncome);
    });

    test('without the fiscal year start the all-time figure stays as it was, and no split is claimed', () => {
      const sheet = computeBalanceSheet(ACCOUNTS, books(currency), AS_OF, undefined, currency);
      assert.equal(sheet.netIncome, 800_000);
      assert.equal(sheet.retainedEarnings, undefined);
      assert.equal(sheet.netIncomeThisYear, undefined);
    });

    test('a read of one day\'s entries does not guess the split (the snapshot path splits from its own read)', () => {
      // the balance-sheet snapshot path hands over the entries dated 31 Dec only; the year cannot be summed from them
      const oneDay = books(currency).filter(tx => tx.date === AS_OF);
      const sheet = computeBalanceSheet(ACCOUNTS, oneDay, AS_OF, { bank: 800_000 }, currency, YEAR_START);
      assert.equal(sheet.retainedEarnings, undefined, 'no wrong line is printed from a day of entries');
      assert.equal(sheet.netIncomeThisYear, undefined);
    });
  });
}

describe('TB-6 the earnings lines the screen shows', () => {
  const words = (key: string) => key;
  const labels = { retainedEarningsLabel: 'All-time earnings', retainedEarningsSub: 'one line' };

  test('two lines when the answer knows the split, the second one ending on the report date', () => {
    const rows = balanceSheetEarningsRows({
      current: { netIncome: 800_000, retainedEarnings: 600_000, netIncomeThisYear: 200_000, fiscalYearStart: YEAR_START },
      prior: { netIncome: 600_000, retainedEarnings: 600_000, netIncomeThisYear: 0, fiscalYearStart: '2024-01-01' },
      labels, words, asOfDate: AS_OF,
    });
    assert.deepEqual(rows.map(row => row.key), ['retained', 'this-year']);
    assert.deepEqual(rows.map(row => row.amount), [600_000, 200_000]);
    assert.deepEqual(rows.map(row => row.prior), [600_000, 0]);
    // the entries behind Retained Earnings stop the day before the fiscal year begins
    assert.equal(rows[0].startDate, undefined);
    assert.equal(rows[0].endDate, '2024-12-31');
    assert.equal(rows[1].startDate, YEAR_START);
    assert.equal(rows[1].endDate, AS_OF);
    assert.equal(balanceSheetEarningsTotal({ netIncome: 800_000, retainedEarnings: 600_000, netIncomeThisYear: 200_000 }), 800_000);
  });

  test('one line of all-time earnings when the split is unknown, as the sheet said before TB-6', () => {
    const rows = balanceSheetEarningsRows({
      current: { netIncome: 800_000 }, prior: { netIncome: 500_000 }, labels, words, asOfDate: AS_OF,
    });
    assert.deepEqual(rows.map(row => row.key), ['all-years']);
    assert.equal(rows[0].label, 'All-time earnings');
    assert.equal(rows[0].amount, 800_000);
    assert.equal(rows[0].prior, 500_000);
    assert.equal(rows[0].endDate, AS_OF);
    assert.equal(balanceSheetEarningsTotal({ netIncome: 800_000 }), 800_000);
  });

  test('a comparison that carries no split is one all-time line, never two rows of zero', () => {
    const rows = balanceSheetEarningsRows({
      current: { netIncome: 100, retainedEarnings: 0, netIncomeThisYear: 100, fiscalYearStart: YEAR_START },
      prior: { netIncome: 100 },
      labels, words, asOfDate: AS_OF, comparative: true,
    });
    assert.deepEqual(rows.map(row => row.key), ['all-years'], 'the two years cannot be told apart on the comparison date');
    assert.equal(rows[0].amount, 100);
    assert.equal(rows[0].prior, 100, 'last time\'s profit is not shown as nothing');
  });

  test('the split helper keeps the two parts adding up to the all-time profit', () => {
    assert.deepEqual(splitBalanceSheetEarnings(800_000, 200_000, YEAR_START), {
      retainedEarnings: 600_000, netIncomeThisYear: 200_000, fiscalYearStart: YEAR_START,
    });
    // a loss year and a loss before it: the parts still add up
    assert.deepEqual(splitBalanceSheetEarnings(-300_000, -500_000), { retainedEarnings: 200_000, netIncomeThisYear: -500_000 });
  });
});
