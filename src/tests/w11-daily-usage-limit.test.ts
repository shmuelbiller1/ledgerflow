/**
 * W11 — the per-person daily limit on US sales-tax address lookups used to be a read-then-set:
 * concurrent lookups each read `used` and wrote `used + 1`, so the 200/day cap could be passed and
 * every request wrote a lower count back. The fix reserves the slot in a transaction BEFORE the (billable)
 * network lookup and releases it only when the answer is not a new, billable rate. This suite pins:
 *  - the cap holds after exactly 200 new lookups, with the 201st refused (sequential, in-memory);
 *  - a cache hit, and a refusal that never spent the shared paid budget, release the slot they reserved —
 *    while a paid refusal keeps it, because the budget was taken before the provider was asked;
 *  - a reservation that cannot be recorded refuses up front and makes NO billable call (no unmetered use);
 *  - under true concurrency against a real database the count never exceeds the cap (CI, needs a DB).
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { lookupUsSalesTaxFor, ADDRESS_LOOKUPS_PER_DAY, resetUsTaxLiveState } from '../server/services/usTaxLive';
import { resetUsTaxState } from '../areas/tax/server/usTaxService';
import type { UsTaxDeps, UsTaxQuery } from '../areas/tax/server/usTaxService';
import { MemoryDb } from './helpers/commandTestUtils';

const freeAnswer = { status: 200, body: { rate: 0, parts: [{ name: 'TX', kind: 'state', rate: 0 }] }, retryAfter: null as string | null };

/** A free successful network answer, a cache that never hits, and an untouched paid budget. */
function deps(overrides: Partial<UsTaxDeps> = {}): { calls: { get: number; takePaid: number }; deps: UsTaxDeps } {
  const calls = { get: 0, takePaid: 0 };
  const deps: UsTaxDeps = {
    get: async () => { calls.get++; return freeAnswer as never; },
    cache: { read: async () => undefined, write: async () => {} },
    takePaid: async () => { calls.takePaid++; return false; },
    apiKey: undefined,
    now: () => Date.now(),
    ...overrides,
  };
  return { calls, deps };
}

function query(seed: string): UsTaxQuery {
  return { address: `1 Example St ${seed}, Austin, TX 78701`, state: 'TX', date: '2026-12-01' };
}

/** The per-person, per-day usage row: its id hashes the uid (and holds the UTC day), so the row is looked up by prefix. */
function usageDoc(db: MemoryDb, _uid: string) {
  const row = db.entries('external_api_cache').find(({ id }) => id.startsWith('opentaxrate_usage_'));
  return row?.data;
}

