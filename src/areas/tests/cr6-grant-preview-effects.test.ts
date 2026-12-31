/**
 * CR6 follow-up: a grant previewId is bound to the displayed preview effects, not only to the
 * request input, so a preview cannot be replayed after the effects change (ownership, plan,
 * still-billed state, AI credits).
 */
import crypto from 'node:crypto';
import test, { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import {
  grantPreviewToken,
  grantPreviewTokenMatches,
} from '../server/services/platformGrantPreview';
import { callApi, closeServer, listenOnRandomPort, signTestJwt, useLiveApiEnv } from './helpers/liveApiServer';

test('E15 preview token is bound to the previewed effects', () => {
  const input = {
    uid: 'u-1', email: 'u1@example.test', kind: 'complimentary' as const, level: 'growth' as const,
    scope: 'all_owned_workspaces' as const, aiCredits: 100,
  };
  const before = { effectivePlan: 'free', planSource: 'free', billingBypassed: false, tester: false, aiCreditsGranted: 0 };
  const after = { effectivePlan: 'growth', planSource: 'complimentary_grant', billingBypassed: false, tester: false, aiCreditsGranted: 100 };
  const effects = {
    blockingReason: null, coversFutureWorkspaces: true, rejectedWorkspaceIds: [] as string[], stillBilled: [] as string[],
    workspaces: [{ id: 'ws-1', name: 'One', before, after, stillBilled: false }],
    aiCredits: { grant: 100, month: '2026-12', appliesTo: 'each covered workspace in the grant month; not rolled over' },
  };
  const token = grantPreviewToken(input, true, '2026-12', effects);
  assert.equal(grantPreviewTokenMatches(input, true, token, '2026-12', effects), true);
  assert.equal(grantPreviewTokenMatches(input, true, token, '2026-12', null), false, 'an effects-free token does not match');
  assert.equal(grantPreviewTokenMatches(input, true, token, '2026-12', {
    ...effects, workspaces: [{ ...effects.workspaces[0], stillBilled: true }],
  }), false, 'a changed still-billed effect does not match');
  assert.equal(grantPreviewTokenMatches(input, true, token, '2026-12', {
    ...effects, workspaces: [...effects.workspaces, { id: 'ws-2', name: 'Two', before, after, stillBilled: false }],
  }), false, 'a workspace added after the preview does not match');
  assert.equal(grantPreviewTokenMatches(input, true, token, '2026-12', {
    ...effects, aiCredits: { grant: 200, month: '2026-12', appliesTo: effects.aiCredits.appliesTo },
  }), false, 'a changed AI-credit effect does not match');
});

const databaseUrl = process.env.LF_TEST_DATABASE_URL;

describe('CR6 grant preview effects enforced against real PostgreSQL', { skip: !databaseUrl && 'LF_TEST_DATABASE_URL not set' }, () => {
  const tag = crypto.randomBytes(4).toString('hex');
  const adminUid = crypto.randomUUID();
  const targetUid = crypto.randomUUID();
  const adminEmail = `admin.cr6preview.${tag}@example.test`;
  const targetEmail = `target.cr6preview.${tag}@example.test`;
  const wsOwned = `ws_cr6_preview_owned_${tag}`;
  const wsAdded = `ws_cr6_preview_added_${tag}`;
  let server: Server | undefined;
  let base = '';
  let adminToken = '';
  let prevEnv: Record<string, string | undefined> = {};
  let db: Awaited<ReturnType<(typeof import('../server/db/firestore'))['getDb']>>;

  before(async () => {
    prevEnv = useLiveApiEnv('cr6-grant-preview');
    const [{ getDb }, { createApp }] = await Promise.all([
      import('../server/db/firestore'),
      import('../../server'),
    ]);
    db = getDb();
    await db.pool.query(
      `insert into auth.users (id, email, email_confirmed_at, raw_app_meta_data)
       values ($1::uuid, $2, now(), '{"admin":true,"role":"admin"}'::jsonb),
              ($3::uuid, $4, now(), '{"provider":"password"}'::jsonb)`,
      [adminUid, adminEmail, targetUid, targetEmail],
    );
    await db.collection('users').doc(adminUid).set({ uid: adminUid, email: adminEmail, role: 'admin', updatedAt: new Date().toISOString() });
    await db.collection('admins').doc(adminUid).set({ uid: adminUid, email: adminEmail, isAdmin: true, updatedAt: new Date().toISOString() });
    await db.collection('users').doc(targetUid).set({ uid: targetUid, email: targetEmail, role: 'client', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() });
    await db.collection('workspaces').doc(wsOwned).set({ currency: 'USD', uid: targetUid, name: 'Preview Owned', plan: 'free', members: [targetUid], createdAt: new Date().toISOString() });
    adminToken = await signTestJwt({ uid: adminUid, email: adminEmail, aal: 'aal2', authTimeOffsetSec: 0, appMetadata: { admin: true, role: 'admin' } });
    const app = await createApp();
    ({ server, base } = await listenOnRandomPort(app));
  });

  after(async () => {
    await closeServer(server);
    if (db) {
      await db.pool.query(`delete from public."platformGrants" where data->>'uid' = $1 or data->>'email' = $2`, [targetUid, targetEmail]);
      await db.pool.query('delete from public."workspaces" where id = any($1::text[])', [[wsOwned, wsAdded]]);
      await db.pool.query(`delete from public."auditLogs" where workspace_id = 'system' and (data->>'uid' = $1 or data->>'entityId' = $2)`, [adminUid, targetUid]);
      await db.pool.query('delete from public."users" where id in ($1, $2)', [adminUid, targetUid]);
      await db.pool.query('delete from public.admins where id in ($1, $2)', [adminUid, targetUid]);
      await db.pool.query('delete from auth.users where id in ($1::uuid, $2::uuid)', [adminUid, targetUid]);
      await db.terminate();
    }
    for (const [key, value] of Object.entries(prevEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it('refuses a stale previewId when the previewed effects change before creation', async () => {
    const body = {
      uid: targetUid, kind: 'complimentary', level: 'growth', scope: 'all_owned_workspaces',
      durationDays: 14, reason: 'CR6 preview effects binding route fixture',
    };
    const preview = await callApi(base, 'POST', '/api/v1/admin/platform-grants/preview', { token: adminToken, body });
    assert.equal(preview.status, 200, JSON.stringify(preview.json));
    const previewId = (preview.json as { data: { previewId: string; ok: boolean } }).data.previewId;
    await db.collection('workspaces').doc(wsAdded).set({
      currency: 'USD', uid: targetUid, name: 'Added After Preview', plan: 'free', members: [targetUid], createdAt: new Date().toISOString(),
    });
    let createdId = '';
    try {
      const stale = await callApi(base, 'POST', '/api/v1/admin/platform-grants', { token: adminToken, body: { ...body, previewId } });
      assert.equal(stale.status, 409, JSON.stringify(stale.json));
      assert.match((stale.json as { message?: string }).message || '', /does not match this request|Preview the grant effect again/i);
      assert.equal((await db.collection('platformGrants').where('uid', '==', targetUid).get()).size, 0, 'the stale preview wrote no grant');

      const fresh = await callApi(base, 'POST', '/api/v1/admin/platform-grants/preview', { token: adminToken, body });
      assert.equal(fresh.status, 200, JSON.stringify(fresh.json));
      const freshData = (fresh.json as { data: { previewId: string; workspaces: unknown[] } }).data;
      assert.equal(freshData.workspaces.length, 2, 'the fresh preview includes the added workspace');
      const created = await callApi(base, 'POST', '/api/v1/admin/platform-grants', {
        token: adminToken, body: { ...body, previewId: freshData.previewId },
      });
      assert.equal(created.status, 200, JSON.stringify(created.json));
      createdId = (created.json as { data: { grant: { id: string } } }).data.grant.id;
    } finally {
      if (createdId) await db.pool.query('delete from public."platformGrants" where id = $1', [createdId]);
    }
  });
});
