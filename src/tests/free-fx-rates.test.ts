import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FREE_FX_MAX_DAYS, FREE_FX_PARALLEL, freeCurrencyAnswer, freeFxUrls, ratesFromFile, type DayRates } from '../server/services/freeFxRates';
import { rateFromQuote } from '../lib/translationRates';

// the published file shape: { date, usd: { eur: ..., ils: ... } }
const files: Record<string, unknown> = {
  'latest:usd': { date: '2026-11-29', usd: { eur: 0.9, ils: 3.7, btc: 0.00001 } },
  '2026-03-02:usd': { date: '2026-03-02', usd: { eur: 0.92, ils: 3.6 } },
  '2026-03-03:usd': { date: '2026-03-03', usd: { eur: 0.93, ils: 3.61 } },
};
const calls: string[] = [];
const dayRates: DayRates = async (date, base) => {
  calls.push(`${date}:${base}`);
  return ratesFromFile(files[`${date}:${base.toLowerCase()}`], base);
};

test('mirror URLs for a day and base', () => {
  assert.deepEqual(freeFxUrls('2026-03-02', 'USD'), [
    'https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@2026-03-02/v1/currencies/usd.min.json',
    'https://2026-03-02.currency-api.pages.dev/v1/currencies/usd.min.json',
  ]);
});

test('ratesFromFile keeps positive numbers, upper-cases codes, refuses a missing base', () => {
  assert.deepEqual(ratesFromFile({ usd: { eur: 0.9, bad: 'x', zero: 0 } }, 'USD'), { EUR: 0.9 });
  assert.equal(ratesFromFile({ eur: {} }, 'USD'), undefined);
  assert.equal(ratesFromFile(null, 'USD'), undefined);
});

test('historical answers in the apilayer shape the screens read (1 SOURCE = rate CURRENCY)', async () => {
  const answer = await freeCurrencyAnswer('historical', { date: '2026-03-02', source: 'usd', currencies: 'EUR,ILS' }, dayRates) as {
    success: boolean; historical: boolean; quotes: Record<string, number> };
  assert.deepEqual(answer, { success: true, historical: true, date: '2026-03-02', source: 'USD', quotes: { USDEUR: 0.92, USDILS: 3.6 } });
  // the screens read it as 1 EUR = 1/0.92 USD
  assert.equal(rateFromQuote(answer.quotes, 'USD', 'EUR'), 1.086957);
});

test('live uses the latest file; no currencies lists them all', async () => {
  const answer = await freeCurrencyAnswer('live', { source: 'USD' }, dayRates) as { quotes: Record<string, number> };
  assert.deepEqual(answer.quotes, { USDEUR: 0.9, USDILS: 3.7, USDBTC: 0.00001 });
});

test('timeframe gives one quote set per day', async () => {
  calls.length = 0;
  const answer = await freeCurrencyAnswer('timeframe', { start_date: '2026-03-02', end_date: '2026-03-03', source: 'USD', currencies: 'EUR' }, dayRates);
  assert.deepEqual(answer, { success: true, timeframe: true, start_date: '2026-03-02', end_date: '2026-03-03', source: 'USD',
    quotes: { '2026-03-02': { USDEUR: 0.92 }, '2026-03-03': { USDEUR: 0.93 } } });
  assert.deepEqual(calls, ['2026-03-02:USD', '2026-03-03:USD']);
});

test('timeframe refuses the period when any day fails, so no average is built from part of it (Codex #1064)', async () => {
  const answer = await freeCurrencyAnswer('timeframe', { start_date: '2026-03-02', end_date: '2026-03-04', source: 'USD', currencies: 'EUR' }, dayRates) as { success: boolean; error?: { info: string } };
  assert.equal(answer.success, false);
  assert.match(answer.error?.info ?? '', /1 day\(s\), first 2026-03-04/);
});

test('a year is fetched a batch at a time, not one day after another (Codex #1064)', async () => {
  let inFlight = 0, peak = 0;
  const slow: DayRates = async () => { inFlight++; peak = Math.max(peak, inFlight); await new Promise(r => setTimeout(r, 1)); inFlight--; return { EUR: 0.9 }; };
  const answer = await freeCurrencyAnswer('timeframe', { start_date: '2025-01-01', end_date: '2025-12-31', source: 'USD', currencies: 'EUR' }, slow) as { quotes: Record<string, unknown> };
  assert.equal(Object.keys(answer.quotes).length, 365);
  assert.equal(peak, FREE_FX_PARALLEL);
});

