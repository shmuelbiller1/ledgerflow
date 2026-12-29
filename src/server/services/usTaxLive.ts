/**
 * The shared US sales tax service wired to the database and network (issue #1067). The invoice screen
 * (/api/v1/tax/address-rate) and Flo's read-only lookup_us_sales_tax tool both call lookupUsSalesTaxFor,
 * so they share one cache, one per-person daily limit and one paid budget.
 */
import type { Firestore } from '../db/firestore';
import { getDb } from '../db/firestore';
import { safeFetch } from '../utils/safeFetch';
import { OPENTAXRATE_HOST } from '../../areas/tax/server/openTaxRate';
import { lookupUsSalesTax, paidBudget, PAID_LOOKUP_COST_USD, usTaxCacheKey, type UsTaxAnswer, type UsTaxDeps, type UsTaxQuery } from '../../areas/tax/server/usTaxService';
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
export const ADDRESS_LOOKUPS_PER_DAY = 200;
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


/**
 * Did this attempt possibly spend the shared paid budget? A saved answer did not, and neither did a refusal on
 * the free tier (that tier is free and has its own provider-side limit). A paid attempt does: `usTaxService`
 * takes the budget BEFORE it asks the provider, so a paid refusal (401, 422, "did not answer") may already have
 * been billed. Keeping the person's slot for those stops one person from draining the shared budget with
 * addresses the paid service rejects.
 */
function attemptUsedPaidBudget(answer: UsTaxAnswer): boolean {
  if (answer.ok) return answer.route !== 'cache';
  return answer.route === 'paid';
}

/** One lookup for one person: a saved answer is free; a new one counts against their daily limit. */
const DAILY_LIMIT_MESSAGE = `The daily limit of ${ADDRESS_LOOKUPS_PER_DAY} new address lookups is reached; addresses looked up before still answer. Try again tomorrow.`;
type DailyLimitRefusal = { ok: false; reason: 'daily-limit'; message: string };
type DailyLookup = UsTaxAnswer | DailyLimitRefusal;

/**
 * D5DHl: the same person asking for the same uncached address while that lookup is in flight shares ONE
 * daily reservation and ONE answer. Without this, every concurrent copy took its own slot and then
 * `lookupUsSalesTax`'s in-flight map coalesced them to a single provider request — five simultaneous
 * identical requests stored a count of five for one new lookup, so repeated duplicates could exhaust the
 * person's daily allowance without that many new lookups.
 *
 * The map is per store handle (the live database in production, a separate one per test) and keyed by the
 * person and the address cache key: two different people looking up the same address each count their own
 * new lookup (the provider call is still shared inside `usTaxService`), and one person's waiters add nothing.
 */
let pendingByStore = new WeakMap<object, Map<string, Promise<DailyLookup>>>();
/** Test hook: forget pending per-person lookups. */
export function resetUsTaxLiveState(): void { pendingByStore = new WeakMap(); }

export function lookupUsSalesTaxFor(
  q: UsTaxQuery,
  uid: string,
  deps: UsTaxDeps = usTaxDeps(),
  store: Firestore = getDb(),
): Promise<DailyLookup> {
  const key = `${uid}\u0000${usTaxCacheKey(q)}`;
  let pending = pendingByStore.get(store);
  if (!pending) { pending = new Map(); pendingByStore.set(store, pending); }
  const inFlight = pending.get(key);
  if (inFlight) return inFlight;
  const run = reserveAndLookup(q, uid, deps, store).finally(() => {
    const map = pendingByStore.get(store);
    if (map?.get(key) === run) map.delete(key);
  });
  pending.set(key, run);
  return run;
}

async function reserveAndLookup(
  q: UsTaxQuery,
  uid: string,
  deps: UsTaxDeps,
  store: Firestore,
): Promise<DailyLookup> {
  const cached = await deps.cache.read(usTaxCacheKey(q)).catch(() => undefined);
  if (cached) return { ...(cached as UsTaxAnswer & { ok: true }), route: 'cache' };

  const usageRef = store.collection('external_api_cache').doc(`opentaxrate_usage_${urlKey(uid)}_${today()}`);

  // W11: take the per-person daily slot atomically BEFORE the (billable) network lookup, so concurrent
  // requests cannot all read the old count and pass the 200/day cap. A slot we cannot record (the cap is
  // reached, or the write cannot be made) refuses up front — no lookup runs and nothing is consumed
  // unmetered, and the shared paid budget is never touched for a lookup we did not count.
  let reserved: boolean;
  try {
    reserved = await store.runTransaction(async t => {
      const snap = await t.get(usageRef);
      const count = Number((snap.data() as { count?: unknown } | undefined)?.count || 0);
      if (count >= ADDRESS_LOOKUPS_PER_DAY) return false;
      t.set(usageRef, { timestamp: Date.now(), count: count + 1 });
      return true;
    });
  } catch (err) {
    console.error('[usTaxLive] daily usage reservation failed:', err);
    return { ok: false, reason: 'daily-limit', message: DAILY_LIMIT_MESSAGE };
  }
  if (!reserved) {
    return { ok: false, reason: 'daily-limit', message: DAILY_LIMIT_MESSAGE };
  }

  let answer: UsTaxAnswer;
  try {
    answer = await lookupUsSalesTax(q, deps);
  } catch (err) {
    // lookupUsSalesTax normally converts provider failures into refusals. Infrastructure failures
    // such as a malformed response can still reject after a billable attempt. Keep the reservation
    // on an unexpected throw because the paid provider may already have been called. The known
    // pre-provider paid-budget failure is converted to a free-tier refusal by usTaxService and is
    // released by the cost-aware branch below.
    console.error('[usTaxLive] address lookup failed before returning an answer:', err);
    return { ok: false, reason: 'failed', message: 'The address rate service could not complete the lookup.' };
  }
  // Give the slot back when the attempt could not have cost the shared paid budget. The rule is what the
  // attempt cost, not whether it produced a rate: a paid refusal keeps its slot.
  if (!attemptUsedPaidBudget(answer)) {
    await store.runTransaction(async t => {
      const snap = await t.get(usageRef);
      const data = snap.data() as { count?: unknown; timestamp?: unknown } | undefined;
      const count = Number(data?.count || 0);
      if (count > 0) t.set(usageRef, { timestamp: typeof data?.timestamp === 'number' ? data.timestamp : Date.now(), count: count - 1 });
    }).catch((err: unknown) => console.error('[usTaxLive] daily usage release failed:', err));
  }
  return answer;
}
