/**
 * Frankfurter (frankfurter.dev, owner 29 Nov) is asked first: central-bank reference rates (ECB), free and
 * allowed for commercial use; it covers about 30 currencies on bank working days. A currency it does not
 * carry, or a failed call, falls back to the daily files below.
 *
 * Keyless exchange rates for /api/v1/currency when CURRENCY_API_KEY is not set (owner, 29 Nov): the free,
 * public-domain currency API published at github.com/fawazahmed0/exchange-api, daily rates since March 2024.
 * Answers in the apilayer currency_data shape the screens already read: quotes keyed `${SOURCE}${CURRENCY}`,
 * meaning 1 SOURCE = rate CURRENCY.
 */

export const FREE_FX_HOSTS = ['api.frankfurter.dev', 'cdn.jsdelivr.net', 'currency-api.pages.dev'];
/** Longest timeframe answered from the free API: one request per day. */
export const FREE_FX_MAX_DAYS = 366;
/** Days fetched at once for a timeframe, so a cold year stays well inside the 60-second function limit. */
export const FREE_FX_PARALLEL = 16;

export type DayRates = (date: string, base: string) => Promise<Record<string, number> | undefined>;
/** GET a Frankfurter path (e.g. `/v1/latest?base=USD`), the parsed JSON, or undefined when the call failed. */
export type FrankfurterGet = (path: string) => Promise<unknown>;

/** Frankfurter's path for one day ('latest' or YYYY-MM-DD) or a range (`start..end`). */
export function frankfurterPath(when: string, base: string, currencies: string[]): string {
  const q = new URLSearchParams({ base });
  if (currencies.length) q.set('symbols', currencies.join(','));
  return `/v1/${when}?${q.toString()}`;
}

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
  const source = String(query.source ?? 'USD').toUpperCase();
  const currencies = String(query.currencies ?? '').split(',').map(c => c.trim().toUpperCase()).filter(Boolean);
  if (!CODE.test(source) || currencies.some(c => !CODE.test(c))) return failure('Currency codes must be three letters.');

  if (endpoint === 'live' || endpoint === 'historical') {
    const date = endpoint === 'live' ? 'latest' : String(query.date ?? '');
    if (endpoint === 'historical' && !ISO.test(date)) return failure('date must be YYYY-MM-DD.');
    // Frankfurter first; on a weekend or holiday it answers with the last bank working day before it
    const fromBank = frankfurter ? cleanRates((await frankfurter(frankfurterPath(date, source, currencies)) as { rates?: unknown } | undefined)?.rates) : undefined;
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
    if (frankfurter) {
      const range = await frankfurter(frankfurterPath(`${start}..${end}`, source, currencies)) as { rates?: Record<string, unknown> } | undefined;
      const byDay = Object.entries(range?.rates ?? {}).map(([day, table]) => [day, cleanRates(table)] as const);
      if (byDay.length && byDay.every(([day, r]) => ISO.test(day) && hasAll(r, currencies))) {
        const quotes = Object.fromEntries(byDay.map(([day, r]) => [day, quotesFor(r!, source, currencies)]));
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
