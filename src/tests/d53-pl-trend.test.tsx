/**
 * D-53: the P&L trend chart with a month brush on the P&L page (src/lib/plTrend.ts, ProfitAndLossTrend.tsx).
 *
 * Hand-worked figures (minor units of the books; the chart only reshapes the P&L month columns):
 *   USD books   Jan 2026: sale 1,234.56; stock cost 400.00; rent 300.50
 *                         → income 123,456 · costs 40,000 + 30,050 = 70,050 · net 123,456 − 70,050 = 53,406
 *               Feb 2026: rent 300.50 only → income 0 · costs 30,050 · net −30,050
 *               Mar 2026: nothing → 0 · 0 · 0
 *   JPY books   Jan 2026: sale ¥98,765; rent ¥8,765 → income 98,765 · costs 8,765 · net 90,000
 *               Feb 2026: sale ¥1 → income 1 · costs 0 · net 1 (no decimals to lose)
 */
import './helpers/dom';
import { afterEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { computeReportColumns } from '../lib/reportColumns';
import { plTrendAnchor, plTrendPeriods, plTrendRows, plTrendSelection } from '../lib/plTrend';
import ProfitAndLossTrend from '../components/ledger/ProfitAndLossTrend';
import { makeChartAccount, makeTransaction } from './fixtures';

const accounts = [
  makeChartAccount({ id: 'cash', name: 'Cash' }),
  makeChartAccount({ id: 'income', name: 'מכירות Sales', type: 'income', category: 'Revenue', code: '4000' }),
  makeChartAccount({ id: 'cogs', name: 'Stock cost', type: 'cost_of_goods', category: 'COGS', code: '5000' }),
  makeChartAccount({ id: 'rent', name: 'Rent', type: 'expense', category: 'Expenses', code: '6000' }),
];
let n = 0;
const entry = (date: string, account: string, cents: number, currency: string) => makeTransaction({
  id: `t${++n}`, date, currency, totalAmountCents: cents,
  lines: account === 'income'
    ? [{ accountId: 'cash', amountCents: cents }, { accountId: 'income', amountCents: -cents }]
    : [{ accountId: account, amountCents: cents }, { accountId: 'cash', amountCents: -cents }],
});
const trend = (endDate: string, transactions: ReturnType<typeof entry>[], months?: number) =>
  plTrendRows(computeReportColumns('pl', accounts, transactions, plTrendPeriods(endDate, months), undefined, 'USD'));
const figures = (rows: ReturnType<typeof trend>) => rows.map(row => [row.label, row.income, row.costs, row.net]);

globalThis.ResizeObserver = window.ResizeObserver; // recharts measures its box (as chart-kinds.test.tsx)
afterEach(cleanup);

describe('D-53 the twelve months of the trend', () => {
  test('twelve calendar months ending with the report’s end date; the last month stops at that date', () => {
    const periods = plTrendPeriods('2026-03-15');
    assert.equal(periods.length, 12);
    assert.deepEqual([periods[0].startDate, periods[0].endDate], ['2025-04-01', '2025-04-30']);
    assert.deepEqual([periods[10].startDate, periods[10].endDate], ['2026-02-01', '2026-02-28']);
    assert.deepEqual([periods[11].startDate, periods[11].endDate], ['2026-03-01', '2026-03-15']);
    // a leap February and a year boundary
    const leap = plTrendPeriods('2028-02-29', 2);
    assert.deepEqual(leap.map(p => [p.startDate, p.endDate]), [['2028-01-01', '2028-01-31'], ['2028-02-01', '2028-02-29']]);
    assert.deepEqual(plTrendPeriods('not a date'), []);
    assert.deepEqual(plTrendPeriods('2026-03-15', 0), []);
  });
});

describe('D-53 the trend figures are the P&L month columns', () => {
  test('USD books: income, costs (stock cost + expenses) and net profit by month', () => {
    const rows = trend('2026-03-31', [
      entry('2026-01-10', 'income', 123456, 'USD'), entry('2026-01-11', 'cogs', 40000, 'USD'), entry('2026-01-12', 'rent', 30050, 'USD'),
      entry('2026-02-12', 'rent', 30050, 'USD'),
      entry('2025-12-31', 'income', 999999, 'USD'), // before the three months: not in the trend
    ], 3);
    assert.deepEqual(figures(rows), [['Jan 2026', 123456, 70050, 53406], ['Feb 2026', 0, 30050, -30050], ['Mar 2026', 0, 0, 0]]);
  });

  test('JPY books: whole yen, nothing rounded away', () => {
    const rows = trend('2026-02-28', [
      entry('2026-01-05', 'income', 98765, 'JPY'), entry('2026-01-06', 'rent', 8765, 'JPY'), entry('2026-02-01', 'income', 1, 'JPY'),
    ], 2);
    assert.deepEqual(figures(rows), [['Jan 2026', 98765, 8765, 90000], ['Feb 2026', 1, 0, 1]]);
  });

  test('a column that is not a P&L answer is left out, never drawn as zero', () => {
    const [jan] = computeReportColumns('pl', accounts, [], plTrendPeriods('2026-01-31', 1), undefined, 'USD');
    assert.equal(plTrendRows([{ ...jan, data: { assets: {}, liabilities: {}, equity: {} } as never }]).length, 0);
  });
});

describe('D-53 the month brush sets the report’s dates', () => {
  const rows = plTrendPeriods('2026-03-15');
  test('brushed months → from the first one’s 1st to the last one’s end (either drag direction, clamped)', () => {
    assert.deepEqual(plTrendSelection(rows, [9, 10]), { start: '2026-01-01', end: '2026-02-28' });
    assert.deepEqual(plTrendSelection(rows, [10, 9]), { start: '2026-01-01', end: '2026-02-28' });
    assert.deepEqual(plTrendSelection(rows, [-3, 99]), { start: '2025-04-01', end: '2026-03-15' });
    assert.equal(plTrendSelection([], [0, 1]), null);
  });
  test('the months stay put while the report’s end is inside them, and follow it when it leaves', () => {
    assert.equal(plTrendAnchor(undefined, '2026-03-15'), '2026-03-15');
    assert.equal(plTrendAnchor('2026-03-15', '2026-02-28'), '2026-03-15'); // brushed inside: no slide
    assert.equal(plTrendAnchor('2026-03-15', '2025-04-01'), '2026-03-15'); // the first day of the window
    assert.equal(plTrendAnchor('2026-03-15', '2025-03-31'), '2025-03-31'); // before the window
    assert.equal(plTrendAnchor('2026-03-15', '2026-04-30'), '2026-04-30'); // after it
  });
});

describe('D-53 on the P&L page', () => {
  test('closed until opened; open, it draws the months and moving the range sets the report dates', () => {
    const chosen: Array<{ start: string; end: string }> = [];
    render(<ProfitAndLossTrend accounts={accounts} transactions={[entry('2026-01-10', 'income', 123456, 'USD')]}
      endDate="2026-03-31" currency="USD" onPeriodChange={range => chosen.push(range)} />);
    assert.equal(screen.queryByRole('region', { name: 'Profit and loss by month' }), null, 'nothing asked for while closed');
    const summary = screen.getByText('Trend: the last 12 months');
    const details = summary.closest('details')!;
    details.open = true;
    fireEvent(details, new window.Event('toggle'));
    const chart = screen.getByRole('region', { name: 'Profit and loss by month' });
    // no workspace in this test, so the months come from the loaded entries and the page says so
    assert.ok(screen.getByText(/did not answer for every month/));
    fireEvent.click(screen.getByRole('button', { name: 'Table' }));
    assert.ok(chart.textContent?.includes('Jan 2026'));
    assert.ok(chart.textContent?.includes('Apr 2025'));
    assert.ok(chart.textContent?.includes('$1,234.56'), 'January’s income, formatted in dollars');
    fireEvent.change(screen.getByLabelText('Profit and loss by month brush start'), { target: { value: '9' } });
    assert.deepEqual(chosen.at(-1), { start: '2026-01-01', end: '2026-03-31' });
  });

  // CodeRabbit on #1170: the months live in the part that stays mounted, so closing the trend does not lose them
  test('closing and reopening keeps the same twelve months while the report’s dates stay inside them', () => {
    const props = { accounts, transactions: [entry('2026-01-10', 'income', 123456, 'USD')], currency: 'USD', onPeriodChange: () => {} };
    const view = render(<ProfitAndLossTrend {...props} endDate="2026-03-31" />);
    const details = screen.getByText('Trend: the last 12 months').closest('details')!;
    const toggle = (open: boolean) => { details.open = open; fireEvent(details, new window.Event('toggle')); };
    const months = () => {
      fireEvent.click(within(screen.getByRole('region', { name: 'Profit and loss by month' })).getByRole('button', { name: 'Table' }));
      const text = screen.getByRole('region', { name: 'Profit and loss by month' }).textContent || '';
      return ['Mar 2025', 'Apr 2025', 'Feb 2026', 'Mar 2026'].filter(month => text.includes(month));
    };
    toggle(true);
    assert.deepEqual(months(), ['Apr 2025', 'Feb 2026', 'Mar 2026'], 'April 2025 to March 2026');
    view.rerender(<ProfitAndLossTrend {...props} endDate="2026-02-28" />); // the brush chose January–February
    toggle(false);
    assert.equal(screen.queryByRole('region', { name: 'Profit and loss by month' }), null);
    toggle(true);
    assert.deepEqual(months(), ['Apr 2025', 'Feb 2026', 'Mar 2026'], 'still April 2025 to March 2026, not March 2025 to February 2026');
    // dates outside the window while it is closed still move it
    toggle(false);
    view.rerender(<ProfitAndLossTrend {...props} endDate="2025-03-31" />);
    toggle(true);
    assert.deepEqual(months(), ['Mar 2025'], 'April 2024 to March 2025');
  });
});

/**
 * Codex on #1170: the months shown while the server answers (or when it does not) are worked out in the browser, so
 * an entry in another currency with no stored home amount must convert at the books' decimals, not USD's.
 *   JPY books: a US$1.00 sale (100 cents) at 150 yen a dollar → ¥150 (USD's scale would make it 15,000)
 *   KWD books: a US$1.00 sale at 0.307 dinar a dollar → 0.307 KD = 307 fils (USD's scale would make it 31)
 */
describe('D-53 the browser-side months use the books’ currency', () => {
  const foreignSale = (rate: number) => makeTransaction({
    id: `fx${rate}`, date: '2026-01-10', currency: 'USD', exchangeRate: rate, totalAmountCents: 100,
    lines: [{ accountId: 'cash', amountCents: 100 }, { accountId: 'income', amountCents: -100 }],
  });

  test('a dollar sale on JPY and KWD books, worked by hand', () => {
    const jan = (currency: string, rate: number) => plTrendRows(computeReportColumns('pl', accounts, [foreignSale(rate)], plTrendPeriods('2026-01-31', 1), [], currency))[0].income;
    assert.equal(jan('JPY', 150), 150);
    assert.equal(jan('KWD', 0.307), 307);
    assert.equal(plTrendRows(computeReportColumns('pl', accounts, [foreignSale(150)], plTrendPeriods('2026-01-31', 1), undefined, 'USD'))[0].income, 15000, 'without the currency the old USD scale stays (other callers unchanged)');
  });

  test('on the page: the trend passes the books’ currency to the months it works out itself', () => {
    render(<ProfitAndLossTrend accounts={accounts} transactions={[foreignSale(150)]} endDate="2026-01-31" currency="JPY" onPeriodChange={() => {}} />);
    const details = screen.getByText('Trend: the last 12 months').closest('details')!;
    details.open = true;
    fireEvent(details, new window.Event('toggle'));
    const chart = screen.getByRole('region', { name: 'Profit and loss by month' });
    fireEvent.click(screen.getByRole('button', { name: 'Table' }));
    assert.ok(chart.textContent?.includes('¥150'), chart.textContent || '');
    assert.ok(!chart.textContent?.includes('¥15,000'));
  });
});
