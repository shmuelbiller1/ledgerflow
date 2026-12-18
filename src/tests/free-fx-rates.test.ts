import { test } from 'node:test';
import assert from 'node:assert/strict';
import { boiByDay, v2Path, FREE_FX_MAX_DAYS, FREE_FX_PARALLEL, freeCurrencyAnswer, freeFxUrls, lookupFreeFxRate, ratesFromFile, type DayRates } from '../server/services/freeFxRates';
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

// Frankfurter (owner 29 Nov), real answers from 2 and 6–9 March 2026: Bank of Israel for shekels, then the ECB,
// then Frankfurter's blend; the daily files only when none of them has the currency
const row = (date: string, quote: string, rate: number) => ({ date, base: 'USD', quote, rate });
const bank: Record<string, unknown> = {
  [v2Path('boi', 'USD', ['ILS'], { date: '2026-03-02' })]: [row('2026-03-02', 'ILS', 3.073)],
  [v2Path('boi', 'USD', ['ILS'], { from: '2026-03-06', to: '2026-03-09' })]: [row('2026-03-06', 'ILS', 3.077), row('2026-03-09', 'ILS', 3.115)],
  [v2Path('ecb', 'USD', ['EUR'], { date: '2026-03-02' })]: [row('2026-03-02', 'EUR', 0.85485)],
  [v2Path('ecb', 'USD', ['AED'], { date: '2026-03-02' })]: [],
  [v2Path(undefined, 'USD', ['AED'], { date: '2026-03-02' })]: [row('2026-03-02', 'AED', 3.6725)],
  [v2Path('ecb', 'USD', ['EUR'], { from: '2026-03-06', to: '2026-03-09' })]: [row('2026-03-06', 'EUR', 0.86498), row('2026-03-09', 'EUR', 0.86543)],
  [v2Path('ecb', 'USD', ['EUR'], { date: 'latest' })]: [row('2026-11-27', 'EUR', 0.95)],
};
const asked: string[] = [];
const frankfurter = async (path: string) => { asked.push(path); return bank[path]; };
const ask = async (endpoint: string, q: Record<string, unknown>) => freeCurrencyAnswer(endpoint, q, dayRates, frankfurter) as Promise<{ quotes: Record<string, unknown> }>;

test('shekels use the Bank of Israel representative rate first', async () => {
  asked.length = 0; calls.length = 0;
  assert.deepEqual((await ask('historical', { date: '2026-03-02', source: 'USD', currencies: 'ILS' })).quotes, { USDILS: 3.073 });
  assert.deepEqual(asked, ['/v2/rates?providers=boi&base=USD&quotes=ILS&date=2026-03-02']);
  assert.deepEqual((await ask('timeframe', { start_date: '2026-03-06', end_date: '2026-03-09', source: 'USD', currencies: 'ILS' })).quotes,
    { '2026-03-06': { USDILS: 3.077 }, '2026-03-09': { USDILS: 3.115 } });
  assert.deepEqual(calls, [], 'the daily files are not asked');
});

test('other currencies use the ECB, without asking the Bank of Israel', async () => {
  asked.length = 0;
  assert.deepEqual((await ask('historical', { date: '2026-03-02', source: 'USD', currencies: 'EUR' })).quotes, { USDEUR: 0.85485 });
  assert.deepEqual(asked, ['/v2/rates?providers=ecb&base=USD&quotes=EUR&date=2026-03-02']);
  assert.deepEqual((await ask('live', { source: 'USD', currencies: 'EUR' })).quotes, { USDEUR: 0.95 });
  assert.equal(asked.at(-1), '/v2/rates?providers=ecb&base=USD&quotes=EUR', 'latest has no date');
});

test('a currency the ECB lacks comes from Frankfurter\'s blend', async () => {
  asked.length = 0; calls.length = 0;
  assert.deepEqual((await ask('historical', { date: '2026-03-02', source: 'USD', currencies: 'AED' })).quotes, { USDAED: 3.6725 });
  assert.deepEqual(asked, ['/v2/rates?providers=ecb&base=USD&quotes=AED&date=2026-03-02', '/v2/rates?base=USD&quotes=AED&date=2026-03-02']);
  assert.deepEqual(calls, []);
});

