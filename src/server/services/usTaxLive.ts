import type { Firestore } from '../db/firestore';
import { getDb } from '../db/firestore';
import { safeFetch } from '../utils/safeFetch';
import { OPENTAXRATE_HOST } from './openTaxRate';
import { lookupUsSalesTax, paidBudget, PAID_LOOKUP_COST_USD, usTaxCacheKey, type UsTaxAnswer, type UsTaxDeps, type UsTaxQuery } from './usTaxService';
import crypto from 'crypto';

const urlKey = (s: string) => crypto.createHash('sha256').update(s).digest('hex');
const openTaxRateGet: UsTaxDeps['get'] = async (path, apiKey) => {
  const response = await safeFetch(`https://${OPENTAXRATE_HOST}${path}`, { method: 'GET', headers: apiKey ? { 'x-api-key': apiKey } : {},
    allowedHostnames: [OPENTAXRATE_HOST], timeoutMs: 8000 });
  let body: unknown;
  try { body = await response.json(); } catch { body = undefined; }
  return { status: response.status, body, retryAfter: response.headers.get('retry-after') };
};

export const ADDRESS_LOOKUPS_PER_DAY = 200;
const today = () => new Date().toISOString().slice(0, 10);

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
        const ttl = data.payload?.date && data.payload.date < today() ? 365 : 7;
        return Date.now() - (data.timestamp || 0) < ttl * 86_400_000 ? data.payload : undefined;
      },
      write: async (key, payload) => { await cacheCol().doc(`opentaxrate2_${urlKey(key)}`).set({ timestamp: Date.now(), payload }); },
    },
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


function attemptUsedPaidBudget(answer: UsTaxAnswer): boolean {
  if (answer.ok) return answer.route !== 'cache';
  return answer.route === 'paid';
}

const DAILY_LIMIT_MESSAGE = `The daily limit of ${ADDRESS_LOOKUPS_PER_DAY} new address lookups is reached; addresses looked up before still answer. Try again tomorrow.`;
type DailyLimitRefusal = { ok: false; reason: 'daily-limit'; message: string };
type DailyLookup = UsTaxAnswer | DailyLimitRefusal;

let pendingByStore = new WeakMap<object, Map<string, Promise<DailyLookup>>>();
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
    console.error('[usTaxLive] address lookup failed before returning an answer:', err);
    return { ok: false, reason: 'failed', message: 'The address rate service could not complete the lookup.' };
  }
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
