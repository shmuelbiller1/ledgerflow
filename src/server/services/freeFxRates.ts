/**
 * Frankfurter (frankfurter.dev, owner 29 Nov) is asked first: official central-bank rates, free and allowed for
 * commercial use: the Bank of Israel when shekels are involved, then the ECB, then Frankfurter's blend of about
 * 200 currencies. A currency none of them carries, or a failed call, falls back to the daily files below.
 *
 * Keyless exchange rates for /api/v1/currency when CURRENCY_API_KEY is not set (owner, 29 Nov): the free,
 * public-domain currency API published at github.com/fawazahmed0/exchange-api, daily rates since March 2024.
 * Answers in the apilayer currency_data shape the screens already read: quotes keyed `${SOURCE}${CURRENCY}`,
 * meaning 1 SOURCE = rate CURRENCY.
 */

import { safeFetch } from '../utils/safeFetch';
import { guardEffect } from './sandboxEffects';

export const FREE_FX_HOSTS = ['api.frankfurter.dev', 'cdn.jsdelivr.net', 'currency-api.pages.dev'];
/** Longest timeframe answered from the free API: one request per day. */
export const FREE_FX_MAX_DAYS = 366;
/** Days fetched at once for a timeframe, so a cold year stays well inside the 60-second function limit. */
export const FREE_FX_PARALLEL = 16;

export type DayRates = (date: string, base: string) => Promise<Record<string, number> | undefined>;
/** GET a Frankfurter path (e.g. `/v2/rates?providers=ecb&base=USD`), the parsed JSON, or undefined when the call failed. */
export type FrankfurterGet = (path: string) => Promise<unknown>;

/** Test seams for the consolidation lookup; production calls use safeFetch and the system clock. */
export interface FreeFxLookupDeps {
  now?: () => number;
  frankfurter?: FrankfurterGet;
  dayRates?: DayRates;
}

/** Free, safe consolidation rate lookup: Frankfurter central-bank sources first, daily file mirrors second. */
const consolidationFxCache = new Map<string, { expires: number; rate: number }>();

function isRealIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

export async function lookupFreeFxRate(fromInput: string, toInput: string, date = 'latest', deps: FreeFxLookupDeps = {}): Promise<number | undefined> {
  const from = fromInput.trim().toUpperCase(), to = toInput.trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(from) || !/^[A-Z]{3}$/.test(to) || (date !== 'latest' && !isRealIsoDate(date))) return undefined;
  if (from === to) return 1;
  const now = deps.now ?? (() => Date.now());
  const cacheKey = `${date}:${from}:${to}`;
  const cached = consolidationFxCache.get(cacheKey);
  if (cached && cached.expires > now()) return cached.rate;
  guardEffect({ kind: 'exchange-rate', action: 'fetch', target: `${from}/${to}${date === 'latest' ? '' : `@${date}`}` });
  const frankfurter: FrankfurterGet = deps.frankfurter ?? (async path => {
    const response = await safeFetch(`https://api.frankfurter.dev${path}`, { allowedHostnames: FREE_FX_HOSTS });
    if (!response.ok) return undefined;
    return response.json().catch(() => undefined);
  });
  const dayRates: DayRates = deps.dayRates ?? (async (day, base) => {
    for (const url of freeFxUrls(day, base)) {
      try {
        const response = await safeFetch(url, { allowedHostnames: FREE_FX_HOSTS });
        if (!response.ok) continue;
        const rates = ratesFromFile(await response.json().catch(() => undefined), base);
        if (rates) return rates;
      } catch { /* try the next allow-listed mirror */ }
    }
    return undefined;
  });
  const endpoint = date === 'latest' ? 'live' : 'historical';
  const answer = await freeCurrencyAnswer(endpoint, { source: from, currencies: to, ...(date === 'latest' ? {} : { date }) }, dayRates, frankfurter) as { success?: boolean; quotes?: Record<string, number> };
  const rate = answer?.success ? answer.quotes?.[`${from}${to}`] : undefined;
  if (typeof rate !== 'number' || !Number.isFinite(rate) || rate <= 0) return undefined;
  if (consolidationFxCache.size >= 2_000) consolidationFxCache.delete(consolidationFxCache.keys().next().value!);
  // Same policy as the currency route: latest and dates within the last week can still change, so
  // cache them six hours; older dates are settled history and stay cached for a year.
  const fetchedAt = now();
  const recent = new Date(fetchedAt - 7 * 86_400_000).toISOString().slice(0, 10);
  const ttlMs = date === 'latest' || date >= recent ? 6 * 60 * 60_000 : 365 * 24 * 60 * 60_000;
  consolidationFxCache.set(cacheKey, { rate, expires: fetchedAt + ttlMs });
  return rate;
}

