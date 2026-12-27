/** SF-43/SF-44: admin grant retry scope and stable orphan paging over real HTTP and PostgreSQL. */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { Server } from 'node:http';
import { callApi, closeServer, listenOnRandomPort, signTestJwt, useLiveApiEnv } from './helpers/liveApiServer';

const hasDb = Boolean(process.env.LF_TEST_DATABASE_URL);

describe('SF-43/SF-44: admin directory retries and orphan paging', { skip: !hasDb && 'needs LF_TEST_DATABASE_URL' }, () => {
  const tag = crypto.randomBytes(4).toString('hex');
  const adminUid = crypto.randomUUID();
  const targetUid = crypto.randomUUID();
  const adminEmail = `admin.sf44.${tag}@example.test`;
  const targetEmail = `target.sf44.${tag}@example.test`;
  const wsOwned = `ws_sf44_owned_${tag}`;
  let adminToken = '';
  let server: Server | undefined;
  let base = '';
  let prevEnv: Record<string, string | undefined> = {};
  let db: Awaited<ReturnType<(typeof import('../server/db/firestore'))['getDb']>>;
  const api = (method: string, path: string, body?: unknown) => callApi(base, method, path, { token: adminToken, body });
  const previewGrant = async (body: Record<string, unknown>) => {
    const preview = await api('POST', '/api/v1/admin/platform-grants/preview', body);
    assert.equal(preview.status, 200, JSON.stringify(preview.json));
    return (preview.json as { data: { previewId: string } }).data;
  };

  before(async () => {
    prevEnv = useLiveApiEnv('sf43-sf44');
    const firestoreModule = await import('../server/db/firestore');
    const serverModule = await import('../../server');
    db = firestoreModule.getDb();
    const inserted = await db.pool.query(
      `insert into auth.users (id, email, email_confirmed_at, raw_app_meta_data)
       values ($1::uuid, $2, now(), '{"admin":true,"role":"admin"}'::jsonb),
              ($3::uuid, $4, now(), '{"provider":"password"}'::jsonb)
       returning id`,
      [adminUid, adminEmail, targetUid, targetEmail],
    );
    assert.equal(inserted.rowCount, 2, 'both SF test identities exist');
    const now = new Date().toISOString();
    await Promise.all([
      db.collection('users').doc(adminUid).set({ uid: adminUid, email: adminEmail, role: 'admin', updatedAt: now }),
      db.collection('admins').doc(adminUid).set({ uid: adminUid, email: adminEmail, isAdmin: true, updatedAt: now }),
      db.collection('users').doc(targetUid).set({ uid: targetUid, email: targetEmail, role: 'client', createdAt: now, updatedAt: now }),
      db.collection('workspaces').doc(wsOwned).set({ currency: 'USD', uid: targetUid, name: 'SF Owned', plan: 'free', members: [targetUid], createdAt: now }),
    ]);
    adminToken = await signTestJwt({ uid: adminUid, email: adminEmail, aal: 'aal2', authTimeOffsetSec: 0, appMetadata: { admin: true, role: 'admin' } });
    const listening = await listenOnRandomPort(await serverModule.createApp());
    server = listening.server;
    base = listening.base;
  });

  after(async () => {
    await closeServer(server);
    if (db) {
      await db.pool.query('delete from public.workspaces where id = $1', [wsOwned]);
      await db.pool.query('delete from public."users" where id in ($1, $2)', [adminUid, targetUid]);
      await db.pool.query('delete from public.admins where id in ($1, $2)', [adminUid, targetUid]);
      await db.pool.query(`delete from public."platformGrants" where data->>'uid' = $1 or data->>'email' = $2`, [targetUid, targetEmail]);
      await db.pool.query('delete from public."auditLogs" where workspace_id = $1', [wsOwned]);
      await db.pool.query(`delete from public."auditLogs" where workspace_id = 'system' and (data->>'uid' = $1 or data->>'entityId' = $2)`, [adminUid, targetUid]);
      await db.pool.query('delete from public."idempotencyKeys" where id like $1', [`%${tag}%`]);
      await db.pool.query('delete from auth.users where id in ($1::uuid, $2::uuid)', [adminUid, targetUid]);
      await db.terminate();
    }
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
  });

  it('SF-43: a later-books "no" grant retry compares against the workspace list stored with the grant', async () => {
    const laterWs = `ws_sf44_later_${tag}`;
    const operationId = `sf43-${tag}-${crypto.randomBytes(4).toString('hex')}`;
    const body = {
      uid: targetUid, kind: 'complimentary' as const, level: 'pro' as const,
      scope: 'all_owned_workspaces' as const, laterBooks: false,
      reason: 'SF-43 later-books retry fixture', operationId,
    };
    let grantId = '';
    try {
      const preview = await previewGrant(body);
      const first = await api('POST', '/api/v1/admin/platform-grants', { ...body, previewId: preview.previewId });
      assert.equal(first.status, 200, JSON.stringify(first.json));
      grantId = (first.json as { data: { grant: { id: string } } }).data.grant.id;

      // The person opens another workspace after the first request committed but before the retry.
      await db.collection('workspaces').doc(laterWs).set({
        currency: 'USD', uid: targetUid, name: 'SF Later', plan: 'free', members: [targetUid],
        createdAt: new Date().toISOString(),
      });
      const retry = await api('POST', '/api/v1/admin/platform-grants', { ...body, previewId: preview.previewId });
      assert.equal(retry.status, 200, `the retry replays instead of 409: ${JSON.stringify(retry.json)}`);
      assert.deepEqual(retry.json, first.json, 'the retry answers with the committed grant');
    } finally {
      await db.collection('workspaces').doc(laterWs).delete();
      if (grantId) await db.pool.query(`delete from public."platformGrants" where id = $1`, [grantId]);
    }
  });

  it('SF-43: a committed grant retry refuses a changed scope or workspaceIds', async () => {
    const extraWs = `ws_sf44_extra_${tag}`;
    const operationId = `sf43-payload-${tag}-${crypto.randomBytes(4).toString('hex')}`;
    const body = {
      uid: targetUid, kind: 'complimentary' as const, level: 'pro' as const,
      scope: 'selected_workspaces' as const, workspaceIds: [wsOwned], laterBooks: false,
      reason: 'SF-43 changed request fixture', operationId,
    };
    let grantId = '';
    try {
      await db.collection('workspaces').doc(extraWs).set({
        currency: 'USD', uid: targetUid, name: 'SF Extra', plan: 'free', members: [targetUid],
        createdAt: new Date().toISOString(),
      });
      const preview = await previewGrant(body);
      const first = await api('POST', '/api/v1/admin/platform-grants', { ...body, previewId: preview.previewId });
      assert.equal(first.status, 200, JSON.stringify(first.json));
      grantId = (first.json as { data: { grant: { id: string } } }).data.grant.id;

      const changedIds = await api('POST', '/api/v1/admin/platform-grants', {
        ...body, workspaceIds: [wsOwned, extraWs], previewId: preview.previewId,
      });
      assert.equal(changedIds.status, 409, `changed workspaceIds must not replay: ${JSON.stringify(changedIds.json)}`);

      const changedScope = await api('POST', '/api/v1/admin/platform-grants', {
        ...body, scope: 'all_owned_workspaces', previewId: preview.previewId,
      });
      assert.equal(changedScope.status, 409, `changed scope must not replay: ${JSON.stringify(changedScope.json)}`);
    } finally {
      await db.collection('workspaces').doc(extraWs).delete();
      if (grantId) await db.pool.query(`delete from public."platformGrants" where id = $1`, [grantId]);
    }
  });

  it('SF-44: many sign-in accounts without a profile page over a stable key and never yield an empty page while more remain', async () => {
    const batch = `sf44.${tag}.`;
    const stamp = '2026-01-15T12:00:00.123000Z';
    await db.pool.query(
      `insert into auth.users (id, email, email_confirmed_at, raw_app_meta_data, created_at)
       select gen_random_uuid(), $1 || n || '@example.test', now(), '{"provider":"password"}'::jsonb,
              $2::timestamptz + (((n - 1) / 5) * interval '1 microsecond')
         from generate_series(1, 60) as n`,
      [batch, stamp]);
    try {
      const seen = new Set<string>();
      let cursor: string | undefined;
      let pages = 0;
      do {
        const qs = new URLSearchParams({ search: batch, limit: '7' });
        if (cursor) qs.set('startAfter', cursor);
        const res = await api('GET', `/api/v1/admin/users?${qs}`);
        assert.equal(res.status, 200, JSON.stringify(res.json));
        const body = res.json as { users: { uid: string }[]; nextStartAfter?: string };
        assert.ok(body.users.length > 0, `page ${pages} is empty while more remain`);
        for (const u of body.users) {
          assert.ok(!seen.has(u.uid), 'a stable keyset never repeats an account');
          seen.add(u.uid);
        }
        cursor = body.nextStartAfter;
        pages += 1;
        assert.ok(pages <= 20, 'paging terminates');
      } while (cursor);
      assert.equal(seen.size, 60, `all 60 sign-in accounts inside one millisecond are reachable, saw ${seen.size}`);
    } finally {
      await db.pool.query('delete from auth.users where email like $1', [`${batch}%`]);
    }
  });
});
