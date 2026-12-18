import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import express from 'express';
import type { Firestore } from '../server/db/firestore';

const dbUrl = process.env.LF_TEST_DATABASE_URL;
describe('payment volume currency boundaries', { skip: !dbUrl && 'LF_TEST_DATABASE_URL required' }, () => {
  const ws = `cr1-volume-${randomUUID()}`, other = `cr1-volume-other-${randomUUID()}`, owner = `${ws}-owner`;
  let db: Firestore;
  let server: Server;
  let base: string;
  before(async () => {
    process.env.DATABASE_URL = dbUrl;
    const { getDb } = await import('../server/db/firestore');
    const { paymentRouter } = await import('../server/routes/paymentRoutes');
    db = getDb();
    await db.collection('workspaces').doc(ws).set({ uid: owner, members: [owner], currency: 'USD', plan: 'free' });
    await db.collection('workspaces').doc(other).set({ uid: 'other-owner', members: ['other-owner'], currency: 'USD' });
    for (const [id, workspaceId, currency, amountCents, fee] of [
      ['yen', ws, 'JPY', 10000, 50], ['dinar', ws, 'KWD', 10000, 25], ['unknown', ws, null, 3000, 10],
      ['other', other, 'JPY', 50000, 200],
    ] as const) {
      await db.collection('payments').doc(`${ws}-${id}`).set({ workspaceId, currency, paymentDate: '2026-12-17', status: 'posted', amountCents,
        paymentMethod: 'card', metadata: { stripeSessionId: `cs_${id}`, rail: 'card', platformFeeCents: fee } });
    }
    const app = express();
    app.use((req, _res, next) => { const uid = req.header('x-test-uid'); if (uid) Object.assign(req, { user: { uid } }); next(); });
    app.use('/payments', paymentRouter);
    server = app.listen(0, '127.0.0.1');
    await new Promise<void>(resolve => server.once('listening', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  after(async () => {
    if (server) await new Promise<void>(resolve => server.close(() => resolve()));
    await db.pool.query('delete from public.payments where workspace_id = any($1)', [[ws, other]]);
    await db.pool.query('delete from public.workspaces where id = any($1)', [[ws, other]]);
    await db.terminate();
  });
  test('separates JPY and KWD, discloses unknown currency and never adds unlike minor units', async () => {
    const path = `${base}/payments/volume-summary?workspaceId=${encodeURIComponent(ws)}&month=2026-12`;
    assert.equal((await fetch(path)).status, 401);
    assert.equal((await fetch(`${base}/payments/volume-summary?workspaceId=${encodeURIComponent(ws)}&month=2026-13`, { headers: { 'x-test-uid': owner } })).status, 400);
    assert.equal((await fetch(path, { headers: { 'x-test-uid': 'outsider' } })).status, 403);
    const res = await fetch(path, { headers: { 'x-test-uid': owner } });
    assert.equal(res.status, 200);
    const body = await res.json() as { summary: unknown; unknownCurrencyCount: number; currencyAndDateCoverageComplete: boolean; summariesByCurrency: Array<{ currency: string; totalVolumeCents: number; recordedPlatformFeeCents: number; includedVolumeCents: null }> };
    assert.equal(body.summary, null, 'no cross-currency total');
    assert.equal(body.unknownCurrencyCount, 1);
    assert.equal(body.currencyAndDateCoverageComplete, false);
    assert.deepEqual(body.summariesByCurrency.map(x => [x.currency, x.totalVolumeCents, x.recordedPlatformFeeCents, x.includedVolumeCents]), [
      ['JPY', 10000, 50, null], ['KWD', 10000, 25, null],
    ]);
  });
  test('a single USD currency can use the compatibility summary, but void and other months do not contaminate it', async () => {
    for (const id of ['yen', 'dinar', 'unknown']) await db.collection('payments').doc(`${ws}-${id}`).delete();
    for (const [id, currency, amountCents, status, paymentDate] of [
      ['usd', 'usd', 10000, 'posted', '2026-12-17'], ['void-yen', 'JPY', 50000, 'void', '2026-12-17'],
      ['old-dinar', 'KWD', 50000, 'posted', '2026-11-17'],
    ] as const) {
      await db.collection('payments').doc(`${ws}-${id}`).set({ workspaceId: ws, currency, amountCents, status, paymentDate,
        paymentMethod: 'card', metadata: { stripeSessionId: `cs_${id}`, rail: 'card', platformFeeCents: 50 } });
    }
    await db.collection('payments').doc(`${ws}-cash`).set({ workspaceId: ws, currency: 'USD', amountCents: 5000, status: 'posted', paymentDate: '2026-12-17', paymentMethod: 'cash' });
    const path = `${base}/payments/volume-summary?workspaceId=${encodeURIComponent(ws)}&month=2026-12`;
    const body = await (await fetch(path, { headers: { 'x-test-uid': owner } })).json() as { summary: { currency: string; totalVolumeCents: number; unclassifiedVolumeCents: number; includedVolumeCents: null }; unknownCurrencyCount: number; invalidAmountCount: number; note: string };
    assert.equal(body.summary.currency, 'USD');
    assert.equal(body.summary.totalVolumeCents, 10000);
    assert.equal(body.summary.unclassifiedVolumeCents, 5000, 'cash is not attributed to a processed rail');
    assert.equal(body.summary.includedVolumeCents, null);
    assert.equal(body.unknownCurrencyCount, 0);
    assert.equal(body.invalidAmountCount, 0);
    assert.match(body.note, /not reconciled/);
    await db.collection('payments').doc(`${ws}-invalid`).set({ workspaceId: ws, currency: 'USD', amountCents: 'not money', paymentDate: '2026-12-17' });
    const invalid = await (await fetch(path, { headers: { 'x-test-uid': owner } })).json() as { summary: unknown; invalidAmountCount: number };
    assert.equal(invalid.summary, null);
    assert.equal(invalid.invalidAmountCount, 1);
    await db.collection('payments').doc(`${ws}-undated`).set({ workspaceId: ws, currency: 'USD', amountCents: 1000 });
    const undated = await (await fetch(path, { headers: { 'x-test-uid': owner } })).json() as { summary: unknown; unknownDateCount: number; currencyAndDateCoverageComplete: boolean };
    assert.equal(undated.summary, null);
    assert.equal(undated.unknownDateCount, 1);
    assert.equal(undated.currencyAndDateCoverageComplete, false);
});
});
