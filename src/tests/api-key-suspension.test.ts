/**
 * #1335 review P1 — a suspended person's API key stops working.
 *
 * Suspension deliberately preserves workspace membership and roles, and the `lf_` key branch
 * builds the request user from the key's stored uid: session revocation alone never contained
 * this credential, and the server-side reads behind it bypass the browser RLS gate. The issuer's
 * suspension policy (auth ban OR profile `accountStatus: 'suspended'`) must apply during
 * API-key authentication itself.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';
import type { Server } from 'node:http';
import { apiAuthenticate, requiredApiKeyScope } from '../server/auth/apiAuthenticate';

const hasDb = Boolean(process.env.LF_TEST_DATABASE_URL);

describe('a suspended issuer cannot keep using a workspace API key', { skip: !hasDb && 'needs LF_TEST_DATABASE_URL' }, () => {
  const tag = crypto.randomBytes(4).toString('hex');
  const ws = `ws_keysusp_${tag}`;
  const owner = crypto.randomUUID();
  const admin = crypto.randomUUID();
  const secret = crypto.randomBytes(16).toString('hex');
  const keyId = `lf_id_${ws}_${crypto.randomBytes(4).toString('hex')}`;
  const keyHash = crypto.createHash('sha256').update(secret).digest('hex');
  const badSecret = crypto.randomBytes(16).toString('hex');
  let badKeyId = '';
  const badKeyHash = crypto.createHash('sha256').update(badSecret).digest('hex');
  let prevEnv: Record<string, string | undefined> = {};
  let db: Awaited<ReturnType<(typeof import('../server/db/firestore'))['getDb']>>;
  let server: Server | undefined;
  let base = '';

  type CallResult = { next: boolean; status?: number; body?: Record<string, unknown> };
  const call = async (): Promise<CallResult> => {
    const req = {
      headers: { authorization: `Bearer ${keyId}.${secret}` },
      method: 'GET',
      originalUrl: '/api/v1/status',
      url: '/api/v1/status',
    } as unknown as Parameters<typeof apiAuthenticate>[0];
    let status: number | undefined;
    let body: Record<string, unknown> | undefined;
    const res = {
      status(code: number) { status = code; return this; },
      json(payload: Record<string, unknown>) { body = payload; return this; },
    } as unknown as Parameters<typeof apiAuthenticate>[1];
    let nextCalled = false;
    await apiAuthenticate(req, res, (() => { nextCalled = true; }) as Parameters<typeof apiAuthenticate>[2]);
    return { next: nextCalled, status, body };
  };

  before(async () => {
    prevEnv = { ...process.env };
    process.env.DATABASE_URL = process.env.LF_TEST_DATABASE_URL;
    const { getDb } = await import('../server/db/firestore');
    db = getDb();

    await db.pool.query(
      `insert into auth.users (id, email, email_confirmed_at, raw_app_meta_data)
       values ($1::uuid, $2, now(), '{"provider":"password"}'::jsonb), ($3::uuid, $4, now(), '{"provider":"password"}'::jsonb)`,
      [owner, `keysusp.${tag}@example.test`, admin, `keysusp-admin.${tag}@example.test`]);
    await db.collection('users').doc(owner).set({
      uid: owner, email: `keysusp.${tag}@example.test`, role: 'client',
      createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    });
    // The suspension service authorizes its actor against the current directory, not a JWT claim.
    await db.collection('users').doc(admin).set({
      uid: admin, email: `keysusp-admin.${tag}@example.test`, role: 'admin',
      createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    });
    await db.collection('admins').doc(admin).set({
      uid: admin, email: `keysusp-admin.${tag}@example.test`, isAdmin: true,
      updatedAt: new Date().toISOString(),
    });
    await db.collection('workspaces').doc(ws).set({
      uid: owner, name: 'Key Suspension', currency: 'USD', members: [owner],
      createdAt: new Date().toISOString(),
    });
    await db.collection('apiKeys').doc(keyId).set({
      workspaceId: ws, uid: owner, name: 'suspension key', keyHash,
      scopes: [requiredApiKeyScope('GET', '/api/v1/status')], expiresAt: 'never',
    });
    // a legacy/malformed row whose stored issuer is not a uuid: it must FAIL CLOSED
    badKeyId = `lf_id_${ws}_${crypto.randomBytes(4).toString('hex')}`;
    await db.collection('apiKeys').doc(badKeyId).set({
      workspaceId: ws, uid: 'not-a-uuid', name: 'legacy key', keyHash: badKeyHash,
      scopes: [requiredApiKeyScope('GET', '/api/v1/status')], expiresAt: 'never',
    });

    const express = (await import('express')).default;
    const app = express();
    app.use(express.json());
    // the middleware under test, mounted exactly like the routes that call it
    app.get('/api/v1/status', apiAuthenticate, (_req, res) => { res.json({ status: 'ok' }); });
    server = app.listen(0);
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  });

  after(async () => {
    server?.close();
    if (db) {
      await db.pool.query('delete from auth.sessions where user_id = $1::uuid', [owner]);
      await db.pool.query('delete from auth.users where id = any($1::uuid[])', [[owner, admin]]);
      await db.pool.query('delete from public."users" where id = any($1::text[])', [[owner, admin]]);
      await db.pool.query('delete from public.admins where id = $1', [admin]);
      await db.pool.query('delete from public."workspaces" where id = $1', [ws]);
      await db.pool.query(`delete from public."apiKeys" where id = any($1)`, [[keyId, badKeyId].filter(Boolean)]);
      // only this file's rows: clearing the whole 'system' chain deleted other suites' audit rows while they ran
      await db.pool.query('delete from public."auditLogs" where workspace_id = $1', [ws]);
      await db.pool.query(`delete from public."auditLogs" where workspace_id = 'system' and (data->>'uid' = any($1::text[]) or data->>'entityId' = any($1::text[]))`, [[owner, admin, ws]]);
      await db.terminate();
    }
    process.env = prevEnv;
  });

  it('refuses the key on profile suspension and on the auth ban, and restores it on reactivate', async () => {
    const { suspendPlatformUser, reactivatePlatformUser } = await import('../server/services/adminIdentityService');
    const target = { uid: owner, email: `keysusp.${tag}@example.test` };
    const actor = { uid: admin, email: `keysusp-admin.${tag}@example.test` };

    // HTTP-level too: the mounted middleware refuses before any handler runs
    const activeRes = await fetch(`${base}/api/v1/status`, { headers: { authorization: `Bearer ${keyId}.${secret}` } });
    assert.equal(activeRes.status, 200, 'an active issuer uses its key normally');

    const suspended = await suspendPlatformUser(db, actor, target, 'API key containment drill');
    assert.equal(suspended.enforcement, 'complete');

    const refused = await call();
    assert.equal(refused.next, false, 'the suspended issuer never reaches the handler');
    assert.equal(refused.status, 401);
    assert.match(String(refused.body?.message || ''), /suspended/i);

    // each gate refuses on its own, exactly like the browser RLS boundary
    await db.pool.query('update auth.users set banned_until = null where id = $1::uuid', [owner]);
    const profileOnly = await call();
    assert.equal(profileOnly.next, false, 'the profile gate refuses even without the auth ban');
    assert.equal(profileOnly.status, 401);

    const reactivated = await reactivatePlatformUser(db, actor, target);
    assert.equal(reactivated.enforcement, 'complete');
    await db.pool.query(
      `update auth.users set banned_until = now() + interval '1 day' where id = $1::uuid`, [owner]);
    const { forgetBannedUser } = await import('../server/auth/supabaseAuth');
    forgetBannedUser(owner);
    const banOnly = await call();
    assert.equal(banOnly.next, false, 'the auth ban refuses on its own');
    assert.equal(banOnly.status, 401);

    await db.pool.query('update auth.users set banned_until = null where id = $1::uuid', [owner]);
    forgetBannedUser(owner);
    const recovered = await call();
    assert.equal(recovered.next, true, 'clearing both gates restores the key');
  });

  it('a key row whose stored issuer is not a uuid fails closed (AI#1)', async () => {
    // the suspension check cannot run without a valid issuer identity — refusing is the only
    // safe answer; skipping the check would let any malformed legacy row through unverified
    const callBad = async (): Promise<CallResult> => {
      const req = {
        headers: { authorization: `Bearer ${badKeyId}.${badSecret}` },
        method: 'GET',
        originalUrl: '/api/v1/status',
        url: '/api/v1/status',
      } as unknown as Parameters<typeof apiAuthenticate>[0];
      let status: number | undefined;
      let body: Record<string, unknown> | undefined;
      const res = {
        status(code: number) { status = code; return this; },
        json(payload: Record<string, unknown>) { body = payload; return this; },
      } as unknown as Parameters<typeof apiAuthenticate>[1];
      let nextCalled = false;
      await apiAuthenticate(req, res, (() => { nextCalled = true; }) as Parameters<typeof apiAuthenticate>[2]);
      return { next: nextCalled, status, body };
    };
    const refused = await callBad();
    assert.equal(refused.next, false, 'a non-uuid issuer must never reach the handler');
    assert.equal(refused.status, 401);
    assert.match(String(refused.body?.message || ''), /corrupt/i);
  });
});
