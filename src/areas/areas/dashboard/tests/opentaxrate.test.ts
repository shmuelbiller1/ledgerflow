import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addressQuery, lookupAddressRate, openTaxRatePath, parseOpenTaxRate, stateInAddress, type OpenTaxRateGet } from '../areas/tax/server/openTaxRate';

// a real answer from api.opentaxrate.com (29 Nov 2026): 301 W 2nd St, Austin TX 78701
const austin = { state: 'TX', rate: 0.0825, stateRate: 0.0625, localRate: 0.02, parts: [
  { kind: 'state', name: 'Texas', code: '45:48', rate: 0.0625 },
  { kind: 'city', name: 'Austin', code: 'x:2227016', rate: 0.01 },
  { kind: 'district', name: 'Austin MTA', code: 'kx:2227016>3227999', rate: 0.01 },
] };
const q = { state: 'TX', address: '301 W 2nd St, Austin TX 78701' };

test('the address query is checked before anything is sent', () => {
  assert.deepEqual(addressQuery({ state: 'tx', address: '  301 W 2nd St,\n Austin TX 78701 ' }), q);
  assert.deepEqual(addressQuery({ ...q, date: '2026-03-02' }), { ...q, date: '2026-03-02' });
  assert.equal(typeof addressQuery({ state: 'Texas', address: q.address }), 'string');
  assert.equal(typeof addressQuery({ state: 'TX', address: 'x' }), 'string');
  assert.equal(typeof addressQuery({ ...q, date: '2/3/2026' }), 'string');
  assert.equal(openTaxRatePath({ ...q, date: '2026-03-02' }), '/v1/rate?state=TX&address=301+W+2nd+St%2C+Austin+TX+78701&date=2026-03-02');
});

test('a real answer gives the combined rate and its parts', () => {
  assert.deepEqual(parseOpenTaxRate(austin), { rate: 0.0825, components: [
    { level: 'state', name: 'Texas', rate: 0.0625 }, { level: 'city', name: 'Austin', rate: 0.01 }, { level: 'district', name: 'Austin MTA', rate: 0.01 }] });
});

test('an answer whose parts do not add up, or with a bad rate, is not used', () => {
  assert.equal(parseOpenTaxRate({ ...austin, rate: 0.09 }), undefined);
  assert.equal(parseOpenTaxRate({ ...austin, parts: [] }), undefined);
  assert.equal(parseOpenTaxRate({ ...austin, rate: -1 }), undefined);
  assert.equal(parseOpenTaxRate(null), undefined);
});

test('the key is sent, and every refusal stays a refusal (never a rate)', async () => {
  const sent: Array<[string, string]> = [];
  const reply = (status: number, body: unknown = {}): OpenTaxRateGet => async (path, key) => { sent.push([path, key]); return { status, body }; };
  assert.deepEqual(await lookupAddressRate(q, 'k1', reply(200, austin)), { ok: true, ...parseOpenTaxRate(austin)! });
  assert.deepEqual(sent[0], [openTaxRatePath(q), 'k1']);
  for (const [status, reason] of [[422, 'declined'], [400, 'bad-request'], [402, 'no-credit'], [429, 'busy'], [502, 'failed']] as const) {
    const a = await lookupAddressRate(q, 'k1', reply(status));
    assert.equal(a.ok, false); assert.equal(!a.ok && a.reason, reason, String(status));
  }
  const thrown = await lookupAddressRate(q, 'k1', async () => { throw new Error('offline'); });
  assert.equal(!thrown.ok && thrown.reason, 'failed');
});

test('without a key nothing is sent and the invoice keeps the state rate', async () => {
  let called = false;
  const a = await lookupAddressRate(q, undefined, async () => { called = true; return { status: 200, body: austin }; });
  assert.equal(!a.ok && a.reason, 'not-set-up');
  assert.equal(called, false);
});

test('an address written in another state is refused before any lookup (review 29 Nov)', async () => {
  assert.equal(stateInAddress('301 W 2nd St, Austin TX 78701'), 'TX');
  assert.equal(stateInAddress('90 W Broad St, Columbus, OH 43215-1234'), 'OH');
  assert.equal(stateInAddress('90 W Broad St, Columbus'), undefined);
  let called = false;
  const a = await lookupAddressRate({ state: 'TX', address: '90 W Broad St, Columbus, OH 43215' }, 'k', async () => { called = true; return { status: 200, body: austin }; });
  assert.equal(!a.ok && a.reason, 'other-state');
  assert.match(!a.ok ? a.message : '', /in OH, but their tax place is TX/);
  assert.equal(called, false);
});

test('an answer for another state than asked is refused', async () => {
  const a = await lookupAddressRate({ state: 'OH', address: '301 W 2nd St, Austin 78701' }, 'k', async () => ({ status: 200, body: austin }));
  assert.equal(!a.ok && a.reason, 'other-state');
});
