import express from 'express';
import crypto from 'crypto';
import { getDb } from '../db/firestore';
import { safeFetch } from '../utils/safeFetch';
import { errorMessage, requestUser } from '../auth/requestUser';
import { addressQuery, lookupAddressRate, OPENTAXRATE_HOST, type OpenTaxRateGet } from '../services/openTaxRate';
import { FREE_FX_HOSTS, freeCurrencyAnswer, freeFxUrls, ratesFromFile } from '../services/freeFxRates';

/**
 * Currency rates and tax-rate lookups from apilayer.com, cached in external_api_cache (moved out of
 * server.ts, F-01). Mounted with sign-in at /api/v1/currency and /api/v1/tax. Without CURRENCY_API_KEY
 * the live, historical and timeframe rates come from the free public currency API; the rest answer 503.
 */
export const currencyRouter = express.Router();
export const taxDataRouter = express.Router();

function sendError(res: express.Response, message: string, status: number, details?: unknown) {
  res.status(status).json({ status: 'error', message, ...(details ? { details } : {}) });
}

/** GET through the cache: a stored answer younger than ttlMs, otherwise the API (errors aren't cached). */
async function fetchWithCache(url: string, headers: Record<string, string>, cacheKey: string, ttlMs: number,
  allowedHostnames: string[] = ['api.apilayer.com']): Promise<unknown> {
  const cacheRef = getDb().collection('external_api_cache').doc(cacheKey);
  const snap = await cacheRef.get();
  const cached = snap.exists ? snap.data() : undefined;
  if (cached && Date.now() - (cached.timestamp || 0) < ttlMs) return cached.payload;

  const response = await safeFetch(url, { method: 'GET', headers, allowedHostnames });
  if (!response.ok) throw new Error(`API responded with ${response.status}: ${await response.text()}`);
  const payload = await response.json() as { success?: boolean };
  if (payload.success === false) return payload; // an application-level error: don't cache
  try {
    await cacheRef.set({ timestamp: Date.now(), payload });
  } catch (err) {
    console.error('Cache save error:', err);
  }
  return payload;
}

const urlKey = (url: string) => crypto.createHash('sha256').update(url).digest('hex');

currencyRouter.get('/:endpoint', async (req, res) => {
  try {
    const { endpoint } = req.params;
    if (!['list', 'live', 'convert', 'historical', 'timeframe', 'change'].includes(endpoint)) {
      return sendError(res, 'Invalid currency API endpoint', 400);
    }
    const apiKey = process.env.CURRENCY_API_KEY;
    if (!apiKey) {
      // no key: today's and past daily rates from the free public currency API (freeFxRates.ts)
      if (!['live', 'historical', 'timeframe'].includes(endpoint)) {
        return sendError(res, 'Currency rates are not set up yet (CURRENCY_API_KEY)', 503);
      }
      return res.json(await freeCurrencyAnswer(endpoint, req.query as Record<string, unknown>, freeDayRates, frankfurterGet));
    }
    const url = `https://api.apilayer.com/currency_data/${endpoint}?${new URLSearchParams(req.query as Record<string, string>).toString()}`;
    // live rates for 6 hours; history and the currency list don't change
    const ttlMs = ['historical', 'list', 'timeframe'].includes(endpoint) ? 1000 * 60 * 60 * 24 * 365 : 1000 * 60 * 60 * 6;
    res.json(await fetchWithCache(url, { apikey: apiKey }, `currency_${urlKey(url)}`, ttlMs));
  } catch (error) {
    console.error('[Currency] Proxy error:', error);
    sendError(res, 'Failed to fetch currency data', 500, errorMessage(error));
  }
});

/** A Frankfurter answer through the same cache (latest 6 hours, past dates a year); undefined when it failed. */
async function frankfurterGet(path: string): Promise<unknown> {
  const url = `https://api.frankfurter.dev${path}`;
  // a range or day within the last week can still change (today's rate, a late bank update): keep it 6 hours
  const recent = new Date(Date.now() - 7 * 86_400_000).toISOString().slice(0, 10);
  const fresh = !/[?&](date|to)=/.test(path) || (path.match(/\d{4}-\d{2}-\d{2}/g) ?? []).some(day => day >= recent);
  const ttlMs = fresh ? 1000 * 60 * 60 * 6 : 1000 * 60 * 60 * 24 * 365;
  try {
    return await fetchWithCache(url, {}, `frankfurter_${urlKey(url)}`, ttlMs, FREE_FX_HOSTS);
  } catch (err) {
    console.warn('[Currency] Frankfurter failed, using the daily files:', errorMessage(err));
    return undefined;
  }
}

