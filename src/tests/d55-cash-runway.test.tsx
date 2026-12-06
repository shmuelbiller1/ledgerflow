/**
 * D-55: the cash runway chart (src/lib/cashRunway.ts, CashRunwayChart.tsx on the charts dashboard).
 *
 * Hand-worked (minor units of the books; each month starts one average burn lower than the one before):
 * The cash runs out in the last month that starts with some: that month's spending takes it to zero or below.
 *   USD  cash 10,000.00, burn 2,500.00 → Dec 1,000,000 · Jan 750,000 · Feb 500,000 · Mar 250,000 · Apr 0      → out in 2027-03
 *        (March's 2,500.00 is the last of it: April starts with nothing)
 *   USD  cash 10,000.00, burn 3,000.00 → 1,000,000 · 700,000 · 400,000 · 100,000 · −200,000                    → out in 2027-03
 *        (the card says 10,000 / 3,000 = 3.3 months from December: a third of the way into March)
 *   JPY  cash ¥1,000,000, burn ¥333,333 → 1,000,000 · 666,667 · 333,334 · 1 · −333,332                         → out in 2027-03
 *        (¥1 is still cash: whole yen, nothing rounded away; it goes in March)
 *   KWD  cash 120.000, burn 1.000 → lasts past the 36 months on the chart (120 months)
 */
import './helpers/dom';
import { afterEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { cashRunwayProjection, RUNWAY_MAX_MONTHS } from '../lib/cashRunway';
import CashRunwayChart from '../components/charts/CashRunwayChart';
import { useUIStore } from '../stores/useUIStore';

globalThis.ResizeObserver = window.ResizeObserver; // recharts measures its box
afterEach(cleanup);
const cents = (p: ReturnType<typeof cashRunwayProjection>) => p.points.map(point => [point.label, point.cents]);

describe('D-55 the runway projection', () => {
  test('USD: it reaches exactly zero the month the cash runs out', () => {
    const p = cashRunwayProjection(1000000, 250000, '2026-12');
    assert.deepEqual(cents(p), [['2026-12', 1000000], ['2027-01', 750000], ['2027-02', 500000], ['2027-03', 250000], ['2027-04', 0]]);
    assert.deepEqual([p.runsOutIn, p.beyondChart], ['2027-03', false], 'March spends the last 2,500.00');
  });
  test('USD: a burn that does not divide the cash draws the first month below zero, so the line crosses the axis', () => {
    const p = cashRunwayProjection(1000000, 300000, '2026-12');
    assert.deepEqual(cents(p), [['2026-12', 1000000], ['2027-01', 700000], ['2027-02', 400000], ['2027-03', 100000], ['2027-04', -200000]]);
    assert.equal(p.runsOutIn, '2027-03', 'March starts with 1,000.00 and spends 3,000.00: the cash runs out during March, not April');
  });
  test('JPY: whole yen, ¥1 left is still a month with cash', () => {
    const p = cashRunwayProjection(1000000, 333333, '2026-12');
    assert.deepEqual(cents(p), [['2026-12', 1000000], ['2027-01', 666667], ['2027-02', 333334], ['2027-03', 1], ['2027-04', -333332]]);
    assert.equal(p.runsOutIn, '2027-03');
  });
  test('KWD: cash that outlasts the chart stops after 36 months and says so', () => {
    const p = cashRunwayProjection(120000, 1000, '2026-12');
    assert.equal(p.points.length, RUNWAY_MAX_MONTHS + 1);
    assert.deepEqual(p.points.at(-1), { id: '2029-12', label: '2029-12', cents: 84000 }); // 120,000 − 36 × 1,000
    assert.deepEqual([p.runsOutIn, p.beyondChart], [null, true]);
  });
  test('no cash, no spending or a broken month: no projection', () => {
    for (const p of [cashRunwayProjection(0, 1000, '2026-12'), cashRunwayProjection(-5, 1000, '2026-12'), cashRunwayProjection(1000, 0, '2026-12'), cashRunwayProjection(1000, 10, '2026-13x'), cashRunwayProjection(Number.NaN, 10, '2026-12')]) {
      assert.deepEqual(p, { points: [], runsOutIn: null, beyondChart: false });
    }
  });
});

describe('D-55 on the charts dashboard', () => {
  test('the chart lists the months and says when the cash runs out, in dollars', () => {
    render(<CashRunwayChart totalCashCents={1000000} avgBurnCents={300000} startMonth="2026-12" currency="USD" />);
    assert.equal(screen.getByTestId('cash-runway-summary').textContent, 'At $3,000.00 a month, the $10,000.00 in the bank runs out in March 2027. It assumes spending stays at the average and no money comes in.');
    const chart = screen.getByRole('region', { name: 'Cash runway' });
    fireEvent.click(screen.getByRole('button', { name: 'Table' }));
    for (const text of ['2026-12', '$10,000.00', '2027-03', '$1,000.00', '2027-04', '-$2,000.00']) assert.ok(chart.textContent?.includes(text), text);
  });
  test('Hebrew, in yen: the title, the series, the month and the sentence follow the language (CodeRabbit on #1170)', () => {
    // by hand: March starts with ¥1,000,000 − 3 × ¥300,000 = ¥100,000 and spends ¥300,000, so the cash runs out in March 2027
    useUIStore.setState({ language: 'he' });
    try {
      render(<CashRunwayChart totalCashCents={1000000} avgBurnCents={300000} startMonth="2026-12" currency="JPY" />);
      const summary = screen.getByTestId('cash-runway-summary').textContent || '';
      assert.match(summary, /^בקצב של .*300,000 לחודש, ה-.*1,000,000 שבבנק ייגמרו במרץ 2027\. החישוב מניח/);
      assert.ok(summary.includes('¥') || summary.includes('JP¥') || summary.includes('￥'), summary);
      assert.ok(screen.getByRole('region', { name: 'לכמה זמן יספיק המזומן' }));
    } finally {
      useUIStore.setState({ language: 'en' });
    }
  });
  test('no spending: it says what it needs instead of drawing a flat line', () => {
    render(<CashRunwayChart totalCashCents={1000000} avgBurnCents={0} startMonth="2026-12" currency="USD" />);
    assert.match(screen.getByTestId('cash-runway-summary').textContent || '', /^Needs a cash balance and some spending/);
  });
});
