/**
 * J-14: before importing, the screen says how many rows will be added, skipped as duplicates and refused,
 * and the numbers match what the import then does. The screen's "Check" is the same route with
 * `dryRun: true`; this proves, against the real route and database, that the check's counts are the
 * import's counts, that the check writes nothing, and that a row the check marks as refused (with its reason) makes the
 * import refuse the file.
 */
import test, { after, before, describe } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';

const url = process.env.LF_TEST_DATABASE_URL;

describe('J-14 import counts: the check says what the import does', { skip: !url && 'LF_TEST_DATABASE_URL not set' }, () => {
  const ws = `ws_j14_${crypto.randomBytes(4).toString('hex')}`;
  const OWNER = 'owner-j14';
  let server: Server;
  let base = '';
  let db: import('../server/db/pgFirestore').Firestore;

  const send = async (body: unknown) => {
    const res = await fetch(`${base}/api/v1/workspaces/${ws}/import-records`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() as { created?: number; skipped?: Array<{ row: number; message: string }>; errors?: Array<{ row: number; message: string }>; details?: Array<{ row: number; message: string }> } };
  };
  const customerNames = async () => (await db.collection('customers').where('workspaceId', '==', ws).get()).docs.map(d => String(d.data().name)).sort();

  before(async () => {
    process.env.DATABASE_URL = url;
    const express = (await import('express')).default;
    const { workspaceRouter } = await import('../server/routes/workspaceRoutes');
    db = (await import('../server/db/firestore')).getDb();
    await db.collection('workspaces').doc(ws).set({ uid: OWNER, name: 'J-14 Books', currency: 'USD', timezone: 'UTC', members: [OWNER] });
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => { (req as unknown as { user: { uid: string; email: string } }).user = { uid: OWNER, email: 'owner@j14.test' }; next(); });
    app.use('/api/v1/workspaces', workspaceRouter);
    server = app.listen(0);
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  after(async () => {
    server?.close();
    for (const table of ['customers', 'auditLogs', 'idempotencyKeys', 'importBatches', 'workspaces']) {
      await db.pool.query(`delete from public."${table}" where workspace_id = $1 or id = $1`, [ws]).catch(() => undefined);
    }
    await db.terminate();
  });

  test('the check counts added and skipped rows, writes nothing, and the import then does exactly that', async () => {
    const first = await send({ kind: 'customers', rows: [{ name: 'Acme Ltd' }] });
    assert.equal(first.status, 200, JSON.stringify(first.body));
    const file = { kind: 'customers', rows: [{ name: 'Acme Ltd' }, { name: 'Beta Co' }, { name: 'Gamma Inc' }] };

    const check = await send({ ...file, dryRun: true });
    assert.equal(check.status, 200, JSON.stringify(check.body));
    assert.equal(check.body.created, 2);
    assert.deepEqual(check.body.skipped?.map(s => s.row), [2], 'row 2 of the file (after the header) is the existing Acme');
    assert.deepEqual(await customerNames(), ['Acme Ltd'], 'the check writes nothing');

    const imported = await send(file);
    assert.equal(imported.status, 200, JSON.stringify(imported.body));
    assert.equal(imported.body.created, check.body.created);
    assert.deepEqual(imported.body.skipped, check.body.skipped);
    assert.deepEqual(await customerNames(), ['Acme Ltd', 'Beta Co', 'Gamma Inc']);
  });

  test('the check names each refused row and its reason; the import then refuses the file and writes nothing', async () => {
    const file = { kind: 'customers', rows: [{ name: 'Delta LLC' }, { name: '' }] };
    const check = await send({ ...file, dryRun: true });
    assert.equal(check.status, 200, JSON.stringify(check.body));
    assert.equal(check.body.created, 1);
    assert.deepEqual(check.body.errors?.map(e => e.row), [3], 'row 3 (the empty name) will be refused');
    assert.ok(check.body.errors?.[0].message, 'the check says why');

    const imported = await send(file);
    assert.equal(imported.status, 400, JSON.stringify(imported.body));
    assert.deepEqual(imported.body.details, check.body.errors, 'the import refuses for the reason the check gave');
    assert.deepEqual(await customerNames(), ['Acme Ltd', 'Beta Co', 'Gamma Inc'], 'nothing of a refused file is written');
  });
});
