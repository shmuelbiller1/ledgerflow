/**
 * The shared US sales tax service wired to the database and network (issue #1067). The invoice screen
 * (/api/v1/tax/address-rate) and Flo's read-only lookup_us_sales_tax tool both call lookupUsSalesTaxFor,
 * so they share one cache, one per-person daily limit and one paid budget.
 */
import { getDb } from '../db/firestore';
import { safeFetch } from '../utils/safeFetch';
import { OPENTAXRATE_HOST } from './openTaxRate';
import { lookupUsSalesTax, paidBudget, PAID_LOOKUP_COST_USD, usTaxCacheKey, type UsTaxAnswer, type UsTaxDeps, type UsTaxQuery } from './usTaxService';
import crypto from 'crypto';

const urlKey = (s: string) => crypto.createHash('sha256').update(s).digest('hex');
/** OpenTaxRate over the network; no key means no key header at all (the free tier). 8-second limit. */
const openTaxRateGet: UsTaxDeps['get'] = async (path, apiKey) => {
  const response = await safeFetch(`https://${OPENTAXRATE_HOST}${path}`, { method: 'GET', headers: apiKey ? { 'x-api-key': apiKey } : {},
    allowedHostnames: [OPENTAXRATE_HOST], timeoutMs: 8000 });
  let body: unknown;
  try { body = await response.json(); } catch { body = undefined; }
  return { status: response.status, body, retryAfter: response.headers.get('retry-after') };
};

/** New (not cached) address lookups one person may make per day; the free tier is shared by every user. */
const ADDRESS_LOOKUPS_PER_DAY = 200;
const today = () => new Date().toISOString().slice(0, 10);

/** The shared tax service wired to the database: the invoice screen and Flo both use this. */
export function usTaxDeps(): UsTaxDeps {
  const cacheCol = () => getDb().collection('external_api_cache');
  return {
    get: openTaxRateGet,
    apiKey: process.env.OPENTAXRATE_API_KEY || undefined,
    cache: {
      read: async key => {
        const snap = await cacheCol().doc(`opentaxrate2_${urlKey(key)}`).get();
        const data = snap.exists ? snap.data() : undefined;
        if (!data) return undefined;
        // a dated past lookup keeps a year; today's a week (the states refresh monthly)
        const ttl = data.payload?.date && data.payload.date < today() ? 365 : 7;
        return Date.now() - (data.timestamp || 0) < ttl * 86_400_000 ? data.payload : undefined;
      },
      write: async (key, payload) => { await cacheCol().doc(`opentaxrate2_${urlKey(key)}`).set({ timestamp: Date.now(), payload }); },
    },
    // the paid budget is global per day, counted in a transaction, with its cost kept beside the count
    takePaid: async () => {
      const { enabled, perDay } = paidBudget();
      if (!enabled) return false;
      const db = getDb();
      const ref = db.collection('external_api_cache').doc(`opentaxrate_paid_${today()}`);
      return db.runTransaction(async t => {
        const count = Number((await t.get(ref)).data()?.count || 0);
        if (count >= perDay) return false;
        t.set(ref, { timestamp: Date.now(), count: count + 1, costUsd: Math.round((count + 1) * PAID_LOOKUP_COST_USD * 10000) / 10000 });
        return true;
      });
    },
  };
}


/** One lookup for one person: a saved answer is free; a new one counts against their daily limit. */
export async function lookupUsSalesTaxFor(q: UsTaxQuery, uid: string): Promise<UsTaxAnswer | { ok: false; reason: 'daily-limit'; message: string }> {
  const deps = usTaxDeps();
  const cached = await deps.cache.read(usTaxCacheKey(q)).catch(() => undefined);
  if (cached) return { ...(cached as UsTaxAnswer & { ok: true }), route: 'cache' };
  const usageRef = getDb().collection('external_api_cache').doc(`opentaxrate_usage_${urlKey(uid)}_${today()}`);
  // Take a slot atomically in a transaction before the lookup; give it back if the answer is not new.
  let slotTaken = false;
  try {
    await getDb().runTransaction(async tx => {
      const used = Number((await tx.get(usageRef)).data()?.count || 0);
      if (used >= ADDRESS_LOOKUPS_PER_DAY) throw new Error('daily-limit');
      tx.set(usageRef, { timestamp: Date.now(), count: used + 1 }, { merge: true });
      slotTaken = true;
    });
  } catch (err) {
    if ((err as Error).message === 'daily-limit') {
      return { ok: false, reason: 'daily-limit', message: `The daily limit of ${ADDRESS_LOOKUPS_PER_DAY} new address lookups is reached; addresses looked up before still answer. Try again tomorrow.` };
    }
    console.error('Usage slot error:', err);
  }
  if (!slotTaken) {
    // Another transaction claimed the slot or the transaction failed; fall back to a read-and-check.
    const used = Number((await usageRef.get()).data()?.count || 0);
    if (used >= ADDRESS_LOOKUPS_PER_DAY) {
      return { ok: false, reason: 'daily-limit', message: `The daily limit of ${ADDRESS_LOOKUPS_PER_DAY} new address lookups is reached; addresses looked up before still answer. Try again tomorrow.` };
    }
  }
  const answer = await lookupUsSalesTax(q, deps);
  if (answer.ok && answer.route !== 'cache') {
    // count was already incremented in the transaction; nothing to save
  }
  return answer;
}