describe('W11: the per-person daily address-lookup limit is atomic', () => {
  it('reserves a slot before the lookup and refuses once the 200/day cap is reached', async () => {
    const db = new MemoryDb();
    const uid = 'user-w11-a';
    const { deps: d } = deps();
    let successes = 0;
    let refusals = 0;
    for (let i = 0; i < ADDRESS_LOOKUPS_PER_DAY + 5; i++) {
      const answer = await lookupUsSalesTaxFor(query(String(i)), uid, d, db as never);
      if (answer.ok === false && answer.reason === 'daily-limit') refusals++;
      else successes++;
    }
    assert.equal(successes, ADDRESS_LOOKUPS_PER_DAY, 'exactly the cap number of new lookups succeed');
    assert.equal(refusals, 5, 'every call past the cap is refused with daily-limit');
    assert.equal(usageDoc(db, uid)?.count, ADDRESS_LOOKUPS_PER_DAY, 'the stored count equals the cap, never more');
    assert.ok((usageDoc(db, uid)?.count as number) <= ADDRESS_LOOKUPS_PER_DAY);
  });

  it('releases the slot when the answer is not new (a cache hit makes no reservation at all)', async () => {
    const db = new MemoryDb();
    const uid = 'user-w11-b';
    // First call: a real new lookup keeps its slot.
    const { deps: d1 } = deps();
    const first = await lookupUsSalesTaxFor(query('cache'), uid, d1, db as never);
    assert.equal(first.ok, true);
    assert.equal(usageDoc(db, uid)?.count, 1);

    // A cache hit returns before any reservation: the count is unchanged.
    const { deps: d2, calls: c2 } = deps({ cache: { read: async () => ({ ok: true, route: 'cache', rate: 0, components: [], state: 'TX' }), write: async () => {} } });
    const cached = await lookupUsSalesTaxFor(query('cache'), uid, d2, db as never);
    assert.equal(cached.ok, true);
    assert.equal(cached.route, 'cache');
    assert.equal(usageDoc(db, uid)?.count, 1, 'a cache hit reserves and releases nothing');
    assert.equal(c2.get, 0, 'a cache hit never reaches the network');
  });

  it('keeps the slot when a paid attempt is refused, because it may already have spent the shared budget', async () => {
    const db = new MemoryDb();
    const uid = 'user-w11-c';
    // a paid refusal: the service takes the shared paid budget before it asks the provider, so the person's
    // slot stays taken — otherwise repeated refused addresses would drain the shared budget unmetered
    const paid = { takePaid: 0 };
    // free tier fails, so the paid fallback runs and is refused by the provider
    const { deps: d } = deps({
      get: async (_path, apiKey) => (apiKey ? { status: 401, body: {}, retryAfter: null } : { status: 500, body: {}, retryAfter: null }) as never,
      takePaid: async () => { paid.takePaid++; return true; },
      apiKey: 'paid-key',
    });
    const answer = await lookupUsSalesTaxFor(query('refused'), uid, d, db as never);
    assert.equal(answer.ok, false, 'an unsupported-state answer is a refusal');
    assert.equal(paid.takePaid, 1, 'the paid budget was taken before the provider was asked');
    assert.equal(usageDoc(db, uid)?.count, 1, 'the attempt keeps its slot: it cost the shared budget');
  });

  it('releases the slot when the service refused before any network attempt', async () => {
    const db = new MemoryDb();
    const uid = 'user-w11-c2';
    // the service refuses an address that contradicts the tax place before it leaves the process: nothing was
    // spent, so the slot goes back
    const { calls, deps: d } = deps();
    const answer = await lookupUsSalesTaxFor({ address: '1 Main St, Los Angeles, CA 90012', state: 'TX', date: '2026-12-01' }, uid, d, db as never);
    assert.equal(answer.ok, false);
    assert.equal(calls.get, 0, 'no provider call was made');
    assert.equal(usageDoc(db, uid)?.count, 0, 'a refusal that cost nothing releases the slot it reserved');
  });

  it('coalesces concurrent identical requests from one person: one slot, one provider call (D5DHl)', async () => {
    // Five simultaneous copies of the same person asking for the same uncached address. Previously each copy
    // took its own daily slot and `usTaxService`'s in-flight map then coalesced them into ONE provider call:
    // a usage count of five for a single new lookup. The reservation is now the lookup's: one slot, one answer.
    resetUsTaxLiveState();
    resetUsTaxState();
    const db = new MemoryDb();
    const uid = 'user-w11-dedup';
    const { calls, deps: d } = deps();
    d.get = async () => { calls.get++; await new Promise(r => setTimeout(r, 25)); return freeAnswer as never; };
    const q = query('dedup');
    const answers = await Promise.all(Array.from({ length: 5 }, () => lookupUsSalesTaxFor(q, uid, d, db as never)));
    assert.ok(answers.every(a => a.ok === true), 'every copy gets the same answer');
    assert.equal(calls.get, 1, 'the five copies share one provider request');
    assert.equal(usageDoc(db, uid)?.count, 1, 'one daily slot is reserved for one new lookup');
  });

  it('gives two different people the same address their own slots, with one provider call (D5DHl)', async () => {
    // The dedup is per person: two people look up the same address at the same time and each counts their own
    // new lookup (the cache key is shared, so the provider call is still one).
    resetUsTaxLiveState();
    resetUsTaxState();
    const db = new MemoryDb();
    const { calls, deps: d } = deps();
    d.get = async () => { calls.get++; await new Promise(r => setTimeout(r, 25)); return freeAnswer as never; };
    const q = query('shared');
    const [a, b] = await Promise.all([
      lookupUsSalesTaxFor(q, 'user-w11-dedup-a', d, db as never),
      lookupUsSalesTaxFor(q, 'user-w11-dedup-b', d, db as never),
    ]);
    assert.ok(a.ok === true && b.ok === true);
    assert.equal(calls.get, 1, 'the shared address is one provider call');
    assert.equal(db.entries('external_api_cache').filter(({ id }) => id.startsWith('opentaxrate_usage_')).length, 2,
      'each person reserved their own slot');
  });

  it('refuses up front when the reservation cannot be recorded, and makes no billable call', async () => {
    const db = new MemoryDb();
    // Make every reservation throw, so no slot can be recorded.
    const failingDb = Object.create(db) as MemoryDb;
    (failingDb as unknown as { runTransaction: unknown }).runTransaction = async () => { throw new Error('connection reset'); };
    const { calls, deps: d } = deps();
    const answer = await lookupUsSalesTaxFor(query('boom'), 'user-w11-d', d, failingDb as never);
    assert.equal(answer.ok, false);
    assert.equal((answer as { reason?: string }).reason, 'daily-limit');
    assert.equal(calls.get, 0, 'no network/billable call is made when the slot cannot be reserved');
    assert.equal(calls.takePaid, 0, 'the shared paid budget is never touched for an unmetered lookup');
  });
});

