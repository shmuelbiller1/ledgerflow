/**
 * RV2 (#1322) against real migrated PostgreSQL, through the HTTP routes every posting screen and the API hub
 * use: POST /api/v1/transactions and POST /api/v1/transactions/batch-create. A hand-made entry sent with
 * `reversalEventId` (already undone) or `parentEventId` (corrects another entry) keeps neither: both are the
 * server's to set.
 */
import test, { after, before, describe } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import express from 'express';
import type { Firestore } from '../server/db/firestore';

describe('RV2 create routes drop server-owned entry fields (PostgreSQL)', { skip: !process.env.LF_TEST_DATABASE_URL && 'LF_TEST_DATABASE_URL not set' }, () => {
  const WS = `rv2r_${crypto.randomBytes(5).toString('hex')}`;
  const OWNER = 'rv2r-owner';
  let server: Server;
  let base = '';
  let db: Firestore;

  // $50.00 in USD cents
  const entry = (id: string, extra: Record<string, unknown> = {}) => ({
    id, workspaceId: WS, date: '2026-10-18', description: id, currency: 'USD', exchangeRate: 1, type: 'actual', status: 'completed',
    totalAmountCents: 5000, lines: [{ accountId: `${WS}_supplies`, amountCents: 5000 }, { accountId: `${WS}_bank`, amountCents: -5000 }], ...extra,
  });
  const post = async (path: string, body: unknown) => {
    const res = await fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return { status: res.status, body: await res.json().catch(() => ({})) as Record<string, unknown> };
  };
  const stored = async (id: string) => (await db.collection('transactions').doc(id).get()).data();

  before(async () => {
    process.env.DATABASE_URL = process.env.LF_TEST_DATABASE_URL;
    const { getDb } = await import('../server/db/firestore');
    const { transactionRouter } = await import('../server/routes/transactionRoutes');
    db = getDb();
    await db.collection('workspaces').doc(WS).set({ uid: OWNER, name: 'RV2 routes', currency: 'USD', timezone: 'UTC', members: [OWNER], roles: { [OWNER]: 'owner' } });
    await db.collection('chartAccounts').doc(`${WS}_bank`).set({ workspaceId: WS, name: 'Checking', type: 'asset', category: 'Cash' });
    await db.collection('chartAccounts').doc(`${WS}_supplies`).set({ workspaceId: WS, name: 'Supplies', type: 'expense', category: 'Expense' });
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => { (req as unknown as { user: unknown }).user = { uid: OWNER, email: 'owner@example.test' }; next(); });
    app.use('/api/v1/transactions', transactionRouter);
    server = app.listen(0);
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  after(async () => {
    server?.close();
    if (!db) return;
    for (const collection of ['transactions', 'chartAccounts', 'auditLogs', 'outboxEvents', 'idempotencyKeys']) {
      const snap = await db.collection(collection).where('workspaceId', '==', WS).get();
      for (const doc of snap.docs) await doc.ref.delete();
    }
    await db.collection('workspaces').doc(WS).delete();
  });

  const forged = { reversalEventId: 'somebody-elses-reversal', parentEventId: 'somebody-elses-entry' };

  test('POST /transactions saves the entry without them', async () => {
    const id = `${WS}_one`;
    const res = await post('/api/v1/transactions', { workspaceId: WS, transaction: entry(id, forged) });
    assert.ok(res.status < 300, JSON.stringify(res));
    const saved = await stored(id);
    assert.ok(saved, 'entry saved');
    assert.equal(saved.reversalEventId, undefined, 'not born already reversed');
    assert.equal(saved.parentEventId, undefined, 'not tied to an entry it does not correct');
  });

  test('POST /transactions/batch-create saves every entry without them', async () => {
    const ids = [`${WS}_batch_a`, `${WS}_batch_b`];
    const res = await post('/api/v1/transactions/batch-create', { workspaceId: WS, transactions: ids.map(id => entry(id, forged)) });
    assert.ok(res.status < 300, JSON.stringify(res));
    for (const id of ids) {
      const saved = await stored(id);
      assert.ok(saved, `${id} saved`);
      assert.equal(saved.reversalEventId, undefined);
      assert.equal(saved.parentEventId, undefined);
    }
  });
});
