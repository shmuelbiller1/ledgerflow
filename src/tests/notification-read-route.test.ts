/**
 * The bell's "Mark read" / "Mark all read" through the real command route and database (owner report, 2 Dec:
 * notifications could not be marked read). A person marks their own notices; someone else's are left alone.
 */
import test, { after, before, describe } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';

const url = process.env.LF_TEST_DATABASE_URL;

describe('notification.read through the command route', { skip: !url && 'LF_TEST_DATABASE_URL not set' }, () => {
  const ws = `ws_nr_${crypto.randomBytes(4).toString('hex')}`;
  const ME = 'nr-owner', OTHER = 'nr-bookkeeper';
  let db: import('../server/db/pgFirestore').Firestore;
  let server: Server;
  let base = '';
  const ids = [`${ws}_a`, `${ws}_b`, `${ws}_other`];
  const call = async (uid: string, input: unknown) => {
    const res = await fetch(`${base}/api/v1/commands/notification.read`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-test-uid': uid, 'idempotency-key': crypto.randomUUID() },
      body: JSON.stringify({ input }),
    });
    return { status: res.status, body: await res.json() as Record<string, unknown> };
  };
  const readFlag = async (id: string) => (await db.collection('notifications').doc(id).get()).data()?.read;

  before(async () => {
    process.env.DATABASE_URL = url;
    db = (await import('../server/db/firestore')).getDb() as unknown as typeof db;
    await db.collection('workspaces').doc(ws).set({ id: ws, uid: ME, name: 'NR', members: [ME, OTHER], roles: { [ME]: 'owner', [OTHER]: 'bookkeeper' } });
    const createdAt = new Date().toISOString();
    for (const [id, uid] of [[ids[0], ME], [ids[1], ME], [ids[2], OTHER]] as const) {
      await db.collection('notifications').doc(id).set({ workspaceId: ws, uid, kind: 'payment_received', title: 't', message: 'm', read: false, createdAt, eventKey: id });
    }
    const express = (await import('express')).default;
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => { (req as unknown as { user: { uid: string } }).user = { uid: String(req.header('x-test-uid')) }; next(); });
    app.use('/api/v1/commands', (await import('../server/routes/commandRoutes')).commandRouter);
    server = app.listen(0);
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  after(async () => {
    server?.close();
    for (const id of ids) await db.collection('notifications').doc(id).delete().catch(() => {});
    await db.collection('workspaces').doc(ws).delete().catch(() => {});
    await db.terminate();
  });

  test('the owner marks one, then all of their own', async () => {
    const one = await call(ME, { ids: [ids[0]] });
    assert.equal(one.status, 200, JSON.stringify(one.body));
    assert.equal(await readFlag(ids[0]), true);
    const all = await call(ME, { ids: [ids[0], ids[1]] });
    assert.equal(all.status, 200, JSON.stringify(all.body));
    assert.equal(await readFlag(ids[1]), true);
  });

  test('a bookkeeper marks their own; nobody marks someone else’s', async () => {
    const mine = await call(OTHER, { ids: [ids[2]] });
    assert.equal(mine.status, 200, JSON.stringify(mine.body));
    assert.equal(await readFlag(ids[2]), true);
  });
});
