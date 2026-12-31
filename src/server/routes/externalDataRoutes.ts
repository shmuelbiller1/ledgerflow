import express from 'express';
import crypto from 'crypto';
import { getDb, validateWorkspaceMember } from '../db/firestore';
import { safeFetch } from '../utils/safeFetch';
import { retryWithBackoff, type RetryOptions } from '../utils/retryWithBackoff';
import { errorMessage, requestUser } from '../auth/requestUser';
import { addressQuery } from '../../areas/tax/server/openTaxRate';
import { lookupUsSalesTaxFor } from '../services/usTaxLive';
import { lookupUsSalesTaxForTool } from '../services/customerTaxAddress';
import { CommandRefusal } from '../utils/commandExecutor';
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

/**
 * F-27 (Codex on #1122): a provider with a fallback after it is asked once — the next provider is its retry, and
 * retrying each one in a chain (Frankfurter's three, then the two daily-file mirrors) would spend the 60-second
 * function limit before the fallback that works is reached. Only a provider with nothing behind it retries.
 */
export const RETRY_ALONE = { attempts: 3, baseDelayMs: 250, maxDelayMs: 2_000, budgetMs: 20_000 } as const;
export const RETRY_IN_CHAIN = { attempts: 1 } as const;

/** GET through the cache: a stored answer younger than ttlMs, otherwise the API (errors aren't cached). */
async function fetchWithCache(url: string, headers: Record<string, string>, cacheKey: string, ttlMs: number,
  allowedHostnames: string[] = ['api.apilayer.com'], retry: RetryOptions = RETRY_ALONE): Promise<unknown> {
  const cacheRef = getDb().collection('external_api_cache').doc(cacheKey);
  const snap = await cacheRef.get();
  const cached = snap.exists ? snap.data() : undefined;
  if (cached && Date.now() - (cached.timestamp || 0) < ttlMs) return cached.payload;

  // F-27: a GET of rates or tax tables is safe to repeat; a dropped connection, timeout, 429 or 5xx is asked again
  // with backoff (two retries, within 20 s) unless a fallback follows; a refusal (4xx) or blocked address is final
  const payload = await retryWithBackoff(async () => {
    const response = await safeFetch(url, { method: 'GET', headers, allowedHostnames });
    if (!response.ok) throw Object.assign(new Error(`API responded with ${response.status}: ${await response.text()}`), { status: response.status });
    return await response.json() as { success?: boolean };
  }, retry);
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
    return await fetchWithCache(url, {}, `frankfurter_${urlKey(url)}`, ttlMs, FREE_FX_HOSTS, RETRY_IN_CHAIN);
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
      const rates = ratesFromFile(await fetchWithCache(url, {}, `freefx_${urlKey(url)}`, ttlMs, FREE_FX_HOSTS, RETRY_IN_CHAIN), base);
      if (rates) return rates;
    } catch (err) {
      console.warn('[Currency] free rates mirror failed:', errorMessage(err));
    }
  }
  return undefined;
}

// US sales tax for a street address (issue #1067): cache, then OpenTaxRate's free tier, then the paid key within
// its budget. Refusals are never cached and never become a rate; the answer says which route answered.
taxDataRouter.get('/address-rate', async (req, res) => {
  // FLO-6: the invoice screen names the customer and the server reads its saved address in these books (the same
  // resolver as Flo's lookup_us_sales_tax), so the street address never comes from the browser
  if (req.query.customerId !== undefined) return customerAddressRate(req, res);
  const q = addressQuery(req.query as Record<string, unknown>);
  if (typeof q === 'string') return sendError(res, q, 400);
  try {
    res.json(await lookupUsSalesTaxFor(q, requestUser(req).uid));
  } catch (error) {
    console.error('[Tax] address rate error:', error);
    sendError(res, 'Failed to look up the address rate', 500, errorMessage(error));
  }
});

/** GET /address-rate?workspaceId=…&customerId=…[&date=YYYY-MM-DD]: the rate for the customer's saved address. */
async function customerAddressRate(req: express.Request, res: express.Response) {
  const one = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
  const workspaceId = one(req.query.workspaceId);
  const customerId = one(req.query.customerId);
  const date = one(req.query.date);
  if (!workspaceId || !customerId || customerId.length > 120 || customerId.includes('/')) return sendError(res, 'workspaceId and customerId are required', 400);
  if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) return sendError(res, 'date must be YYYY-MM-DD', 400);
  let user = requestUser(req);
  try {
    user = (await validateWorkspaceMember(getDb(), workspaceId, user)).user;
  } catch {
    // one wording: whether the workspace exists is not for a stranger to learn
    return sendError(res, 'Forbidden', 403);
  }
  try {
    res.json(await lookupUsSalesTaxForTool(getDb(), workspaceId, { customerId, ...(date ? { date } : {}) }, q => lookupUsSalesTaxFor(q, user.uid)));
  } catch (error) {
    if (error instanceof CommandRefusal) return sendError(res, error.message, error.status);
    console.error('[Tax] customer address rate error:', error);
    sendError(res, 'Failed to look up the address rate', 500, errorMessage(error));
  }
}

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