/** One day's rates for a base currency from the free API, trying both mirrors; cached like the paid answers. */
async function freeDayRates(date: string, base: string): Promise<Record<string, number> | undefined> {
  const ttlMs = date === 'latest' ? 1000 * 60 * 60 * 6 : 1000 * 60 * 60 * 24 * 365;
  for (const url of freeFxUrls(date, base)) {
    try {
      const rates = ratesFromFile(await fetchWithCache(url, {}, `freefx_${urlKey(url)}`, ttlMs, FREE_FX_HOSTS), base);
      if (rates) return rates;
    } catch (err) {
      console.warn('[Currency] free rates mirror failed:', errorMessage(err));
    }
  }
  return undefined;
}

/** OpenTaxRate over the network: the status and JSON body (undefined when the body is not JSON). */
const openTaxRateGet: OpenTaxRateGet = async (path, apiKey) => {
  const response = await safeFetch(`https://${OPENTAXRATE_HOST}${path}`, { method: 'GET', headers: { 'x-api-key': apiKey }, allowedHostnames: [OPENTAXRATE_HOST] });
  let body: unknown;
  try { body = await response.json(); } catch { body = undefined; }
  return { status: response.status, body };
};

/** New (not cached) OpenTaxRate lookups one person may make per day (each costs on the shared key). */
const ADDRESS_LOOKUPS_PER_DAY = 200;

// US sales tax for a street address (OpenTaxRate, owner 29 Nov). Answers are cached per address and date:
// a dated (past) lookup for a year, today's for a week, since the states refresh their tables monthly.
// Refusals are never cached and never become a rate.
taxDataRouter.get('/address-rate', async (req, res) => {
  const q = addressQuery(req.query as Record<string, unknown>);
  if (typeof q === 'string') return sendError(res, q, 400);
  try {
    const cacheRef = getDb().collection('external_api_cache').doc(`opentaxrate_${urlKey(JSON.stringify(q))}`);
    const ttlMs = q.date && q.date < new Date().toISOString().slice(0, 10) ? 1000 * 60 * 60 * 24 * 365 : 1000 * 60 * 60 * 24 * 7;
    const snap = await cacheRef.get();
    const cached = snap.exists ? snap.data() : undefined;
    if (cached && Date.now() - (cached.timestamp || 0) < ttlMs) return res.json(cached.payload);
    // each person may make ADDRESS_LOOKUPS_PER_DAY new (uncached) lookups a day on the shared paid key
    const uid = requestUser(req).uid;
    const usageRef = getDb().collection('external_api_cache').doc(`opentaxrate_usage_${urlKey(uid)}_${new Date().toISOString().slice(0, 10)}`);
    const used = Number((await usageRef.get()).data()?.count || 0);
    if (process.env.OPENTAXRATE_API_KEY && used >= ADDRESS_LOOKUPS_PER_DAY) {
      return res.json({ ok: false, reason: 'daily-limit', message: `The daily limit of ${ADDRESS_LOOKUPS_PER_DAY} new address lookups is reached; addresses looked up before still answer. Try again tomorrow.` });
    }
    const answer = await lookupAddressRate(q, process.env.OPENTAXRATE_API_KEY, openTaxRateGet);
    if (process.env.OPENTAXRATE_API_KEY && answer.ok) {
      await usageRef.set({ timestamp: Date.now(), count: used + 1 }).catch((err: unknown) => console.error('Usage save error:', err));
    }
    if (answer.ok) await cacheRef.set({ timestamp: Date.now(), payload: answer }).catch((err: unknown) => console.error('Cache save error:', err));
    res.json(answer);
  } catch (error) {
    console.error('[Tax] address rate error:', error);
    sendError(res, 'Failed to look up the address rate', 500, errorMessage(error));
  }
});

taxDataRouter.get('/:endpoint', async (req, res) => {
  try {
    const { endpoint } = req.params;
    if (!['tax_rates', 'us_rate_list'].includes(endpoint)) return sendError(res, 'Invalid tax API endpoint', 400);
    const apiKey = process.env.TAX_API_KEY;
    if (!apiKey) return sendError(res, 'Tax rates are not set up yet (TAX_API_KEY)', 503);
    const url = `https://api.apilayer.com/tax_data/${endpoint}?${new URLSearchParams(req.query as Record<string, string>).toString()}`;
    // tax rates change rarely: 30 days
    res.json(await fetchWithCache(url, { apikey: apiKey }, `tax_${urlKey(url)}`, 1000 * 60 * 60 * 24 * 30));
  } catch (error) {
    console.error('[Tax] Proxy error:', error);
    sendError(res, 'Failed to fetch tax data', 500, errorMessage(error));
  }
});
