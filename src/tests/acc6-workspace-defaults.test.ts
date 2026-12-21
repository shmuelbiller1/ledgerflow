/**
 * ACC-6 B5: real HTTP authorization, workspace-detail coverage and global-default transactions.
 * Runs only against the synthetic PostgreSQL database selected by LF_TEST_DATABASE_URL.
 */
import test, { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';
import type { Server } from 'node:http';
import { callApi, closeServer, listenOnRandomPort, signTestJwt, useLiveApiEnv } from './helpers/liveApiServer';
import { registerAdminRoutes } from '../server/routes/adminRoutes';

const hasDb = Boolean(process.env.LF_TEST_DATABASE_URL);
type DefaultsAuditRow = { data: { details: {
  before: { defaults: Record<string, unknown>; workspaces: Array<{ id: string; values: Record<string, unknown> }> };
  after: { defaults: Record<string, unknown>; workspaces: Array<{ id: string; patch: Record<string, unknown> }> };
} } };

test('the workspace-defaults suite imports the canonical admin route registrar', () => {
  assert.equal(typeof registerAdminRoutes, 'function');
});

describe('ACC-6 B5: workspace detail and global defaults', { skip: !hasDb && 'needs LF_TEST_DATABASE_URL' }, () => {
  const tag = crypto.randomBytes(4).toString('hex');
  const adminUid = crypto.randomUUID();
  const targetUid = crypto.randomUUID();
  const adminEmail = `admin.defaults.${tag}@example.test`;
  const targetEmail = `target.defaults.${tag}@example.test`;
  const wsOwned = `ws_defaults_owned_${tag}`;
  const wsStranger = `ws_defaults_stranger_${tag}`;
  let adminToken = '';
  let targetToken = '';
  let server: Server | undefined;
  let base = '';
  let prevEnv: Record<string, string | undefined> = {};
  let db: Awaited<ReturnType<(typeof import('../server/db/firestore'))['getDb']>>;
  const api = (method: string, path: string, token: string, body?: unknown) =>
    callApi(base, method, path, { token, body });

  before(async () => {
    prevEnv = useLiveApiEnv('acc6-workspace-defaults');
    const [{ getDb }, { createApp }] = await Promise.all([import('../server/db/firestore'), import('../../server')]);
    db = getDb();
    await db.pool.query(
      `insert into auth.users (id, email, email_confirmed_at, raw_app_meta_data) values
       ($1::uuid, $2, now(), '{"admin":true,"role":"admin"}'::jsonb),
       ($3::uuid, $4, now(), '{"provider":"password"}'::jsonb)`,
      [adminUid, adminEmail, targetUid, targetEmail]);
    await db.collection('users').doc(adminUid).set({ uid: adminUid, email: adminEmail, role: 'admin', updatedAt: new Date().toISOString() });
    await db.collection('admins').doc(adminUid).set({ uid: adminUid, email: adminEmail, isAdmin: true, updatedAt: new Date().toISOString() });
    await db.collection('users').doc(targetUid).set({ uid: targetUid, email: targetEmail, role: 'client', updatedAt: new Date().toISOString() });
    await db.collection('workspaces').doc(wsOwned).set({ currency: 'USD', uid: targetUid, name: 'Defaults Owned', plan: 'free', members: [targetUid], createdAt: new Date().toISOString() });
    await db.collection('workspaces').doc(wsStranger).set({ currency: 'USD', uid: 'stranger', name: 'Defaults Stranger', plan: 'free', members: ['stranger'], createdAt: new Date().toISOString() });
    adminToken = await signTestJwt({ uid: adminUid, email: adminEmail, aal: 'aal2', authTimeOffsetSec: 0, appMetadata: { admin: true, role: 'admin' } });
    targetToken = await signTestJwt({ uid: targetUid, email: targetEmail, aal: 'aal2', appMetadata: {} });
    ({ server, base } = await listenOnRandomPort(await createApp()));
  });

  after(async () => {
    await closeServer(server);
    if (db) {
      await db.pool.query('delete from public."workspaces" where id = any($1::text[])', [[wsOwned, wsStranger]]);
      await db.pool.query('delete from public."users" where id = any($1::text[])', [[adminUid, targetUid]]);
      await db.pool.query('delete from public.admins where id = any($1::text[])', [[adminUid, targetUid]]);
      await db.pool.query('delete from public."platformGrants" where id like $1', [`%${tag}%`]);
      await db.pool.query('delete from public."auditLogs" where workspace_id = any($1::text[])', [[wsOwned, wsStranger]]);
      await db.pool.query(`delete from public."auditLogs" where workspace_id = 'system' and data->>'uid' = $1`, [adminUid]);
      await db.pool.query('delete from public."idempotencyKeys" where id like $1', [`%${tag}%`]);
      await db.pool.query('delete from auth.users where id = any($1::uuid[])', [[adminUid, targetUid]]);
      await db.terminate();
    }
    for (const [key, value] of Object.entries(prevEnv)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  });

  it('B5: workspace detail and defaults routes refuse signed-out and non-admin callers', async () => {
    const cases: Array<{ method: string; path: string; body?: unknown }> = [
      { method: 'GET', path: `/api/v1/admin/workspaces/${wsOwned}` },
      { method: 'GET', path: '/api/v1/admin/workspace-defaults' },
      { method: 'POST', path: '/api/v1/admin/workspace-defaults/preview', body: { defaults: { concurrentUserLimit: 50 } } },
      { method: 'PUT', path: '/api/v1/admin/workspace-defaults', body: { defaults: { concurrentUserLimit: 50 }, workspaceIds: [wsOwned] } },
    ];
    for (const item of cases) {
      const signedOut = await api(item.method, item.path, '', item.body);
      assert.ok([401, 403].includes(signedOut.status), `${item.method} ${item.path} refused a signed-out caller: ${signedOut.status}`);
      const wrongRole = await api(item.method, item.path, targetToken, item.body);
      assert.equal(wrongRole.status, 403, `${item.method} ${item.path} refused an ordinary customer`);
    }
  });

  it('B5: preview and apply use the same values, replay once, preserve protected fields and audit real before/after state', async () => {
    const defaultsRef = db.collection('admins').doc('workspaceDefaults');
    const previousDefaults = (await defaultsRef.get()).data();
    const originalWorkspace = (await db.collection('workspaces').doc(wsOwned).get()).data();
    assert.ok(originalWorkspace);
    const operationId = `defaults-${tag}`;
    const missingId = `ws_acc6_missing_${tag}`;
    try {
      await defaultsRef.set({ concurrentUserLimit: 50 }, { merge: true });
      await db.collection('workspaces').doc(wsOwned).set({
        concurrentUserLimit: 10, plan: 'free', computeCreditBalance: 1234, maxSeats: 7,
        stripeSubscriptionId: 'sub_test_acc6_defaults', subscriptionStatus: 'active',
      }, { merge: true });
      const defaults = { concurrentUserLimit: 77 };
      const preview = await api('POST', '/api/v1/admin/workspace-defaults/preview', adminToken, { defaults });
      assert.equal(preview.status, 200, JSON.stringify(preview.json));
      const previewBody = preview.json as { defaults: Record<string, unknown>; workspaces: Array<{ id: string; diffs: Array<{ field: string; current: unknown; default: unknown }> }> };
      assert.deepEqual(previewBody.defaults, defaults);
      assert.deepEqual(previewBody.workspaces.find(w => w.id === wsOwned)?.diffs,
        [{ field: 'concurrentUserLimit', current: 10, default: 77 }]);
      assert.equal((await defaultsRef.get()).data()?.concurrentUserLimit, 50, 'preview never saves the proposal');

      const payload = { defaults, workspaceIds: [wsOwned, wsOwned, missingId] };
      const first = await callApi(base, 'PUT', '/api/v1/admin/workspace-defaults', {
        token: adminToken, body: payload, headers: { 'x-operation-id': operationId },
      });
      assert.equal(first.status, 200, JSON.stringify(first.json));
      const firstBody = first.json as { data: { updated: Array<{ id: string; fields: string[] }>; skipped: Array<{ id: string; reason: string }> } };
      assert.deepEqual(firstBody.data.updated, [{ id: wsOwned, fields: ['concurrentUserLimit'] }], 'duplicate targets are applied once');
      assert.deepEqual(firstBody.data.skipped, [{ id: missingId, reason: 'workspace not found' }]);
      const retry = await callApi(base, 'PUT', '/api/v1/admin/workspace-defaults', {
        token: adminToken, body: payload, headers: { 'x-operation-id': operationId },
      });
      assert.equal(retry.status, 200, JSON.stringify(retry.json));
      assert.deepEqual(retry.json, first.json, 'an unchanged retry replays the committed outcome');
      const changed = await callApi(base, 'PUT', '/api/v1/admin/workspace-defaults', {
        token: adminToken, body: { defaults: { concurrentUserLimit: 78 }, workspaceIds: [wsOwned] }, headers: { 'x-operation-id': operationId },
      });
      assert.equal(changed.status, 409, 'the same operation id cannot carry a different policy');

      const stored = (await db.collection('workspaces').doc(wsOwned).get()).data()!;
      assert.equal(stored.concurrentUserLimit, 77);
      assert.equal(stored.plan, 'free');
      assert.equal(stored.computeCreditBalance, 1234);
      assert.equal(stored.maxSeats, 7);
      assert.equal(stored.stripeSubscriptionId, 'sub_test_acc6_defaults', 'paid facts are untouched');
      assert.equal((await defaultsRef.get()).data()?.concurrentUserLimit, 77);

      const audits = await db.pool.query<DefaultsAuditRow>(
        `select data from public."auditLogs" where workspace_id = 'system' and data->>'action' = 'ADMIN_WORKSPACE_DEFAULTS_APPLIED' and data->>'uid' = $1`,
        [adminUid]);
      assert.equal(audits.rows.length, 1, 'the retry and refused payload add no second audit row');
      const { before, after } = audits.rows[0].data.details;
      assert.equal(before.defaults.concurrentUserLimit, 50);
      assert.equal(before.workspaces.find(w => w.id === wsOwned)?.values.concurrentUserLimit, 10);
      assert.equal(after.defaults.concurrentUserLimit, 77);
      assert.equal(after.workspaces.find(w => w.id === wsOwned)?.patch.concurrentUserLimit, 77);
    } finally {
      await db.collection('workspaces').doc(wsOwned).set(originalWorkspace);
      if (previousDefaults) await defaultsRef.set(previousDefaults); else await defaultsRef.delete();
      await db.pool.query('delete from public."idempotencyKeys" where id = $1', [`system:ADMIN_WORKSPACE_DEFAULTS_APPLIED:${operationId}`]);
      await db.pool.query(`delete from public."auditLogs" where workspace_id = 'system' and data->>'action' = 'ADMIN_WORKSPACE_DEFAULTS_APPLIED' and data->>'uid' = $1`, [adminUid]);
    }
  });

  it('B5: workspace detail lists only active grants owned by that workspace’s owners', async () => {
    const ownedGrant = `grant_owned_${tag}`;
    const strangerGrant = `grant_stranger_${tag}`;
    const expiredGrant = `grant_expired_${tag}`;
    const ids = [ownedGrant, strangerGrant, expiredGrant];
    const base = {
      kind: 'tester', scope: 'all_owned_workspaces', reason: 'workspace detail coverage fixture',
      grantedBy: { uid: adminUid, email: adminEmail }, grantedAt: new Date().toISOString(), status: 'active',
    };
    const rows = [
      { id: ownedGrant, uid: targetUid, email: targetEmail, expiresAt: null },
      { id: strangerGrant, uid: 'stranger', email: 'stranger@example.test', expiresAt: null },
      { id: expiredGrant, uid: targetUid, email: targetEmail, expiresAt: new Date(Date.now() - 60_000).toISOString() },
    ];
    for (const row of rows) await db.collection('platformGrants').doc(row.id).set({ ...base, ...row });
    try {
      const owned = await api('GET', `/api/v1/admin/workspaces/${wsOwned}`, adminToken);
      assert.equal(owned.status, 200, JSON.stringify(owned.json));
      const ownedIds = (owned.json as { grants: Array<{ id: string }> }).grants.map(g => g.id);
      assert.ok(ownedIds.includes(ownedGrant));
      assert.ok(!ownedIds.includes(strangerGrant), 'another customer’s platform-wide grant is not coverage here');
      assert.ok(!ownedIds.includes(expiredGrant), 'an expired grant is not active coverage');

      const stranger = await api('GET', `/api/v1/admin/workspaces/${wsStranger}`, adminToken);
      assert.equal(stranger.status, 200, JSON.stringify(stranger.json));
      const strangerIds = (stranger.json as { grants: Array<{ id: string }> }).grants.map(g => g.id);
      assert.ok(strangerIds.includes(strangerGrant));
      assert.ok(!strangerIds.includes(ownedGrant));
    } finally {
      await db.pool.query('delete from public."platformGrants" where id = any($1::text[])', [ids]);
    }
  });

});