describe('W11: the cap holds under true concurrency (needs LF_TEST_DATABASE_URL)', { skip: !process.env.LF_TEST_DATABASE_URL && 'needs LF_TEST_DATABASE_URL' }, () => {
  it('concurrent new lookups never take more than the cap, and every taken slot is a served lookup', { timeout: 120_000 }, async () => {
    process.env.DATABASE_URL = process.env.LF_TEST_DATABASE_URL;
    const { getDb } = await import('../server/db/firestore');
    const db = getDb();
    const uid = `user-w11-conc-${Date.now()}`;
    const prefix = `opentaxrate_usage_${crypto.createHash('sha256').update(uid).digest('hex')}_`;
    const clear = async () => {
      const rows = await db.collection('external_api_cache').get();
      await Promise.all(rows.docs.filter(doc => doc.id.startsWith(prefix)).map(doc => doc.ref.delete().catch(() => undefined)));
    };
    await clear();

    // No cache, no network and nothing billed: the per-person cap is the only thing under test here, and
    // every call asks for a different address so none can be answered from another's saved answer.
    const quiet: UsTaxDeps = {
      get: async () => freeAnswer as never,
      cache: { read: async () => undefined, write: async () => {} },
      takePaid: async () => false,
      apiKey: undefined,
      now: () => Date.now(),
    };
    const N = ADDRESS_LOOKUPS_PER_DAY + 20;
    const results = await Promise.all(Array.from({ length: N }, (_, i) => lookupUsSalesTaxFor(query(`conc-${i}-${Math.random()}`), uid, quiet, db)));

    const served = results.filter(r => r.ok === true).length;
    const refused = results.filter(r => r.ok === false && r.reason === 'daily-limit').length;
    const rows = (await db.collection('external_api_cache').get()).docs.filter(doc => doc.id.startsWith(prefix));
    const storedCount = rows.reduce((sum, doc) => sum + Number(doc.data()?.count || 0), 0);

    assert.equal(rows.length, 1, 'the day has one usage row');
    assert.ok(storedCount <= ADDRESS_LOOKUPS_PER_DAY, `the stored count (${storedCount}) never exceeds the cap`);
    assert.ok(served <= ADDRESS_LOOKUPS_PER_DAY, `no more than the cap number of lookups were served (got ${served})`);
    assert.equal(served + refused, N, 'every call either served a lookup or was refused');
    assert.equal(storedCount, served, 'the row counts exactly the lookups that were served (no leaked slots)');
    assert.ok(refused >= N - ADDRESS_LOOKUPS_PER_DAY, `at least the ${N - ADDRESS_LOOKUPS_PER_DAY} calls past the cap were refused (got ${refused})`);

    await clear();
  });
});
