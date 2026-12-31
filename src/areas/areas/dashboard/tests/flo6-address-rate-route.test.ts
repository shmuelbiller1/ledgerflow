/**
 * FLO-6 part 2: the invoice screen's address rate (GET /api/v1/tax/address-rate?workspaceId=…&customerId=…) reads the
 * customer's saved address and tax place on the server, in those books, for a member only. The browser never sends
 * the street address. The OpenTaxRate cache is seeded for the stored address, so an answer proves the server asked
 * about the address it read (no network). Runs when LF_TEST_DATABASE_URL is set.
 */
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import type { Firestore } from '../server/db/pgFirestore';
import { usTaxCacheKey } from '../areas/tax/server/usTaxService';

const url = process.env.LF_TEST_DATABASE_URL;
describe('FLO-6: the address rate by customer (database)', { skip: !url && 'LF_TEST_DATABASE_URL not set' }, () => {
  const ws = `ws_flo6_${crypto.randomBytes(4).toString('hex')}`;
  const other = `${ws}_other`;
  const id = (name: string) => `${ws}_${name}`;
  const ADDRESS = '301 W 2nd St, Austin, TX 78701';
  const cacheId = `opentaxrate2_${crypto.createHash('sha256').update(usTaxCacheKey({ state: 'TX', address: ADDRESS, date: '2026-08-10' })).digest('hex')}`;
  let server: Server;
  let base = '';
  let db: Firestore;
  const get = async (uid: string, query: Record<string, string>) => {
    const res = await fetch(`${base}/api/v1/tax/address-rate?${new URLSearchParams(query)}`, { headers: { 'x-test-uid': uid } });
    return { status: res.status, body: await res.json() as Record<string, unknown> };
  };

  before(async () => {
    process.env.DATABASE_URL = url;
    const express = (await import('express')).default;
    const { taxDataRouter } = await import('../server/routes/externalDataRoutes');
    const { getDb } = await import('../server/db/firestore');
    db = getDb();
    await db.collection('workspaces').doc(ws).set({ uid: 'owner-1', name: 'Flo6', currency: 'USD', members: ['owner-1'] });
    await db.collection('workspaces').doc(other).set({ uid: 'owner-2', name: 'Other', currency: 'USD', members: ['owner-2'] });
    await db.collection('customers').doc(id('austin')).set({ workspaceId: ws, name: 'Austin Goods LLC', address: ADDRESS, metadata: { taxPlace: { country: 'US', state: 'TX', city: 'Austin' } } });
    await db.collection('customers').doc(id('bare')).set({ workspaceId: ws, name: 'No Address Ltd' });
    await db.collection('customers').doc(id('clash')).set({ workspaceId: ws, name: 'Clash LLC', address: ADDRESS, metadata: { taxPlace: { country: 'US', state: 'CA' } } });
    await db.collection('customers').doc(id('theirs')).set({ workspaceId: other, name: 'Other Books Co', address: ADDRESS });
    await db.collection('external_api_cache').doc(cacheId).set({ timestamp: Date.now(), payload: { ok: true, rate: 0.0825, components: [{ level: 'state', name: 'Texas', rate: 0.0625 }, { level: 'city', name: 'Austin', rate: 0.02 }] } });
    const app = express();
    app.use((req, _res, next) => { (req as unknown as { user: { uid: string } }).user = { uid: String(req.header('x-test-uid')) }; next(); });
    app.use('/api/v1/tax', taxDataRouter);
    server = app.listen(0);
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  after(async () => {
    server?.close();
    await db.collection('external_api_cache').doc(cacheId).delete();
    for (const table of ['customers', 'workspaces']) {
      await db.pool.query(`delete from public."${table}" where workspace_id = any($1) or id = any($1)`, [[ws, other]]);
    }
    await db.terminate();
  });

  test('a member gets the rate for the customer\'s saved address; the address itself is not in the answer', async () => {
    const res = await get('owner-1', { workspaceId: ws, customerId: id('austin'), date: '2026-08-10' });
    assert.equal(res.status, 200);
    assert.equal(res.body.ok, true);
    assert.equal(res.body.rate, 0.0825);
    assert.equal(res.body.state, 'TX');
    assert.deepEqual(res.body.customer, { id: id('austin'), name: 'Austin Goods LLC' });
    assert.doesNotMatch(JSON.stringify(res.body), /2nd St|78701/);
  });

  test('not a member of the books: 403; another workspace\'s customer or a made-up one: 404', async () => {
    assert.equal((await get('owner-2', { workspaceId: ws, customerId: id('austin') })).status, 403);
    assert.equal((await get('owner-1', { workspaceId: ws, customerId: id('theirs') })).status, 404);
    assert.equal((await get('owner-1', { workspaceId: ws, customerId: id('nobody') })).status, 404);
    assert.equal((await get('owner-1', { workspaceId: ws, customerId: 'a/b' })).status, 400);
    assert.equal((await get('owner-1', { customerId: id('austin') })).status, 400);
  });

  test('no saved address, or an address and a tax place that disagree: refused in words, no rate', async () => {
    const bare = await get('owner-1', { workspaceId: ws, customerId: id('bare') });
    assert.deepEqual([bare.status, bare.body.ok, bare.body.reason], [200, false, 'no-address']);
    const clash = await get('owner-1', { workspaceId: ws, customerId: id('clash') });
    assert.deepEqual([clash.body.ok, clash.body.reason], [false, 'address-place-conflict']);
    assert.equal(clash.body.rate, undefined);
  });
});