/**
 * When shekels are involved the Bank of Israel representative rate is the official one (VAT and accounting in
 * Israel), so it is asked first through Frankfurter's provider route; the answer is a list of rows.
 */
export function v2Path(provider: string | undefined, base: string, currencies: string[], when: { date?: string; from?: string; to?: string }): string {
  const q = new URLSearchParams(provider ? { providers: provider, base } : { base });
  if (currencies.length) q.set('quotes', currencies.join(','));
  for (const [k, v] of Object.entries(when)) if (v && v !== 'latest') q.set(k, v);
  return `/v2/rates?${q.toString()}`;
}

/** Frankfurter v2 rows ({ date, base, quote, rate }) grouped by day. */
export function boiByDay(payload: unknown): Record<string, Record<string, number>> {
  const out: Record<string, Record<string, number>> = {};
  if (!Array.isArray(payload)) return out;
  for (const row of payload as Array<Record<string, unknown>>) {
    const { date, quote, rate } = row;
    if (typeof date === 'string' && ISO.test(date) && typeof quote === 'string' && typeof rate === 'number' && Number.isFinite(rate) && rate > 0) {
      (out[date] ??= {})[quote.toUpperCase()] = rate;
    }
  }
  return out;
}

const usesShekel = (source: string, currencies: string[]) => source === 'ILS' || currencies.includes('ILS');
/** Most official first: Bank of Israel for shekels, then the ECB (about 45 currencies), then Frankfurter's blend (about 200). */
const providersFor = (source: string, currencies: string[]) =>
  // no currencies named means "all of them": only the blend has the full list (Codex #1064)
  currencies.length ? [...(usesShekel(source, currencies) ? ['boi'] : []), 'ecb', undefined] : [undefined];

function cleanRates(table: unknown): Record<string, number> | undefined {
  if (!table || typeof table !== 'object') return undefined;
  const out: Record<string, number> = {};
  for (const [code, rate] of Object.entries(table as Record<string, unknown>)) {
    if (typeof rate === 'number' && Number.isFinite(rate) && rate > 0) out[code.toUpperCase()] = rate;
  }
  return out;
}

const hasAll = (rates: Record<string, number> | undefined, currencies: string[]) =>
  Boolean(rates) && (currencies.length ? currencies.every(c => rates![c] !== undefined) : Object.keys(rates!).length > 0);

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const CODE = /^[A-Za-z]{3}$/;

/** The two published mirrors for one day ('latest' or YYYY-MM-DD), base in lower case. */
export function freeFxUrls(date: string, base: string): string[] {
  const b = base.toLowerCase();
  return [
    `https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@${date}/v1/currencies/${b}.min.json`,
    `https://${date}.currency-api.pages.dev/v1/currencies/${b}.min.json`,
  ];
}

/** Picks the base's rate table out of a published file ({ date, usd: { eur: 0.92, ... } }). */
export function ratesFromFile(payload: unknown, base: string): Record<string, number> | undefined {
  return cleanRates((payload as Record<string, unknown> | null)?.[base.toLowerCase()]);
}

function quotesFor(rates: Record<string, number>, source: string, currencies: string[]): Record<string, number> {
  const quotes: Record<string, number> = {};
  for (const c of currencies.length ? currencies : Object.keys(rates)) {
    const rate = rates[c];
    if (rate !== undefined) quotes[`${source}${c}`] = rate;
  }
  return quotes;
}

const failure = (info: string) => ({ success: false, error: { code: 400, info } });