test('when Frankfurter has nothing, the daily files answer', async () => {
  calls.length = 0;
  assert.deepEqual((await ask('historical', { date: '2026-03-03', source: 'USD', currencies: 'EUR' })).quotes, { USDEUR: 0.93 });
  assert.deepEqual(calls, ['2026-03-03:USD']);
});

test('a range is one call per provider and weekends are not missing days', async () => {
  asked.length = 0; calls.length = 0;
  assert.deepEqual((await ask('timeframe', { start_date: '2026-03-06', end_date: '2026-03-09', source: 'USD', currencies: 'EUR' })).quotes,
    { '2026-03-06': { USDEUR: 0.86498 }, '2026-03-09': { USDEUR: 0.86543 } });
  assert.deepEqual(asked, ['/v2/rates?providers=ecb&base=USD&quotes=EUR&from=2026-03-06&to=2026-03-09']);
  assert.deepEqual(calls, []);
});

test('no currencies named asks the full blend, not the ECB subset (Codex #1064)', async () => {
  const seen: string[] = [];
  const all = async (path: string) => { seen.push(path); return [row('2026-03-02', 'EUR', 0.85), row('2026-03-02', 'AED', 3.6725)]; };
  const answer = await freeCurrencyAnswer('historical', { date: '2026-03-02', source: 'USD' }, dayRates, all) as { quotes: Record<string, number> };
  assert.deepEqual(answer.quotes, { USDEUR: 0.85, USDAED: 3.6725 });
  assert.deepEqual(seen, ['/v2/rates?base=USD&date=2026-03-02']);
});

test('currencies observed on different days are all kept, the latest rate of each (Codex #1064)', async () => {
  const mixed = async () => [row('2026-11-26', 'EUR', 0.94), row('2026-11-27', 'EUR', 0.95), row('2026-11-29', 'AED', 3.6725)];
  const answer = await freeCurrencyAnswer('live', { source: 'USD' }, dayRates, mixed) as { quotes: Record<string, number> };
  assert.deepEqual(answer.quotes, { USDEUR: 0.95, USDAED: 3.6725 });
});

test('boiByDay ignores malformed rows', () => {
  assert.deepEqual(boiByDay([{ date: '2026-03-02', quote: 'usd', rate: 0.325 }, { date: 'x', quote: 'EUR', rate: 1 }, { date: '2026-03-02', quote: 'EUR', rate: -1 }]), { '2026-03-02': { USD: 0.325 } });
  assert.deepEqual(boiByDay({ message: 'not found' }), {});
});

test('consolidation FX lookup rejects impossible historical dates before fetching', async () => {
  assert.equal(await lookupFreeFxRate('EUR', 'USD', '2026-02-30'), undefined);
  assert.equal(await lookupFreeFxRate('EUR', 'USD', '2026-13-01'), undefined);
  assert.equal(await lookupFreeFxRate('usd', 'USD', 'latest'), 1, 'identity conversion needs no external quote');
});

test('recent dated FX quotes refresh after six hours while older history stays cached (Codex P1)', async () => {
  let clock = Date.parse('2040-05-10T08:00:00.000Z');
  let rate = 10.5;
  let calls = 0;
  const recent = () => lookupFreeFxRate('CHF', 'SEK', '2040-05-10', {
    now: () => clock,
    frankfurter: async () => { calls++; return [{ date: '2040-05-09', base: 'CHF', quote: 'SEK', rate }]; },
    dayRates: async () => undefined,
  });
  assert.equal(await recent(), 10.5);
  rate = 11.25;
  clock += 2 * 86_400_000;
  assert.equal(await recent(), 11.25, 'a recent date is refetched after the six-hour TTL');
  assert.equal(calls, 2);

  let oldClock = Date.parse('2040-05-10T08:00:00.000Z');
  let oldRate = 0.8;
  let oldCalls = 0;
  const old = () => lookupFreeFxRate('AUD', 'NZD', '2030-01-02', {
    now: () => oldClock,
    frankfurter: async () => { oldCalls++; return [{ date: '2030-01-02', base: 'AUD', quote: 'NZD', rate: oldRate }]; },
    dayRates: async () => undefined,
  });
  assert.equal(await old(), 0.8);
  oldRate = 0.9;
  oldClock += 2 * 86_400_000;
  assert.equal(await old(), 0.8, 'an old date is still cached for a year');
  assert.equal(oldCalls, 1);
});
