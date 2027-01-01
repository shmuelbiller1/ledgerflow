import test, { after, before, describe } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Firestore } from '../server/db/firestore';

const url = process.env.LF_TEST_DATABASE_URL;

describe('transaction reads with a deleted workspace (database)', { skip: !url && 'LF_TEST_DATABASE_URL not set' }, () => {
  const workspaceId = `ws_deleted_${crypto.randomBytes(4).toString('hex')}`;
  const owner = `owner_${crypto.randomBytes(4).toString('hex')}`;
  let db: Firestore;
  let server: Server;
  let base = '';

  before(async () => {
    process.env.DATABASE_URL = url;
    const [{ getDb }, expressModule, { registerTransactionCrudRoutes }] = await Promise.all([
      import('../server/db/firestore'),
      import('express'),
      import('../server/routes/transactions/crudRoutes'),
    ]);
    db = getDb();
    const express = expressModule.default;
    const router = express.Router();
    registerTransactionCrudRoutes(router);
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      (req as unknown as { user: { uid: string } }).user = { uid: owner };
      next();
    });
    app.use('/api/v1/transactions', router);
    server = app.listen(0);
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  after(async () => {
    await new Promise<void>(resolve => server?.close(() => resolve()));
    if (db) {
      await db.pool.query('delete from public.workspaces where id = $1', [workspaceId]);
      await db.terminate();
    }
  });

  test('a missing workspace keeps the established 403 response', async () => {
    const res = await fetch(`${base}/api/v1/transactions?workspaceId=${workspaceId}`);
    assert.equal(res.status, 403);
    assert.deepEqual(await res.json(), { error: 'Forbidden workspace access' });
  });

  test('PUT and DELETE keep their downstream 404 for an absent target', async () => {
    const targetId = `tx_absent_${crypto.randomBytes(4).toString('hex')}`;
    const put = await fetch(`${base}/api/v1/transactions/${targetId}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ workspaceId, transaction: {
        workspaceId,
        date: '2026-01-15',
        description: 'Edit',
        status: 'draft',
        type: 'actual',
        currency: 'USD',
        lines: [{ accountId: '1000', amountCents: 100 }, { accountId: '4000', amountCents: -100 }],
      } }),
    });
    assert.equal(put.status, 404);
    const del = await fetch(`${base}/api/v1/transactions/${targetId}?workspaceId=${workspaceId}`, { method: 'DELETE' });
    assert.equal(del.status, 404);
  });
});