function daysBetween(start: string, end: string): string[] | undefined {
  const from = Date.parse(`${start}T00:00:00Z`), to = Date.parse(`${end}T00:00:00Z`);
  if (!Number.isFinite(from) || !Number.isFinite(to) || to < from) return undefined;
  const count = Math.round((to - from) / 86_400_000) + 1;
  if (count > FREE_FX_MAX_DAYS) return undefined;
  return Array.from({ length: count }, (_, i) => new Date(from + i * 86_400_000).toISOString().slice(0, 10));
}

/** One currency endpoint (live, historical, timeframe) answered from the free API; others are not offered. */
export async function freeCurrencyAnswer(endpoint: string, query: Record<string, unknown>, dayRates: DayRates,
  frankfurter?: FrankfurterGet): Promise<unknown> {
  // currency-fixed: USD (the rate service's own default source)
  const source = String(query.source ?? 'USD').toUpperCase();
  const currencies = String(query.currencies ?? '').split(',').map(c => c.trim().toUpperCase()).filter(Boolean);
  if (!CODE.test(source) || currencies.some(c => !CODE.test(c))) return failure('Currency codes must be three letters.');

  if (endpoint === 'live' || endpoint === 'historical') {
    const date = endpoint === 'live' ? 'latest' : String(query.date ?? '');
    if (endpoint === 'historical' && !ISO.test(date)) return failure('date must be YYYY-MM-DD.');
    // Frankfurter first; on a weekend or holiday it answers with the last bank working day before it
    let fromBank: Record<string, number> | undefined;
    for (const provider of frankfurter ? providersFor(source, currencies) : []) {
      // a provider answers each currency with its latest observation, and those dates can differ (a weekend,
      // a holiday): keep the latest rate per currency, not only the latest day (Codex #1064)
      const days = Object.entries(boiByDay(await frankfurter!(v2Path(provider, source, currencies, { date }))));
      fromBank = days.length ? Object.assign({}, ...days.sort(([a], [b]) => a.localeCompare(b)).map(([, r]) => r)) : undefined;
      if (hasAll(fromBank, currencies)) break;
    }
    const rates = hasAll(fromBank, currencies) ? fromBank : await dayRates(date, source);
    if (!rates) return failure(`No rates published for ${source} on ${date}.`);
    return endpoint === 'live'
      ? { success: true, source, quotes: quotesFor(rates, source, currencies) }
      : { success: true, historical: true, date, source, quotes: quotesFor(rates, source, currencies) };
  }

  if (endpoint === 'timeframe') {
    const start = String(query.start_date ?? ''), end = String(query.end_date ?? '');
    const days = ISO.test(start) && ISO.test(end) ? daysBetween(start, end) : undefined;
    if (!days) return failure(`start_date and end_date must be YYYY-MM-DD, in order, at most ${FREE_FX_MAX_DAYS} days.`);
    // Frankfurter answers a range in one call, bank working days only (weekends are not missing days)
    for (const provider of frankfurter ? providersFor(source, currencies) : []) {
      const byDay = Object.entries(boiByDay(await frankfurter!(v2Path(provider, source, currencies, { from: start, to: end }))));
      if (byDay.length && byDay.every(([, r]) => hasAll(r, currencies))) {
        const quotes = Object.fromEntries(byDay.map(([day, r]) => [day, quotesFor(r, source, currencies)]));
        return { success: true, timeframe: true, start_date: start, end_date: end, source, quotes };
      }
    }
    // the daily files publish every calendar day, so a missing day is a failed fetch: refuse the whole period rather
    // than let the report average the days that happened to arrive
    const quotes: Record<string, Record<string, number>> = {};
    const missing: string[] = [];
    for (let i = 0; i < days.length; i += FREE_FX_PARALLEL) {
      const batch = days.slice(i, i + FREE_FX_PARALLEL);
      const results = await Promise.all(batch.map(day => dayRates(day, source)));
      results.forEach((rates, j) => { if (rates) quotes[batch[j]] = quotesFor(rates, source, currencies); else missing.push(batch[j]); });
    }
    if (missing.length) return failure(`Rates could not be fetched for ${missing.length} day(s), first ${missing[0]}; try again.`);
    return { success: true, timeframe: true, start_date: start, end_date: end, source, quotes };
  }

  return failure(`${endpoint} needs CURRENCY_API_KEY.`);
}