test('bad input and too-long ranges are refused without fetching', async () => {
  calls.length = 0;
  const bad = async (endpoint: string, q: Record<string, unknown>) => (await freeCurrencyAnswer(endpoint, q, dayRates) as { success: boolean }).success;
  assert.equal(await bad('historical', { date: '2026/03/02', source: 'USD' }), false);
  assert.equal(await bad('historical', { date: '2026-03-02', source: 'US' }), false);
  assert.equal(await bad('live', { source: 'USD', currencies: 'EUR,../x' }), false);
  assert.equal(await bad('timeframe', { start_date: '2026-03-05', end_date: '2026-03-02' }), false);
  const end = new Date(Date.UTC(2025, 0, 1) + FREE_FX_MAX_DAYS * 86_400_000).toISOString().slice(0, 10);
  assert.equal(await bad('timeframe', { start_date: '2025-01-01', end_date: end }), false);
  assert.equal(await bad('convert', { source: 'USD' }), false);
  assert.deepEqual(calls, []);
});

test('a day with no published file is a clear failure, not a zero rate', async () => {
  const answer = await freeCurrencyAnswer('historical', { date: '2020-01-01', source: 'USD', currencies: 'EUR' }, dayRates) as { success: boolean };
  assert.equal(answer.success, false);
});

// Frankfurter (owner 29 Nov): asked first, ECB reference rates; the daily files are the fallback
const bank: Record<string, unknown> = {
  '/v1/2026-03-02?base=USD&symbols=EUR%2CILS': { amount: 1, base: 'USD', date: '2026-03-02', rates: { EUR: 0.921, ILS: 3.65 } },
  '/v1/latest?base=USD&symbols=EUR': { amount: 1, base: 'USD', date: '2026-11-27', rates: { EUR: 0.95 } },
  '/v1/2026-03-06..2026-03-09?base=USD&symbols=EUR': { amount: 1, base: 'USD', start_date: '2026-03-06', end_date: '2026-03-09',
    rates: { '2026-03-06': { EUR: 0.93 }, '2026-03-09': { EUR: 0.94 } } },
};
const asked: string[] = [];
const frankfurter = async (path: string) => { asked.push(path); return bank[path]; };

test('Frankfurter answers first when it carries every asked currency', async () => {
  calls.length = 0;
  const answer = await freeCurrencyAnswer('historical', { date: '2026-03-02', source: 'USD', currencies: 'EUR,ILS' }, dayRates, frankfurter) as { quotes: Record<string, number> };
  assert.deepEqual(answer.quotes, { USDEUR: 0.921, USDILS: 3.65 });
  assert.deepEqual(calls, [], 'the daily files are not asked');
  const live = await freeCurrencyAnswer('live', { source: 'USD', currencies: 'EUR' }, dayRates, frankfurter) as { quotes: Record<string, number> };
  assert.deepEqual(live.quotes, { USDEUR: 0.95 });
});

test('a currency Frankfurter does not carry, or a failed call, falls back to the daily files', async () => {
  calls.length = 0;
  const answer = await freeCurrencyAnswer('historical', { date: '2026-03-03', source: 'USD', currencies: 'EUR' }, dayRates, frankfurter) as { quotes: Record<string, number> };
  assert.deepEqual(answer.quotes, { USDEUR: 0.93 });
  assert.deepEqual(calls, ['2026-03-03:USD']);
});

test('a Frankfurter range is one call and its weekends are not missing days', async () => {
  asked.length = 0; calls.length = 0;
  const answer = await freeCurrencyAnswer('timeframe', { start_date: '2026-03-06', end_date: '2026-03-09', source: 'USD', currencies: 'EUR' }, dayRates, frankfurter);
  assert.deepEqual(answer, { success: true, timeframe: true, start_date: '2026-03-06', end_date: '2026-03-09', source: 'USD',
    quotes: { '2026-03-06': { USDEUR: 0.93 }, '2026-03-09': { USDEUR: 0.94 } } });
  assert.deepEqual(asked, ['/v1/2026-03-06..2026-03-09?base=USD&symbols=EUR']);
  assert.deepEqual(calls, []);
});
