/**
 * #1081: the strategic insights are shown to a person, so every amount they quote is in the book's
 * currency. Before this test they were written with a hard-coded `$` and `cents / 100`, which reads a
 * yen book's cash as a hundredth of its value and a dinar book's as ten times its value.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { StrategicEngine } from '../services/strategicEngine';
import type { AnalyticalMetrics } from '../types';

const timeSeries = Array.from({ length: 12 }, (_, i) => ({ date: `2026-01-${String(i + 1).padStart(2, '0')}`, inflow: 0, outflow: 1000 + i }));
const metrics = (kpis: Partial<AnalyticalMetrics['kpis']>) =>
  ({ kpis: { revenue: 0, expenses: 0, ...kpis }, timeSeries } as unknown as AnalyticalMetrics);

// One postable expense transaction, so the engine has something to analyse.
const transactions = [
  { id: 't1', date: '2026-01-05', payee: 'Landlord', description: 'Rent', lines: [{ id: 'l1', accountId: 'exp1', amountCents: 5000 }], status: 'posted' },
] as never[];

const runwayInsight = (insights: Array<{ title: string; description: string }>) =>
  insights.find(i => i.title === 'Capital Runway Exhaustion')?.description || '';

test('#1081 (currency): the runway insight states cash in the book\'s currency', () => {
  const data = { metrics: metrics({ revenue: 100, expenses: 500, totalCash: 123_456, runwayMonths: 3 }), projects: [] };
  const usd = runwayInsight(StrategicEngine.analyze(data, transactions, [], 'USD'));
  assert.ok(/\$1,234\.56/.test(usd), `USD keeps dollars and cents: ${usd}`);

  // ¥123,456 minor units is ¥123,456, not $1,234.56 — no cents, and not dollars.
  const jpy = runwayInsight(StrategicEngine.analyze(data, transactions, [], 'JPY'));
  assert.ok(/\u00a5123,456/.test(jpy), `JPY has no minor digits: ${jpy}`);
  assert.ok(!/1,234\.56/.test(jpy), `JPY must not be divided by 100: ${jpy}`);

  // KWD has three: 123,456 fils is KWD 123.456.
  const kwd = runwayInsight(StrategicEngine.analyze(data, transactions, [], 'KWD'));
  assert.ok(/KWD\s123\.456/.test(kwd), `KWD has three minor digits: ${kwd}`);
});

test('#1081 (currency): a caller that gives no currency still gets the USD default, not a crash', () => {
  const data = { metrics: metrics({ revenue: 100, expenses: 500, totalCash: 123_456, runwayMonths: 3 }), projects: [] };
  const text = runwayInsight(StrategicEngine.analyze(data, transactions, []));
  assert.ok(/\$1,234\.56/.test(text), `no-currency callers stay in dollars: ${text}`);
});

test('KPI-only callers skip time-series analysis instead of failing', () => {
  const data = {
    metrics: { kpis: { revenue: 100, expenses: 500, prevExpenses: 400, totalCash: 123_456, runwayMonths: 3 } } as unknown as AnalyticalMetrics,
    projects: [],
  };
  const insights = StrategicEngine.analyze(data, transactions, [], 'USD');

  assert.ok(runwayInsight(insights), 'KPI-based analysis still produces the available runway insight');
  assert.equal(data.metrics.kpis.monteCarloRunway, undefined, 'without a time series, no simulation result is manufactured');
});
