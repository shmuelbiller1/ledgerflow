import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { lookupUsSalesTax, resetUsTaxState, usTaxCacheKey, paidBudget, type UsTaxDeps, type UsTaxAnswerOk } from '../areas/tax/server/usTaxService';

const Q = { state: 'TX', address: '301 W 2nd St, Austin, TX 78701' };
const OK = { state: 'TX', rate: 0.0825, match: 'exact', jurisdictions: 'certain', source: 'tx-2026q4', locationCode: '2227',
  parts: [{ kind: 'state', name: 'Texas', rate: 0.0625, code: '48' }, { kind: 'city', name: 'Austin', rate: 0.01, ids: ['2227'] }, { kind: 'district', name: 'Capital Metro', rate: 0.01 }] };

type Res = { status: number; body?: unknown; retryAfter?: string | null };
function deps(free: Res[], paid: Res[] = [], opts: { key?: string; budget?: number } = {}) {
  const calls: Array<string | undefined> = [];
  const store = new Map<string, UsTaxAnswerOk>();
  let budget = opts.budget ?? 5;
  const d: UsTaxDeps = {
    apiKey: opts.key,
    get: async (_path, apiKey) => { calls.push(apiKey); const r = (apiKey ? paid : free).shift(); if (!r) throw new Error('network'); return { body: undefined, ...r }; },
    cache: { read: async k => store.get(k), write: async (k, v) => { store.set(k, v); } },
    takePaid: async () => (budget-- > 0),
  };
  return { d, calls, store };
}
beforeEach(() => resetUsTaxState());

test('cache hit makes no network call', async () => {
  const { d, calls, store } = deps([]);
  store.set(usTaxCacheKey(Q), { ok: true, route: 'free', rate: 0.0825, components: [], state: 'TX', checkedAt: 'x' });
  const a = await lookupUsSalesTax(Q, d);
  assert.equal(a.ok && a.route, 'cache');
  assert.deepEqual(calls, []);
});

test('free success without a key, and with a key configured the key is still not sent', async () => {
  for (const key of [undefined, 'secret']) {
    resetUsTaxState();
    const { d, calls, store } = deps([{ status: 200, body: OK }], [], { key });
    const a = await lookupUsSalesTax(Q, d);
    assert.ok(a.ok);
    assert.equal(a.route, 'free');
    assert.equal(a.components.length, 3);
    assert.equal(a.components[0].code, '48');
    assert.deepEqual(a.components[1].ids, ['2227']);
    assert.equal(a.locationCode, '2227');
    assert.deepEqual(calls, [undefined]);
    assert.equal(store.size, 1);
  }
});

test('free 422 needs-confirmation, then the paid key answers', async () => {
  const { d, calls } = deps([{ status: 422, body: { code: 'ADDRESS_NEEDS_CONFIRMATION' } }], [{ status: 200, body: OK }], { key: 'secret' });
  const a = await lookupUsSalesTax(Q, d);
  assert.equal(a.ok && a.route, 'paid');
  assert.deepEqual(calls, [undefined, 'secret']);
});

test('free 429 pauses the free tier for Retry-After and uses the paid key within budget', async () => {
  const { d, calls } = deps([{ status: 429, retryAfter: '30' }], [{ status: 200, body: OK }, { status: 200, body: OK }], { key: 'k', budget: 1 });
  assert.equal((await lookupUsSalesTax(Q, d)).ok, true);
  // a second, different address: the free tier is paused, so no free call; the budget is spent, so no paid call
  const b = await lookupUsSalesTax({ ...Q, address: '100 Congress Ave, Austin, TX 78701' }, d);
  assert.equal(b.ok, false);
  assert.equal(!b.ok && b.reason, 'free-quota');
  assert.ok(!b.ok && (b.retryAfterSec ?? 0) > 0);
  assert.deepEqual(calls, [undefined, 'k']);
});

test('without a key, a free 429 is reported, not retried', async () => {
  const { d, calls } = deps([{ status: 429 }]);
  const a = await lookupUsSalesTax(Q, d);
  assert.equal(!a.ok && a.reason, 'free-quota');
  assert.deepEqual(calls, [undefined]);
});

test('bad request and unsupported state are never retried on the paid key', async () => {
  for (const r of [{ status: 400 }, { status: 422, body: { code: 'UNSUPPORTED_STATE' } }]) {
    resetUsTaxState();
    const { d, calls } = deps([r], [{ status: 200, body: OK }], { key: 'k' });
    assert.equal((await lookupUsSalesTax(Q, d)).ok, false);
    assert.deepEqual(calls, [undefined]);
  }
});

