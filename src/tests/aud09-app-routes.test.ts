/**
 * AUD-09 step 3: the write routes registered on the app itself (not on a router), with real sign-in tokens.
 * API keys: only an owner makes one, and only an owner revokes one; a platform admin who is not a workspace
 * member gets the missing-key 404. Before this, any member who could post (accountant, bookkeeper) could revoke a key.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { TestSignIn } from './helpers/testSignIn';

const url = process.env.LF_TEST_DATABASE_URL;
process.env.SUPABASE_URL = 'https://example-project.supabase.co';
const token = (sub: string, admin = false) => new TestSignIn({ role: 'authenticated', app_metadata: { provider: 'email', ...(admin ? { admin: true } : {}) }, sub, email: `${sub.slice(0, 8)}@example.com`, aal: 'aal2' })
  .setIssuer('https://example-project.supabase.co/auth/v1').setAudience('authenticated')
  .setIssuedAt().setExpirationTime('1h').sign();

type Db = { pool: { query: (q: string, p: unknown[]) => Promise<unknown> }; terminate: () => Promise<void>; collection: (n: string) => { doc: (id: string) => { set: (d: object) => Promise<unknown>; get: () => Promise<{ exists: boolean }> } } };

describe('AUD-09 step 3: API keys (routes on the app)', { skip: !url && 'needs LF_TEST_DATABASE_URL' }, () => {
  const ws = `aud09k_${crypto.randomBytes(4).toString('hex')}`;
  const [owner, book, viewer, stranger, platformAdmin] = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
  let server: Server | undefined;
  let base = '';
  let db: Db;
  const call = async (uid: string, method: string, path: string, body?: object) =>
    { const r = await fetch(base + path, { method, headers: { "content-type": "application/json", authorization: `Bearer ${await token(uid, uid === platformAdmin)}` }, ...(body ? { body: JSON.stringify(body) } : {}) }); return r.status; };
  const seedKey = async (id: string) => db.collection('apiKeys').doc(id).set({ id, workspaceId: ws, uid: owner, name: 'k', hash: 'x', scopes: [] });

  before(async () => {
    process.env.DATABASE_URL = url;
    db = (await import('../server/db/firestore')).getDb() as unknown as Db;
    for (const id of [owner, book, viewer, stranger, platformAdmin]) {
      await db.pool.query('insert into auth.users (id, email, email_confirmed_at) values ($1, $2, now())', [id, `${id.slice(0, 8)}@example.com`]);
    }
    // A JWT admin claim is only a hint. Provision the directory authority used by the route,
    // without adding this administrator to the workspace's member list.
    await db.collection('users').doc(platformAdmin).set({ uid: platformAdmin, email: `${platformAdmin.slice(0, 8)}@example.com`, role: 'admin', updatedAt: new Date().toISOString() });
    await db.collection('admins').doc(platformAdmin).set({ uid: platformAdmin, email: `${platformAdmin.slice(0, 8)}@example.com`, isAdmin: true, updatedAt: new Date().toISOString() });
    await db.collection('workspaces').doc(ws).set({ uid: owner, name: 'Keys', currency: 'USD', timezone: 'UTC', members: [owner, book, viewer], roles: { [book]: 'bookkeeper', [viewer]: 'viewer' }, bypassBilling: true });
    const express = (await import('express')).default;
    const { registerApiKeysRoutes } = await import('../server/routes/apiKeysRoutes');
    const app = express();
    app.use(express.json());
    registerApiKeysRoutes(app, {} as never);
    server = app.listen(0);
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  after(async () => {
    server?.close();
    try {
      for (const t of ['apiKeys', 'auditLogs']) await db?.pool.query(`delete from public."${t}" where workspace_id = $1`, [ws]);
      await db?.pool.query(`delete from public."workspaces" where id = $1`, [ws]);
      await db?.pool.query('delete from public.admins where id = $1', [platformAdmin]);
      await db?.pool.query('delete from public."users" where id = $1', [platformAdmin]);
      await db?.pool.query('delete from auth.users where id = any($1::uuid[])', [[owner, book, viewer, stranger, platformAdmin]]);
    } finally {
      await db?.terminate();
    }
  });

  it('only an owner makes a key', async () => {
    for (const uid of [stranger, viewer, book]) assert.equal(await call(uid, 'POST', '/api/v1/keys/provision', { workspaceId: ws, name: 'k' }), 403, `${uid} refused`);
    assert.equal(await call(owner, 'POST', '/api/v1/keys/provision', { workspaceId: ws, name: 'k', scopes: ['read:transactions'] }), 201);
  });

  it('only an owner revokes a workspace key', async () => {
    const key = `lf_id_${ws}_test`;
    await seedKey(key);
    for (const uid of [viewer, book]) assert.equal(await call(uid, 'DELETE', `/api/v1/keys/revoke/${key}`), 403, `${uid} refused`);
    assert.equal(await call(stranger, 'DELETE', `/api/v1/keys/revoke/${key}`), 404, 'a non-member gets the missing-key answer');
    assert.equal((await db.collection('apiKeys').doc(key).get()).exists, true, 'the key is still there');
    assert.equal(await call(owner, 'DELETE', `/api/v1/keys/revoke/${key}`), 200);
    assert.equal((await db.collection('apiKeys').doc(key).get()).exists, false);
  });

  it('K1 revoke: an unknown id and a key of another workspace get the same 404', async () => {
    const key = `lf_id_${ws}_revoke_probe`;
    await seedKey(key);
    const remove = async (uid: string, id: string) => {
      const response = await fetch(`${base}/api/v1/keys/revoke/${id}`, {
        method: 'DELETE', headers: { authorization: `Bearer ${await token(uid)}` },
      });
      return { status: response.status, text: await response.text() };
    };
    const missing = await remove(stranger, 'lf_id_nothing_revoke_0000');
    const foreign = await remove(stranger, key);
    assert.equal(missing.status, 404, 'an unknown id is not found');
    assert.equal(foreign.status, 404, 'a key of another workspace is not found either');
    assert.equal(foreign.text, missing.text, 'the two answers are indistinguishable');
    assert.equal((await db.collection('apiKeys').doc(key).get()).exists, true, 'the key is untouched');
  });

  it('a platform admin who is not in the workspace gets the missing-key 404', async () => {
    const key = `lf_id_${ws}_admin`;
    await seedKey(key);
    assert.equal(await call(platformAdmin, 'DELETE', `/api/v1/keys/revoke/${key}`), 404);
    assert.equal((await db.collection('apiKeys').doc(key).get()).exists, true, 'the key is still there');
  });

  // K1 (OPEN-3121): the rename answer must not depend on a key the caller may not know about
  it('PATCH answers a stranger the same as a missing id, and still renames for the owner', async () => {
    const key = `lf_id_${ws}_rename`;
    await seedKey(key);
    const missing = await call(stranger, 'PATCH', '/api/v1/keys/lf_id_nothing_0000', { name: 'Anything' });
    assert.equal(missing, 404, 'an unknown id is not found');
    assert.equal(await call(stranger, 'PATCH', `/api/v1/keys/${key}`, { name: 'Anything' }), missing,
      'a key of this workspace is indistinguishable from a missing one for a stranger');
    assert.equal((await db.collection('apiKeys').doc(key).get()).exists, true, 'the key is untouched');
    assert.equal(await call(viewer, 'PATCH', `/api/v1/keys/${key}`, { name: 'Anything' }), 403,
      'a member who is not an owner is refused by the role check, not by the lookup');
    assert.equal(await call(owner, 'PATCH', `/api/v1/keys/${key}`, { name: 'Renamed by owner' }), 200);
    const after = (await db.collection('apiKeys').doc(key).get()) as { exists: boolean; data(): { name?: string } };
    assert.equal(after.data().name, 'Renamed by owner');
  });
});