test('no credit, refused key and spent budget fail closed', async () => {
  const need = { status: 422, body: { code: 'ADDRESS_NEEDS_CONFIRMATION' } };
  for (const [paid, reason] of [[{ status: 402 }, 'no-credit'], [{ status: 401 }, 'key-invalid'], [{ status: 403 }, 'key-invalid']] as const) {
    resetUsTaxState();
    const { d, store } = deps([need], [paid], { key: 'k' });
    const a = await lookupUsSalesTax(Q, d);
    assert.equal(!a.ok && a.reason, reason);
    assert.equal(store.size, 0, 'refusals are not cached');
  }
  resetUsTaxState();
  const { d, calls } = deps([need], [{ status: 200, body: OK }], { key: 'k', budget: 0 });
  const a = await lookupUsSalesTax(Q, d);
  assert.equal(a.ok, false);
  assert.match(!a.ok ? a.message : '', /budget/);
  assert.deepEqual(calls, [undefined]);
});

test('a network failure on free falls back to paid; on both it fails', async () => {
  const { d } = deps([], [], { key: 'k' });
  const a = await lookupUsSalesTax(Q, d);
  assert.equal(!a.ok && a.reason, 'failed');
});

test('conflicting state, uncertain boundary and parts that do not add up are refused', async () => {
  for (const [body, reason] of [[{ ...OK, state: 'OK' }, 'other-state'], [{ ...OK, jurisdictions: 'uncertain' }, 'uncertain'], [{ ...OK, rate: 0.09 }, 'failed'], [{ ...OK, parts: [] }, 'failed']] as const) {
    resetUsTaxState();
    const { d } = deps([{ status: 200, body }]);
    const a = await lookupUsSalesTax(Q, d);
    assert.equal(!a.ok && a.reason, reason);
  }
  resetUsTaxState();
  const { d, calls } = deps([{ status: 200, body: OK }]);
  assert.equal((await lookupUsSalesTax({ ...Q, address: '1 Main St, Tulsa, OK 74103' }, d)).ok, false);
  assert.deepEqual(calls, [], 'an address in another state is not looked up');
});

test('taxability by item code: determinate rates are used, conditional and not_researched go to review', async () => {
  const withT = (t: unknown) => ({ ...OK, taxability: { grocery: t } });
  const cases: Array<[unknown, unknown]> = [
    [{ status: 'not_taxed' }, { status: 'not_taxed', rate: 0 }],
    [{ status: 'taxed', rate: 0.02 }, { status: 'taxed', rate: 0.02 }],
    [{ status: 'conditional', rate: 0.0825 }, { status: 'review', why: 'taxability is conditional' }],
    [{ status: 'not_researched' }, { status: 'review', why: 'taxability is not_researched' }],
    [undefined, { status: 'review', why: 'no taxability answer for this item code' }],
  ];
  for (const [t, expected] of cases) {
    resetUsTaxState();
    const { d } = deps([{ status: 200, body: withT(t) }]);
    const a = await lookupUsSalesTax({ ...Q, code: 'grocery' }, d);
    assert.ok(a.ok);
    assert.deepEqual(a.taxability, expected);
    assert.equal(a.rate, 0.0825, 'the general rate stays the general rate');
  }
});

test('the same question at the same time makes one call', async () => {
  const { d, calls } = deps([{ status: 200, body: OK }]);
  const [a, b] = await Promise.all([lookupUsSalesTax(Q, d), lookupUsSalesTax(Q, d)]);
  assert.ok(a.ok && b.ok);
  assert.deepEqual(calls, [undefined]);
});

test('the cache key holds no key and the paid budget reads the environment', () => {
  assert.doesNotMatch(usTaxCacheKey({ ...Q, code: 'grocery' }), /secret/);
  assert.deepEqual(paidBudget({}), { enabled: true, perDay: 200 });
  assert.deepEqual(paidBudget({ OPENTAXRATE_PAID_FALLBACK: 'off', OPENTAXRATE_PAID_PER_DAY: '10' }), { enabled: false, perDay: 10 });
});

test('Flo\'s lookup_us_sales_tax input is validated: no URLs, keys or extra fields', async () => {
  const { lookupUsSalesTaxInput } = await import('../server/services/assistantToolDefinitions');
  assert.ok(lookupUsSalesTaxInput.safeParse({ state: 'tx', address: '301 W 2nd St, Austin, TX 78701', code: 'grocery' }).success);
  assert.equal(lookupUsSalesTaxInput.safeParse({ ...Q, apiKey: 'x' }).success, false);
  assert.equal(lookupUsSalesTaxInput.safeParse({ ...Q, state: 'Texas' }).success, false);
  assert.equal(lookupUsSalesTaxInput.safeParse({ ...Q, date: 'tomorrow' }).success, false);
  assert.equal(lookupUsSalesTaxInput.safeParse({ ...Q, code: 'https://evil' }).success, false);
});
