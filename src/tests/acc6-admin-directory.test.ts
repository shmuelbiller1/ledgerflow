/**
 * ACC-6 / #1335 B1–B4, C5, E1–E3, E5, E7, E8, E16: the one admin directory.
 *
 *  - the complete directory pages past 100 with a stable cursor, searches by email prefix or id
 *    fragment, filters by role/status/grant/plan, and lists auth identities with no profile row as
 *    `unprovisioned` instead of dropping them (E1);
 *  - per-user detail shows identity, relationships, effective entitlements and the drift between
 *    sources — and never carries transactions or private customer documents (B2/D4);
 *  - suspend refuses the person's still-valid tokens at once and reactivate restores them (E3/E16);
 *  - a revoked admin's unexpired token stops working at the directory gate (C2/E16);
 *  - grants create/list/revoke/extend through the routes, enforcement follows the grant, and a
 *    zero-workspace outcome is reported, never a silent success (C5/B3);
 *  - identity drift is visible and the reconcile path repairs the claim projection (C2).
 */
import test, { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';
import type { Server } from 'node:http';
import { callApi, closeServer, listenOnRandomPort, signTestJwt, useLiveApiEnv } from './helpers/liveApiServer';
// the route module under test — imported so the authz inventory ties every directory endpoint to
// this suite (authz-untested-ratchet), and so the mounting contract is checked here too
import { GrantCreateBody, GrantExtendBody, GrantRevokeBody, registerAdminDirectoryRoutes } from '../server/routes/adminDirectoryRoutes';
import type { AccessLogEntry } from '../lib/floQuality/access';
import { forgetRecentAdminViews } from '../server/services/adminViewLog';

const hasDb = Boolean(process.env.LF_TEST_DATABASE_URL);

test('the directory routes register exactly one mounted entry point', () => {
  assert.equal(typeof registerAdminDirectoryRoutes, 'function');
});

test('grant route contracts accept every offered plan and enforce scope, reasons and operation ids', () => {
  for (const level of ['full', 'growth', 'pro'] as const) {
    const parsed = GrantCreateBody.parse({
      email: 'tester@example.com', kind: 'complimentary', level,
      scope: 'selected_workspaces', workspaceIds: ['ws-1'], reason: 'Approved cohort', operationId: 'operation-123',
      previewId: 'a'.repeat(64),
    });
    assert.equal(parsed.level, level);
    assert.deepEqual(parsed.workspaceIds, ['ws-1']);
    assert.equal(parsed.operationId, 'operation-123');
  }
  assert.throws(() => GrantCreateBody.parse({
    email: 'tester@example.com', kind: 'tester', level: 'pro', reason: 'Approved cohort', previewId: 'a'.repeat(64),
  }), /does not raise the plan meter/);
  assert.throws(() => GrantCreateBody.parse({
    email: 'tester@example.com', kind: 'tester', scope: 'selected_workspaces', reason: 'Approved cohort', previewId: 'a'.repeat(64),
  }), /Select at least one workspace/);
  assert.throws(() => GrantCreateBody.parse({
    email: 'tester@example.com', kind: 'tester', reason: 'Approved cohort',
  }), /previewId|Preview the grant effect/i);
  assert.throws(() => GrantExtendBody.parse({ expiresAt: '2027-01-01T00:00:00.000Z', reason: 'short' }), /at least 8/);
  assert.equal(GrantExtendBody.parse({
    expiresAt: '2027-01-01T00:00:00.000Z', reason: 'Extended cohort', operationId: 'operation-123',
  }).operationId, 'operation-123');
  assert.throws(() => GrantRevokeBody.parse({ reason: 'short' }), /at least 8/);
});

describe('ACC-6: the one admin directory', { skip: !hasDb && 'needs LF_TEST_DATABASE_URL' }, () => {
  const tag = crypto.randomBytes(4).toString('hex');
  const adminUid = crypto.randomUUID();
  const targetUid = crypto.randomUUID();
  const lonelyUid = crypto.randomUUID(); // auth identity with no profile row (orphan)
  const adminEmail = `admin.acc6.${tag}@example.test`;
  const targetEmail = `target.acc6.${tag}@example.test`;
  const lonelyEmail = `orphan.acc6.${tag}@example.test`;
  const wsOwned = `ws_acc6_owned_${tag}`;
  const wsMember = `ws_acc6_member_${tag}`;
  const wsStranger = `ws_acc6_stranger_${tag}`;
  const batchPrefix = `e1335_${tag}_`;
  let adminToken = '';
  let targetToken = '';
  let server: Server | undefined;
  let base = '';
  let prevEnv: Record<string, string | undefined> = {};
  let db: Awaited<ReturnType<(typeof import('../server/db/firestore'))['getDb']>>;
  const createdUserIds: string[] = [];

  // This file makes more requests from one address than the per-minute limit allows (how many depends on how
  // many accounts the database holds), and none of its tests is about that limit: a refused request gets a
  // fresh app, with its own counter, and is sent once more.
  let startApp: () => Promise<void>;
  const api = async (method: string, routePath: string, token: string, body?: unknown) => {
    const first = await callApi(base, method, routePath, { token, body });
    if (first.status !== 429) return first;
    await startApp();
    return callApi(base, method, routePath, { token, body });
  };
  // E15: the server issues a previewId and requires it on create for the same input.
  const previewGrant = async (body: Record<string, unknown>, token = adminToken) => {
    const preview = await api('POST', '/api/v1/admin/platform-grants/preview', token, body);
    assert.equal(preview.status, 200, JSON.stringify(preview.json));
    return (preview.json as { data: { previewId: string; ok: boolean; blockingReason: string | null } }).data;
  };
  const createGrant = async (body: Record<string, unknown>) => {
    const preview = await previewGrant(body);
    return api('POST', '/api/v1/admin/platform-grants', adminToken, { ...body, previewId: preview.previewId });
  };

  before(async () => {
    prevEnv = useLiveApiEnv('acc6-directory');
    const [{ getDb }, { createApp }] = await Promise.all([
      import('../server/db/firestore'),
      import('../../server'),
    ]);
    db = getDb();

    await db.pool.query(
      `insert into auth.users (id, email, email_confirmed_at, raw_app_meta_data)
       values ($1::uuid, $2, now(), '{"admin":true,"role":"admin"}'::jsonb),
              ($3::uuid, $4, now(), '{"provider":"password"}'::jsonb),
              ($5::uuid, $6, now(), '{"provider":"password"}'::jsonb)`,
      [adminUid, adminEmail, targetUid, targetEmail, lonelyUid, lonelyEmail],
    );
    await db.collection('users').doc(adminUid).set({ uid: adminUid, email: adminEmail, role: 'admin', updatedAt: new Date().toISOString() });
    await db.collection('admins').doc(adminUid).set({ uid: adminUid, email: adminEmail, isAdmin: true, updatedAt: new Date().toISOString() });
    await db.collection('users').doc(targetUid).set({ uid: targetUid, email: targetEmail, role: 'client', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() });

    await db.collection('workspaces').doc(wsOwned).set({ currency: 'USD', uid: targetUid, name: 'Acc6 Owned', plan: 'free', members: [targetUid], createdAt: new Date().toISOString() });
    await db.collection('workspaces').doc(wsMember).set({ currency: 'USD', uid: 'other-owner', name: 'Acc6 Member', plan: 'growth', members: ['other-owner', targetUid], createdAt: new Date().toISOString() });
    await db.collection('workspaces').doc(wsStranger).set({ currency: 'USD', uid: 'stranger', name: 'Acc6 Stranger', plan: 'free', members: ['stranger'], createdAt: new Date().toISOString() });

    // E16: a directory that runs past 100 accounts
    await db.pool.query(
      `insert into public."users" (id, data, created_at, updated_at)
       select gen_random_uuid(),
              jsonb_build_object('email', $1 || n || '@example.test', 'role', 'client',
                                 'createdAt', now()::text, 'updatedAt', now()::text),
              now(), now()
         from generate_series(1, 120) as n`,
      [batchPrefix],
    );
    const batch = await db.pool.query<{ id: string }>(
      `select id::text from public."users" where data->>'email' like $1 || '%@example.test'`, [batchPrefix]);
    createdUserIds.push(...batch.rows.map(r => r.id));

    adminToken = await signTestJwt({ uid: adminUid, email: adminEmail, aal: 'aal2', authTimeOffsetSec: 0, appMetadata: { admin: true, role: 'admin' } });
    targetToken = await signTestJwt({ uid: targetUid, email: targetEmail, aal: 'aal2', appMetadata: {} });

    startApp = async () => {
      await closeServer(server);
      ({ server, base } = await listenOnRandomPort(await createApp()));
    };
    await startApp();
  });

  after(async () => {
    await closeServer(server);
    if (db) {
      for (const id of [wsOwned, wsMember, wsStranger]) {
        await db.pool.query('delete from public."workspaces" where id = $1', [id]);
      }
      await db.pool.query('delete from public."users" where data->>\'email\' like $1', [`${batchPrefix}%`]);
      await db.pool.query('delete from public."users" where id = any($1::text[])', [createdUserIds]);
      await db.pool.query('delete from public."users" where id in ($1, $2)', [adminUid, targetUid]);
      await db.pool.query('delete from public.admins where id in ($1, $2)', [adminUid, targetUid]);
      await db.pool.query(`delete from public."platformGrants" where data->>'uid' = $1 or data->>'email' = $2`, [targetUid, targetEmail]);
      await db.pool.query('delete from public."auditLogs" where workspace_id = any($1::text[])', [[wsOwned, wsMember]]);
      await db.pool.query(`delete from public."auditLogs" where workspace_id = 'system' and (data->>'uid' = $1 or data->>'entityId' = $2)`, [adminUid, targetUid]);
      await db.pool.query('delete from public."idempotencyKeys" where id like $1', [`%${tag}%`]);
      await db.pool.query('delete from auth.users where id in ($1::uuid, $2::uuid, $3::uuid)', [adminUid, targetUid, lonelyUid]);
      await db.terminate();
    }
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
  });

  it('E1: pages past 100 accounts with a stable cursor, searches by email prefix and id fragment, and never invents a missing profile', async () => {
    const seen = new Set<string>();
    let cursor: string | undefined;
    let pages = 0;
    do {
      const qs = new URLSearchParams({ limit: '50' });
      if (cursor) qs.set('startAfter', cursor);
      const res = await api('GET', `/api/v1/admin/users?${qs}`, adminToken);
      assert.equal(res.status, 200, JSON.stringify(res.json));
      const body = res.json as { users: { uid: string }[]; nextStartAfter?: string; counts: { profiles: number; orphaned: number } };
      assert.ok(body.users.length > 0, 'a page is never empty while more remain');
      for (const u of body.users) {
        assert.ok(!seen.has(u.uid), 'keyset pages never repeat a row');
        seen.add(u.uid);
      }
      cursor = body.nextStartAfter;
      pages += 1;
      assert.ok(pages <= 10, 'paging terminates');
    } while (cursor);
    assert.ok(seen.size >= 120, `all 120 synthetic accounts are reachable, saw ${seen.size}`);

    const search = await api('GET', `/api/v1/admin/users?search=${batchPrefix}77@example.test`, adminToken);
    const searchBody = search.json as { users: { email: string }[] };
    assert.equal(searchBody.users.length, 1, 'email prefix search finds exactly one');
    assert.equal(searchBody.users[0].email, `${batchPrefix}77@example.test`);

    const byId = await api('GET', `/api/v1/admin/users?search=${targetUid}`, adminToken);
    const byIdBody = byId.json as { users: { uid: string }[] };
    assert.equal(byIdBody.users[0]?.uid, targetUid, 'an id fragment finds the account');

    const admins = await api('GET', '/api/v1/admin/users?role=admin', adminToken);
    const adminsBody = admins.json as { users: { uid: string; isAdmin: boolean }[] };
    assert.ok(adminsBody.users.some(u => u.uid === adminUid && u.isAdmin), 'the admin filter lists directory admins');
    assert.ok(!adminsBody.users.some(u => u.uid === targetUid), 'and not ordinary clients');

    const orphans = await api('GET', '/api/v1/admin/users?search=' + lonelyEmail, adminToken);
    const orphanBody = orphans.json as { orphaned: { uid: string; accountState: string; email: string | null }[] };
    const orphan = orphanBody.orphaned.find(o => o.uid === lonelyUid);
    assert.ok(orphan, 'an auth identity with no profile row is listed, not silently omitted');
    assert.equal(orphan!.accountState, 'unprovisioned', 'with an explicit state');
    assert.equal(orphan!.email, lonelyEmail);
  });

  it('E15: grant creation requires a matching successful previewId on the server', async () => {
    const body = { uid: targetUid, kind: 'tester', scope: 'all_owned_workspaces', reason: 'E15 server preview enforcement fixture' };
    const activeCount = async () => (await db.collection('platformGrants').where('uid', '==', targetUid).get())
      .docs.filter(d => d.data().status === 'active').length;
    const before = await activeCount();
    let createdId = '';
    try {
      // 1. No previewId at all: the schema refuses it.
      const noPreview = await api('POST', '/api/v1/admin/platform-grants', adminToken, body);
      assert.equal(noPreview.status, 400, JSON.stringify(noPreview.json));

      // 2. A made-up token that matches no preview is refused.
      const forged = await api('POST', '/api/v1/admin/platform-grants', adminToken, { ...body, previewId: 'f'.repeat(64) });
      assert.equal(forged.status, 409, JSON.stringify(forged.json));
      assert.match((forged.json as { message?: string }).message || '', /preview does not match/i);

      // 3. A preview token for different input is refused.
      const testerPreview = await previewGrant(body);
      const mismatched = await api('POST', '/api/v1/admin/platform-grants', adminToken, {
        ...body, kind: 'complimentary', level: 'full', previewId: testerPreview.previewId,
      });
      assert.equal(mismatched.status, 409, JSON.stringify(mismatched.json));

      // 4. A preview that is not ok (non-owned selected workspace) cannot be used to create.
      const refusedPreview = await previewGrant({
        uid: targetUid, kind: 'tester', scope: 'selected_workspaces', workspaceIds: [wsStranger],
      });
      assert.equal(refusedPreview.ok, false);
      const notOk = await api('POST', '/api/v1/admin/platform-grants', adminToken, {
        uid: targetUid, kind: 'tester', scope: 'selected_workspaces', workspaceIds: [wsStranger],
        reason: 'E15 preview not ok fixture', previewId: refusedPreview.previewId,
      });
      assert.equal(notOk.status, 400, JSON.stringify(notOk.json));
      assert.match((notOk.json as { message?: string }).message || '', /not owned by this person/i);
      assert.equal(await activeCount(), before, 'refused creates wrote no grant');

      // 5. The matching, successful preview token creates the grant.
      const created = await api('POST', '/api/v1/admin/platform-grants', adminToken, {
        ...body, previewId: testerPreview.previewId,
      });
      assert.equal(created.status, 200, JSON.stringify(created.json));
      createdId = (created.json as { data: { grant: { id: string } } }).data.grant.id;
      assert.equal(await activeCount(), before + 1);
    } finally {
      if (createdId) await db.pool.query(`delete from public."platformGrants" where id = $1`, [createdId]);
    }
  });

  it('review P2: an expired grant the sweep has not run is never reported as active access', async () => {
    const created = await createGrant({
      uid: targetUid, kind: 'tester', scope: 'all_owned_workspaces',
      durationDays: 14, reason: 'aged past expiry before the sweep',
    });
    assert.equal(created.status, 200, JSON.stringify(created.json));
    const grantId = (created.json as { data: { grant: { id: string } } }).data.grant.id;
    try {
      // between expiry and the daily sweep the stored status stays `active` (review P2)
      await db.pool.query(
        `update public."platformGrants" set data = data || jsonb_build_object('expiresAt', $2::text) where id = $1`,
        [grantId, new Date(Date.now() - 60_000).toISOString()]);

      const activeList = await api('GET', `/api/v1/admin/users?grant=active&search=${targetEmail}`, adminToken);
      assert.equal(activeList.status, 200, JSON.stringify(activeList.json));
      const activeBody = activeList.json as { users: { uid: string }[] };
      assert.ok(!activeBody.users.some(u => u.uid === targetUid),
        'the grant=active filter must not count an expired-but-unswept grant');

      const detail = await api('GET', `/api/v1/admin/users/${targetUid}`, adminToken);
      assert.equal(detail.status, 200, JSON.stringify(detail.json));
      const ddata = (detail.json as { data: { activeGrants: { id: string }[]; user: { activeGrant: unknown } } }).data;
      assert.ok(!ddata.activeGrants.some(g => g.id === grantId), 'the detail hides expired active-status grants too');
      assert.equal(ddata.user.activeGrant ?? null, null, 'no active grant is decided from an expired record');
    } finally {
      await db.pool.query(`delete from public."platformGrants" where id = $1`, [grantId]);
    }
  });

  it('review P2: auth-derived state is resolved before the directory filters run', async () => {
    const uid = crypto.randomUUID();
    const em = `banned.${tag}@example.test`;
    await db.pool.query(
      `insert into auth.users (id, email, email_confirmed_at, raw_app_meta_data)
       values ($1::uuid, $2, now(), '{"provider":"password"}'::jsonb)`, [uid, em]);
    await db.collection('users').doc(uid).set({
      uid, email: em, role: 'client',
      createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    });
    try {
      // banned at the auth provider; the profile never says 'suspended'
      await db.pool.query(
        `update auth.users set banned_until = now() + interval '1 day' where id = $1::uuid`, [uid]);

      const suspendedList = await api('GET', `/api/v1/admin/users?status=suspended&search=${em}`, adminToken);
      assert.equal(suspendedList.status, 200, JSON.stringify(suspendedList.json));
      const suspendedBody = suspendedList.json as { users: { uid: string }[] };
      assert.ok(suspendedBody.users.some(u => u.uid === uid),
        'the Suspended filter must see an auth-banned account resolved before matching');

      const activeList = await api('GET', `/api/v1/admin/users?status=active&search=${em}`, adminToken);
      assert.equal(activeList.status, 200, JSON.stringify(activeList.json));
      const activeBody = activeList.json as { users: { uid: string }[] };
      assert.ok(!activeBody.users.some(u => u.uid === uid),
        'the Active filter must not return an account the auth provider has banned');
    } finally {
      await db.pool.query('delete from auth.users where id = $1::uuid', [uid]);
      await db.pool.query('delete from public."users" where id = $1', [uid]);
      await db.pool.query(`delete from public."auditLogs" where workspace_id = 'system' and data->>'entityId' = $1`, [uid]);
    }
  });

  it('review P2: an orphan identity with an active grant matches grant=active, not grant=none', async () => {
    const orphUid = crypto.randomUUID();
    const orphEmail = `orphan.grant.${tag}@example.test`;
    await db.pool.query(
      `insert into auth.users (id, email, email_confirmed_at, raw_app_meta_data, created_at)
       values ($1::uuid, $2, now(), '{"provider":"password"}', now())`, [orphUid, orphEmail]);
    const grantId = `lf_grant_orph_${tag}`;
    await db.collection('platformGrants').doc(grantId).set({
      id: grantId, uid: orphUid, email: orphEmail, kind: 'tester', scope: 'all_owned_workspaces',
      reason: 'grant before the first workspace', grantedBy: { uid: adminUid, email: adminEmail },
      grantedAt: new Date().toISOString(), expiresAt: null, status: 'active',
    });
    try {
      const active = await api('GET', `/api/v1/admin/users?grant=active&search=${orphEmail}`, adminToken);
      assert.equal(active.status, 200, JSON.stringify(active.json));
      const activeBody = active.json as { orphaned: { uid: string }[] };
      assert.ok(activeBody.orphaned.some(o => o.uid === orphUid),
        'an orphan with an active grant is active access — the SAME index the profile rows use');
      const none = await api('GET', `/api/v1/admin/users?grant=none&search=${orphEmail}`, adminToken);
      const noneBody = none.json as { orphaned: { uid: string }[] };
      assert.ok(!noneBody.orphaned.some(o => o.uid === orphUid),
        'and must not also be counted as grant=none while the grant is live');
    } finally {
      await db.collection('platformGrants').doc(grantId).delete();
      await db.pool.query('delete from auth.users where id = $1::uuid', [orphUid]);
    }
  });

  it('review P2: orphans are searchable beyond the newest batch and continue across pages', async () => {
    const oldUid = crypto.randomUUID();
    const midUid = crypto.randomUUID();
    const newUid = crypto.randomUUID();
    const oldEmail = `orphan.old.${tag}@example.test`;
    const midEmail = `orphan.mid.${tag}@example.test`;
    const newEmail = `orphan.new.${tag}@example.test`;
    await db.pool.query(
      `insert into auth.users (id, email, email_confirmed_at, raw_app_meta_data, created_at) values
         ($1::uuid, $2, now() - interval '3 day', '{"provider":"password"}', now() - interval '3 day'),
         ($3::uuid, $4, now() - interval '2 day', '{"provider":"password"}', now() - interval '2 day'),
         ($5::uuid, $6, now() - interval '1 day', '{"provider":"password"}', now() - interval '1 day')`,
      [oldUid, oldEmail, midUid, midEmail, newUid, newEmail]);
    try {
      // the search predicate runs INSIDE the orphan query before its limit: with limit 1 only the
      // newest identity would be fetched, yet the oldest must still be findable by email
      const found = await api('GET', `/api/v1/admin/users?limit=1&search=${oldEmail}`, adminToken);
      assert.equal(found.status, 200, JSON.stringify(found.json));
      const foundBody = found.json as { orphaned: { email: string | null }[] };
      assert.ok(foundBody.orphaned.some(o => o.email === oldEmail),
        'the search reaches an orphan older than the newest batch');

      // the orphan watermark travels in the continuation cursor: paging walks each seeded orphan
      // exactly once instead of only ever showing the first batch
      const seeded = new Set([oldEmail, midEmail, newEmail]);
      const seen = new Set<string>();
      let cursor: string | undefined;
      for (let page = 0; page < 80 && seen.size < 3; page += 1) {
        const qs = new URLSearchParams({ limit: '1' });
        if (cursor) qs.set('startAfter', cursor);
        const res = await api('GET', `/api/v1/admin/users?${qs}`, adminToken);
        assert.equal(res.status, 200, JSON.stringify(res.json));
        const body = res.json as { orphaned: { email: string | null }[]; nextStartAfter?: string };
        for (const o of body.orphaned) {
          if (o.email && seeded.has(o.email)) {
            assert.ok(!seen.has(o.email), 'an orphan must never repeat across pages');
            seen.add(o.email);
          }
        }
        cursor = body.nextStartAfter;
        if (!cursor) break;
      }
      assert.equal(seen.size, 3, 'all three seeded orphans are reachable by paging');
    } finally {
      await db.pool.query('delete from auth.users where id = any($1::uuid[])', [[oldUid, midUid, newUid]]);
    }
  });

  it('review P2: the grant route carries the expiry policy into the operation fingerprint', async () => {
    const operationId = `routeop-${tag}-${crypto.randomBytes(4).toString('hex')}`;
    const body = {
      uid: targetUid, kind: 'tester', scope: 'all_owned_workspaces',
      reason: 'expiry policy fingerprint at the route', durationDays: 14, operationId,
    };
    const previewId = (await previewGrant(body)).previewId;
    const first = await api('POST', '/api/v1/admin/platform-grants', adminToken, { ...body, previewId });
    assert.equal(first.status, 200, JSON.stringify(first.json));
    const grantId = (first.json as { data: { grant: { id: string } } }).data.grant.id;
    try {
      const retry = await api('POST', '/api/v1/admin/platform-grants', adminToken, { ...body, previewId });
      assert.equal(retry.status, 200, JSON.stringify(retry.json));
      assert.equal((retry.json as { data: { grant: { id: string } } }).data.grant.id, grantId,
        'an unchanged retry replays the committed grant');

      const changed = await createGrant({ ...body, durationDays: 30 });
      assert.equal(changed.status, 409,
        'the same operation id with a different expiry policy is refused, not silently replayed');
    } finally {
      await db.pool.query(`delete from public."platformGrants" where id = $1`, [grantId]);
    }
  });

  it('B1/P2: a selective filter deep in the directory still returns a continuation cursor', async () => {
    // A match placed past the eight-round scan budget (limit 2 → 32 ids per page pass): the page
    // that runs out of budget collects nothing, and without a cursor the account is unreachable.
    const deep = await db.pool.query<{ id: string }>(
      `select id::text from public."users" order by id limit 1 offset 40`);
    assert.ok(deep.rows.length >= 1, 'the directory is deep enough to test the scan budget');
    const deepId = deep.rows[0].id;
    await db.pool.query(
      `update public."users" set data = data || '{"accountStatus":"suspended"}'::jsonb, updated_at = now() where id = $1`,
      [deepId]);
    try {
      let cursor: string | undefined;
      let found = false;
      for (let page = 0; page < 80 && !found; page += 1) {
        const qs = new URLSearchParams({ status: 'suspended', limit: '2' });
        if (cursor) qs.set('startAfter', cursor);
        const res = await api('GET', `/api/v1/admin/users?${qs}`, adminToken);
        assert.equal(res.status, 200, JSON.stringify(res.json));
        const body = res.json as { users: { uid: string }[]; nextStartAfter?: string };
        if (body.users.some(u => u.uid === deepId)) { found = true; break; }
        assert.ok(body.nextStartAfter,
          `page ${page} ended with no match and no cursor — a source that is not exhausted must always pass its last id on (review P2)`);
        cursor = body.nextStartAfter;
      }
      assert.ok(found, 'following the cursors discovers the deep suspended account');
    } finally {
      await db.pool.query(
        `update public."users" set data = data - 'accountStatus', updated_at = now() where id = $1`, [deepId]);
    }
  });

  it('B2/E7/E8: detail shows relationships, grants and effective entitlements — and no transactions', async () => {
    const created = await createGrant({
      uid: targetUid, kind: 'complimentary', level: 'full', scope: 'all_owned_workspaces',
      durationDays: 30, reason: 'Complimentary access for the acceptance run', purpose: 'acc6 cohort',
    });
    assert.equal(created.status, 200, JSON.stringify(created.json));
    const grantData = (created.json as { data: { grant: { id: string }; workspaces: { id: string }[]; coversFutureWorkspaces: boolean } }).data;
    assert.equal(grantData.workspaces.length, 1, 'only owned workspaces are covered');
    assert.deepEqual(grantData.workspaces.map(w => w.id), [wsOwned]);
    assert.equal(grantData.coversFutureWorkspaces, false, 'she already owns a workspace; future ownership is covered by the same grant (A4)');

    const detail = await api('GET', `/api/v1/admin/users/${targetUid}`, adminToken);
    assert.equal(detail.status, 200, JSON.stringify(detail.json));
    const data = (detail.json as { data: {
      user: { uid: string; email: string; accountState: string; activeGrant: { kind: string } | null };
      workspaces: Record<string, unknown>[];
      activeGrants: { id: string; purpose?: string }[];
      drift: { code: string }[];
      identity: { directoryAdmin: boolean };
    } }).data;

    assert.equal(data.user.uid, targetUid);
    assert.equal(data.user.accountState, 'active');
    assert.equal(data.user.activeGrant?.kind, 'complimentary');
    assert.equal(data.workspaces.length, 2, 'owned and member workspaces, not the stranger');
    assert.ok(!data.workspaces.some(w => w.id === wsStranger), 'no cross-tenant rows');
    const ownedRow = data.workspaces.find(w => w.id === wsOwned)!;
    assert.equal(ownedRow.relationship, 'owner');
    assert.equal(ownedRow.billingBypassed, true, 'the grant covers the owned workspace');
    assert.equal(ownedRow.coveringGrantId, grantData.grant.id);
    const memberRow = data.workspaces.find(w => w.id === wsMember)!;
    assert.equal(memberRow.relationship, 'member');
    assert.equal(memberRow.plan, 'growth', 'the member row keeps its own plan');
    assert.equal(memberRow.billingBypassed, false, 'membership is not billing access');
    assert.equal(data.activeGrants[0].id, grantData.grant.id);
    assert.equal(data.activeGrants[0].purpose, 'acc6 cohort', 'tester/purpose cohort travels with the grant (E7)');
    assert.equal(data.identity.directoryAdmin, false);
    for (const ws of data.workspaces) {
      assert.ok(!('transactions' in ws) && !('persons' in ws) && !('bankStatements' in ws),
        'the directory never carries private customer books (B2/D4)');
    }

    // a stale mirror must be reported as drift, not hidden
    await db.collection('workspaces').doc(wsMember).set({
      bypassBilling: true, bypassBillingGrantId: 'ghost-grant', planBeforeGrant: 'free',
    }, { merge: true });
    const drifted = await api('GET', `/api/v1/admin/users/${targetUid}`, adminToken);
    const driftCodes = (drifted.json as { data: { drift: { code: string; workspaceId?: string }[] } }).data.drift.map(d => d.code);
    assert.ok(driftCodes.includes('bypass_mirror_stale'), 'a bypass flag with no live grant is flagged');
    assert.ok(driftCodes.includes('stale_plan_override'), 'a plan override with no live grant is flagged');
    await db.collection('workspaces').doc(wsMember).set({
      bypassBilling: false, bypassBillingGrantId: null, planBeforeGrant: null,
    }, { merge: true });
  });

  it('E3/E16: suspend refuses the person\'s unexpired token at once; reactivate restores it; sessions are revocable', async () => {
    // the token verifies while the account is active
    const { verifyIdToken } = await import('../server/auth/supabaseAuth');
    await verifyIdToken(targetToken);

    const suspended = await api('POST', `/api/v1/admin/users/${targetUid}/suspend`, adminToken, {
      reason: 'Synthetic account used for the ACC-6 suspension test',
    });
    assert.equal(suspended.status, 200, JSON.stringify(suspended.json));

    await assert.rejects(() => verifyIdToken(targetToken), /disabled|suspended/i,
      'a suspended account cannot keep using an unexpired token (E3)');

    const targetAfter = await api('GET', `/api/v1/admin/users/${targetUid}`, adminToken);
    assert.equal((targetAfter.json as { data: { user: { accountState: string } } }).data.user.accountState, 'suspended');

    const suspendedAgain = await api('POST', `/api/v1/admin/users/${targetUid}/suspend`, adminToken, {
      reason: 'Suspending an already suspended account is refused, not silently repeated',
    });
    assert.ok(suspendedAgain.status >= 400, 'double suspend is refused');

    const revoked = await api('POST', `/api/v1/admin/users/${targetUid}/revoke-sessions`, adminToken, {
      reason: 'Compromised-account containment drill for ACC-6',
    });
    assert.equal(revoked.status, 200, JSON.stringify(revoked.json));
    const sessions = await db.pool.query(`select count(*)::int as n from auth.sessions where user_id = $1::uuid`, [targetUid]);
    assert.equal(sessions.rows[0].n, 0, 'every session row is gone');

    const reactivated = await api('POST', `/api/v1/admin/users/${targetUid}/reactivate`, adminToken);
    assert.equal(reactivated.status, 200, JSON.stringify(reactivated.json));
    await verifyIdToken(targetToken); // no throw: the token works again

    const audits = await db.pool.query(
      `select count(*)::int as n from public."auditLogs"
        where workspace_id = 'system' and data->>'uid' = $1
          and data->>'action' in ('ACCOUNT_SUSPENDED', 'ACCOUNT_REACTIVATED', 'AUTH_SESSIONS_REVOKED')`,
      [adminUid]);
    assert.ok(audits.rows[0].n >= 3, 'every lifecycle action left an audit row');
  });

  it('B4/P1: concurrent mutual revocation serializes and leaves exactly one administrator', async () => {
    const { setPlatformAdminRole, listPlatformAdmins } = await import('../server/services/adminIdentityService');
    const aUid = crypto.randomUUID();
    const bUid = crypto.randomUUID();
    const aEmail = `rev-a.${tag}@example.test`;
    const bEmail = `rev-b.${tag}@example.test`;
    const stamp = new Date().toISOString();
    await db.collection('users').doc(aUid).set({ uid: aUid, email: aEmail, role: 'admin', updatedAt: stamp });
    await db.collection('admins').doc(aUid).set({ uid: aUid, email: aEmail, isAdmin: true, updatedAt: stamp });
    await db.collection('users').doc(bUid).set({ uid: bUid, email: bEmail, role: 'admin', updatedAt: stamp });
    await db.collection('admins').doc(bUid).set({ uid: bUid, email: bEmail, isAdmin: true, updatedAt: stamp });
    try {
      // A removes B while B removes A: both pass any pre-transaction snapshot, so the invariant
      // must be re-checked inside the serializable transaction (review P1).
      const results = await Promise.allSettled([
        setPlatformAdminRole(db, { uid: aUid, email: aEmail }, { uid: bUid, email: bEmail }, { removeAdmin: true }),
        setPlatformAdminRole(db, { uid: bUid, email: bEmail }, { uid: aUid, email: aEmail }, { removeAdmin: true }),
      ]);
      const done = results.filter(r => r.status === 'fulfilled');
      assert.equal(done.length, 1,
        `exactly one revocation commits under concurrency (got ${results.map(r => r.status).join(',')})`);
      for (const r of results) {
        if (r.status === 'rejected') {
          const status = (r.reason as { status?: number }).status;
          assert.ok(status === 400 || status === 403,
            `the loser is refused by a guard, not an infra error (got ${status}: ${String((r.reason as Error).message)})`);
        }
      }
      const admins = await listPlatformAdmins(db);
      const remaining = admins.filter(a => a.uid === aUid || a.uid === bUid);
      assert.equal(remaining.length, 1, 'at least one effective administrator remains — never zero, never both');
    } finally {
      await db.collection('users').doc(aUid).delete();
      await db.collection('admins').doc(aUid).delete();
      await db.collection('users').doc(bUid).delete();
      await db.collection('admins').doc(bUid).delete();
    }
  });

  it('E3/P1: failed suspension enforcement is retried to completion; a concurrent pair converges', async () => {
    const { suspendPlatformUser, reactivatePlatformUser } = await import('../server/services/adminIdentityService');
    const { authAdmin, verifyIdToken } = await import('../server/auth/supabaseAuth');
    const actor = { uid: adminUid, email: adminEmail };
    const target = { uid: targetUid, email: targetEmail };
    const reason = 'Injected provider failure during the suspension recovery drill';
    const original = authAdmin.setUserBanned;
    let failNext: 'ban' | 'unban' | null = null;
    authAdmin.setUserBanned = (async (uid: string, banned: boolean) => {
      if (failNext === 'ban' && banned) { failNext = null; throw new Error('injected provider failure'); }
      if (failNext === 'unban' && !banned) { failNext = null; throw new Error('injected provider failure'); }
      return original.call(authAdmin, uid, banned);
    }) as typeof authAdmin.setUserBanned;
    try {
      // 1. the ban fails after the profile commits: the response says partial, not success
      failNext = 'ban';
      const first = await suspendPlatformUser(db, actor, target, reason);
      assert.equal(first.accountStatus, 'suspended');
      assert.equal(first.authBanned, false);
      assert.equal(first.enforcement, 'partial', 'a partial outcome is explicit (AGENTS L76)');

      // 2. the SAME request retried is not refused — it finishes the enforcement
      const second = await suspendPlatformUser(db, actor, target, reason);
      assert.equal(second.enforcement, 'complete', 'the retry completes what the first attempt left behind');
      await assert.rejects(() => verifyIdToken(targetToken), /disabled|suspended/i,
        'after the retry the unexpired token is refused (real auth refusal)');

      // 3. symmetric: the unban fails, the profile is active, the retry lifts the ban
      failNext = 'unban';
      const third = await reactivatePlatformUser(db, actor, target);
      assert.equal(third.accountStatus, 'active');
      assert.equal(third.enforcement, 'partial', 'an active profile with a surviving ban is partial, not a 409');
      const fourth = await reactivatePlatformUser(db, actor, target);
      assert.equal(fourth.enforcement, 'complete');
      await verifyIdToken(targetToken); // real recovery: the token works again

      // 4. concurrent suspend + reactivate with an injected failure: whichever intent wins, a
      //    retry of the incomplete side converges profile and auth, then we normalize to active.
      failNext = 'ban';
      await Promise.allSettled([
        suspendPlatformUser(db, actor, target, reason),
        reactivatePlatformUser(db, actor, target),
      ]);
      let profile = (await db.collection('users').doc(targetUid).get()).data()?.accountStatus;
      let banned = await authAdmin.authUserBanned(targetUid);
      if (profile === 'suspended' && !banned) await suspendPlatformUser(db, actor, target, reason);
      if (profile === 'active' && banned) await reactivatePlatformUser(db, actor, target);
      profile = (await db.collection('users').doc(targetUid).get()).data()?.accountStatus;
      banned = await authAdmin.authUserBanned(targetUid);
      assert.equal(profile === 'suspended', banned,
        `profile (${profile}) and auth (banned=${banned}) agree after the concurrent pair`);
      if (profile === 'suspended') await reactivatePlatformUser(db, actor, target);
      const finalBanned = await authAdmin.authUserBanned(targetUid);
      assert.equal(finalBanned, false, 'the suite leaves the target active and usable');
      await verifyIdToken(targetToken);
    } finally {
      authAdmin.setUserBanned = original;
      // never leave the shared target suspended for the tests that follow
      const profile = (await db.collection('users').doc(targetUid).get()).data()?.accountStatus;
      if (profile === 'suspended') await reactivatePlatformUser(db, actor, target);
    }
  });

  it('C2/E16: a revoked admin\'s still-valid token stops working at the directory gate', async () => {
    // token says admin; the directory says otherwise (the state after a revocation)
    await db.collection('admins').doc(adminUid).delete();
    await db.collection('users').doc(adminUid).set({ role: 'client' }, { merge: true });
    try {
      const refused = await api('GET', '/api/v1/admin/users', adminToken);
      assert.equal(refused.status, 403, 'the directory has the final word, not the claim');
      assert.match((refused.json as { message?: string }).message || '', /admin privileges|required|removed|revoked/i);
      const crossTenant = await api('GET', `/api/v1/transactions?workspaceId=${wsStranger}`, adminToken);
      assert.equal(crossTenant.status, 403, 'revoking the directory grant also removes the cross-tenant admin override');
    } finally {
      await db.collection('admins').doc(adminUid).set({ uid: adminUid, email: adminEmail, isAdmin: true, updatedAt: new Date().toISOString() });
      await db.collection('users').doc(adminUid).set({ role: 'admin' }, { merge: true });
    }
    const allowed = await api('GET', '/api/v1/admin/users?limit=1', adminToken);
    assert.equal(allowed.status, 200, 'restoring the directory restores access');
  });

  it('B3/C5: grants list, revoke and extend through the routes, and a zero-workspace grant says so', async () => {
    // a person who owns nothing yet
    const nobodyUid = crypto.randomUUID();
    const nobodyEmail = `nobody.acc6.${tag}@example.test`;
    await db.pool.query(
      `insert into auth.users (id, email, email_confirmed_at, raw_app_meta_data)
       values ($1::uuid, $2, now(), '{"provider":"password"}'::jsonb)`, [nobodyUid, nobodyEmail]);
    await db.collection('users').doc(nobodyUid).set({ uid: nobodyUid, email: nobodyEmail, role: 'client', updatedAt: new Date().toISOString() });
    try {
      const created = await createGrant({
        uid: nobodyUid, kind: 'tester', scope: 'all_owned_workspaces',
        durationDays: 14, reason: 'Tester access before any workspace exists', purpose: 'pre-workspace cohort',
      });
      assert.equal(created.status, 200, JSON.stringify(created.json));
      const data = (created.json as { data: { workspaces: unknown[]; coversFutureWorkspaces: boolean; rejectedWorkspaceIds: string[] } }).data;
      assert.deepEqual(data.workspaces, [], 'nothing to change yet');
      assert.equal(data.coversFutureWorkspaces, true, 'an approved pre-workspace grant is allowed and explicit (B3)');
      assert.deepEqual(data.rejectedWorkspaceIds, [], 'nothing was rejected');

      const badScope = await createGrant({
        uid: targetUid, kind: 'tester', scope: 'selected_workspaces', workspaceIds: [wsStranger],
        reason: 'Selecting a workspace this person does not own must not silently pass',
      });
      assert.equal(badScope.status, 400, 'selecting only workspaces this person does not owns is refused, not a success (C5)');
    assert.match(JSON.stringify(badScope.json), /not owned by this person/i);

      const listed = await api('GET', `/api/v1/admin/platform-grants?uid=${nobodyUid}`, adminToken);
      assert.equal(listed.status, 200, JSON.stringify(listed.json));
      const grants = (listed.json as { data: { id: string; kind: string; status: string; expiresAt: string | null }[] }).data;
      assert.equal(grants.length, 1);
      assert.equal(grants[0].kind, 'tester');
      assert.ok(grants[0].expiresAt, 'an expiry was recorded from durationDays');

      const extendBody = {
        expiresAt: new Date(Date.now() + 21 * 86400_000).toISOString(),
        reason: 'Extending the tester window for the acceptance run',
        operationId: `extend-route-${tag}`,
      };
      const extended = await api('POST', `/api/v1/admin/platform-grants/${grants[0].id}/extend`, adminToken, extendBody);
      assert.equal(extended.status, 200, JSON.stringify(extended.json));
      const extendedRetry = await api('POST', `/api/v1/admin/platform-grants/${grants[0].id}/extend`, adminToken, extendBody);
      assert.equal(extendedRetry.status, 200, JSON.stringify(extendedRetry.json));
      assert.deepEqual(extendedRetry.json, extended.json, 'the HTTP extend retry replays the committed result');

      const revokeBody = {
        reason: 'Closing the tester grant after the acceptance run',
        operationId: `revoke-route-${tag}`,
      };
      const revoked = await api('POST', `/api/v1/admin/platform-grants/${grants[0].id}/revoke`, adminToken, revokeBody);
      assert.equal(revoked.status, 200, JSON.stringify(revoked.json));
      const revokedRetry = await api('POST', `/api/v1/admin/platform-grants/${grants[0].id}/revoke`, adminToken, revokeBody);
      assert.equal(revokedRetry.status, 200, JSON.stringify(revokedRetry.json));
      assert.deepEqual(revokedRetry.json, revoked.json, 'the HTTP revoke retry replays instead of double-revoking');
      const afterRevoke = await api('GET', `/api/v1/admin/platform-grants?uid=${nobodyUid}`, adminToken);
      assert.deepEqual((afterRevoke.json as { data: unknown[] }).data, [], 'active list no longer shows it');
      const withEnded = await api('GET', `/api/v1/admin/platform-grants?uid=${nobodyUid}&includeEnded=true`, adminToken);
      assert.equal((withEnded.json as { data: { status: string }[] }).data[0].status, 'revoked', 'history is still inspectable');
    } finally {
      await db.pool.query(`delete from public."platformGrants" where data->>'uid' = $1`, [nobodyUid]);
      await db.pool.query('delete from public."users" where id = $1', [nobodyUid]);
      await db.pool.query('delete from auth.users where id = $1::uuid', [nobodyUid]);
    }
  });

  it('B1: the grant-kind filter separates testers from complimentary accounts', async () => {
    const testerUid = crypto.randomUUID();
    const compUid = crypto.randomUUID();
    const testerEmail = `kind.tester.${tag}@example.test`;
    const compEmail = `kind.comp.${tag}@example.test`;
    await db.pool.query(
      `insert into auth.users (id, email, email_confirmed_at, raw_app_meta_data)
       values ($1::uuid, $2, now(), '{"provider":"password"}'::jsonb), ($3::uuid, $4, now(), '{"provider":"password"}'::jsonb)`,
      [testerUid, testerEmail, compUid, compEmail]);
    await db.collection('users').doc(testerUid).set({ uid: testerUid, email: testerEmail, role: 'client', updatedAt: new Date().toISOString() });
    await db.collection('users').doc(compUid).set({ uid: compUid, email: compEmail, role: 'client', updatedAt: new Date().toISOString() });
    try {
      const testerGrant = await createGrant({
        uid: testerUid, kind: 'tester', scope: 'all_owned_workspaces',
        durationDays: 14, reason: 'Kind-filter fixture: tester cohort', purpose: 'b1 kind filter',
      });
      assert.equal(testerGrant.status, 200, JSON.stringify(testerGrant.json));
      const compGrant = await createGrant({
        uid: compUid, kind: 'complimentary', level: 'full', scope: 'all_owned_workspaces',
        durationDays: 14, reason: 'Kind-filter fixture: complimentary access',
      });
      assert.equal(compGrant.status, 200, JSON.stringify(compGrant.json));

      const testers = await api('GET', '/api/v1/admin/users?kind=tester', adminToken);
      assert.equal(testers.status, 200, JSON.stringify(testers.json));
      const testerList = (testers.json as { users: { uid: string }[] }).users;
      assert.ok(testerList.some(u => u.uid === testerUid), 'the tester is in the tester cohort');
      assert.ok(!testerList.some(u => u.uid === compUid), 'and the complimentary account is not');

      const comps = await api('GET', '/api/v1/admin/users?kind=complimentary', adminToken);
      assert.equal(comps.status, 200, JSON.stringify(comps.json));
      const compList = (comps.json as { users: { uid: string }[] }).users;
      assert.ok(compList.some(u => u.uid === compUid), 'the complimentary account is in its own cohort');
      assert.ok(!compList.some(u => u.uid === testerUid), 'and the tester is not');

      const bad = await api('GET', '/api/v1/admin/users?kind=bogus', adminToken);
      assert.equal(bad.status, 400, 'an unknown kind is refused, not silently ignored');
    } finally {
      await db.pool.query(`delete from public."platformGrants" where data->>'uid' in ($1, $2)`, [testerUid, compUid]);
      await db.collection('users').doc(testerUid).delete();
      await db.collection('users').doc(compUid).delete();
      await db.pool.query('delete from auth.users where id = any($1::uuid[])', [[testerUid, compUid]]);
    }
  });

  it('review: a kind filter matches every simultaneous grant, not only the newest', async () => {
    const dualUid = crypto.randomUUID();
    const dualEmail = `dual.${tag}@example.test`;
    await db.pool.query(
      `insert into auth.users (id, email, email_confirmed_at, raw_app_meta_data)
       values ($1::uuid, $2, now(), '{"provider":"password"}'::jsonb)`, [dualUid, dualEmail]);
    await db.collection('users').doc(dualUid).set({ uid: dualUid, email: dualEmail, role: 'client', updatedAt: new Date().toISOString() });
    try {
      const t1 = await createGrant({
        uid: dualUid, kind: 'tester', scope: 'all_owned_workspaces',
        durationDays: 14, reason: 'dual grants: tester first', purpose: 'round4 kind',
      });
      assert.equal(t1.status, 200, JSON.stringify(t1.json));
      const t2 = await createGrant({
        uid: dualUid, kind: 'complimentary', level: 'full', scope: 'all_owned_workspaces',
        durationDays: 14, reason: 'dual grants: complimentary second', purpose: 'round4 kind',
      });
      assert.equal(t2.status, 200, JSON.stringify(t2.json));

      // the newer complimentary grant is the row summary — the older tester grant must still match
      const testers = await api('GET', '/api/v1/admin/users?kind=tester', adminToken);
      assert.equal(testers.status, 200, JSON.stringify(testers.json));
      assert.ok((testers.json as { users: { uid: string }[] }).users.some(u => u.uid === dualUid),
        'the person holds an active tester grant and belongs in the tester cohort');
      const comps = await api('GET', '/api/v1/admin/users?kind=complimentary', adminToken);
      assert.ok((comps.json as { users: { uid: string }[] }).users.some(u => u.uid === dualUid),
        'and in the complimentary cohort at the same time');
    } finally {
      await db.pool.query(`delete from public."platformGrants" where data->>'uid' = $1`, [dualUid]);
      await db.collection('users').doc(dualUid).delete();
      await db.pool.query('delete from auth.users where id = $1::uuid', [dualUid]);
    }
  });

  it('review: the plan filter follows effective entitlements, not the stale stored plan', async () => {
    const staleUid = crypto.randomUUID();
    const staleEmail = `staleplan.${tag}@example.test`;
    const growthUid = crypto.randomUUID();
    const growthEmail = `stalegrowth.${tag}@example.test`;
    await db.pool.query(
      `insert into auth.users (id, email, email_confirmed_at, raw_app_meta_data)
       values ($1::uuid, $2, now(), '{"provider":"password"}'::jsonb),
              ($3::uuid, $4, now(), '{"provider":"password"}'::jsonb)`,
      [staleUid, staleEmail, growthUid, growthEmail]);
    await db.collection('users').doc(staleUid).set({ uid: staleUid, email: staleEmail, role: 'client', updatedAt: new Date().toISOString() });
    await db.collection('users').doc(growthUid).set({ uid: growthUid, email: growthEmail, role: 'client', updatedAt: new Date().toISOString() });
    // a Free workspace whose complimentary grant expired before the sweep: the mirror still says
    // enterprise while enforcement answers through the retained baseline
    const wsStale = `ws_staleplan_${tag}`;
    await db.collection('workspaces').doc(wsStale).set({
      currency: 'USD', uid: staleUid, name: 'Stale Plan', plan: 'enterprise', planBeforeGrant: 'free',
      members: [staleUid], createdAt: new Date().toISOString(),
    });
    // The lower-tier grant mirrors are candidate plans too: an expired-but-unswept Growth
    // complimentary grant leaves plan='growth' with baseline 'free' (review P2).
    const wsGrowth = `ws_stalegrowth_${tag}`;
    await db.collection('workspaces').doc(wsGrowth).set({
      currency: 'USD', uid: growthUid, name: 'Stale Growth', plan: 'growth', planBeforeGrant: 'free',
      members: [growthUid], createdAt: new Date().toISOString(),
    });
    const expiredGrowthGrant = `lf_grant_expgrowth_${tag}`;
    await db.collection('platformGrants').doc(expiredGrowthGrant).set({
      id: expiredGrowthGrant, uid: growthUid, email: growthEmail, kind: 'complimentary', level: 'growth',
      scope: 'all_owned_workspaces', reason: 'expired growth mirror fixture',
      grantedBy: { uid: adminUid, email: adminEmail },
      grantedAt: new Date(Date.now() - 2 * 86_400_000).toISOString(),
      expiresAt: new Date(Date.now() - 60_000).toISOString(), status: 'active',
    });
    try {
      const enterprise = await api('GET', '/api/v1/admin/users?plan=enterprise', adminToken);
      assert.equal(enterprise.status, 200, JSON.stringify(enterprise.json));
      assert.ok(!(enterprise.json as { users: { uid: string }[] }).users.some(u => u.uid === staleUid),
        'a stale Enterprise mirror with no covering grant must not read as Enterprise');
      const free = await api('GET', '/api/v1/admin/users?plan=free', adminToken);
      assert.equal(free.status, 200, JSON.stringify(free.json));
      const freeUsers = (free.json as { users: { uid: string }[] }).users;
      assert.ok(freeUsers.some(u => u.uid === staleUid),
        'the same owner is Free while enforcement enforces Free');
      assert.ok(freeUsers.some(u => u.uid === growthUid),
        'a Free owner with an expired-but-unswept Growth grant mirror is still under the Free filter');
      const growth = await api('GET', '/api/v1/admin/users?plan=growth', adminToken);
      assert.equal(growth.status, 200, JSON.stringify(growth.json));
      assert.ok(!(growth.json as { users: { uid: string }[] }).users.some(u => u.uid === growthUid),
        'the expired Growth mirror must not read as Growth');
    } finally {
      await db.collection('platformGrants').doc(expiredGrowthGrant).delete();
      await db.collection('workspaces').doc(wsStale).delete();
      await db.collection('workspaces').doc(wsGrowth).delete();
      await db.collection('users').doc(staleUid).delete();
      await db.collection('users').doc(growthUid).delete();
      await db.pool.query('delete from auth.users where id = any($1::uuid[])', [[staleUid, growthUid]]);
    }
  });

  it('review: an orphan’s detail keeps the requested uid so Edit role addresses the account', async () => {
    const detail = await api('GET', `/api/v1/admin/users/${lonelyUid}`, adminToken);
    assert.equal(detail.status, 200, JSON.stringify(detail.json));
    const body = detail.json as { data?: { user?: { uid?: string } }; user?: { uid?: string } };
    const uid = body.data?.user?.uid ?? body.user?.uid;
    assert.equal(uid, lonelyUid, 'the detail row must carry the identity’s uid, not an empty string');
  });

  it('C2: identity status shows claim/directory drift and reconcile repairs the projection', async () => {
    // directory agrees with itself (role + index), but the sign-in claim was never projected
    await db.collection('users').doc(targetUid).set({ role: 'admin' }, { merge: true });
    await db.collection('admins').doc(targetUid).set({ uid: targetUid, email: targetEmail, isAdmin: true, updatedAt: new Date().toISOString() });
    try {
      const before = await api('GET', `/api/v1/admin/users/${targetUid}/identity`, adminToken);
      assert.equal(before.status, 200, JSON.stringify(before.json));
      const beforeData = (before.json as { data: { claim: boolean; directoryAdmin: boolean; claimSyncNeeded: boolean; needsReview: boolean } }).data;
      assert.equal(beforeData.directoryAdmin, true);
      if (beforeData.claimSyncNeeded) {
        const reconciled = await api('POST', `/api/v1/admin/users/${targetUid}/identity/reconcile`, adminToken);
        assert.equal(reconciled.status, 200, JSON.stringify(reconciled.json));
        const after = await api('GET', `/api/v1/admin/users/${targetUid}/identity`, adminToken);
        const afterData = (after.json as { data: { claim: boolean; claimSyncNeeded: boolean } }).data;
        assert.equal(afterData.claim, true, 'the claim projection is repaired from the directory');
        assert.equal(afterData.claimSyncNeeded, false);
      }
    } finally {
      await db.collection('users').doc(targetUid).set({ role: 'client' }, { merge: true });
      await db.collection('admins').doc(targetUid).delete();
    }
  });

  it('#1456: looking at the list, an account or a workspace writes the access history, also when two views arrive together', async () => {
    forgetRecentAdminViews(); const before = new Date().toISOString();
    const views = await Promise.all([api('GET', '/api/v1/admin/users?limit=1', adminToken), api('GET', `/api/v1/admin/users/${targetUid}`, adminToken), api('GET', `/api/v1/admin/users/${targetUid}/identity`, adminToken)]);
    assert.deepEqual(views.map(v => v.status), [200, 200, 200]);
    const rows = await db.pool.query<{ data: AccessLogEntry }>(`select data from public."floAccessLog" where data->>'actorUid' = $1 and data->>'at' >= $2 order by data->>'at'`, [adminUid, before]);
    const entries = rows.rows.map(r => r.data); assert.ok(entries.every(e => e.action === 'view_customer_records' && e.workspaceId === 'system'));
    const seen = entries.map(e => e.resource); assert.ok(seen.includes('account list (limit=1)') && seen.includes(`account ${targetUid}`), seen.join());
    // the screen refreshing itself adds no more lines
    const count = async () => (await db.pool.query(`select 1 from public."floAccessLog" where data->>'actorUid' = $1`, [adminUid])).rowCount;
    const lines = await count(); assert.equal((await api('GET', '/api/v1/admin/users?limit=1', adminToken)).status, 200);
    assert.equal(await count(), lines);
    // a typed search is never written, and two searches are two lines
    for (const search of [targetEmail, 'nobody-here@example.test']) assert.equal((await api('GET', `/api/v1/admin/users?limit=1&search=${encodeURIComponent(search)}`, adminToken)).status, 200);
    assert.equal(await count(), (lines ?? 0) + 2);
    const written = await db.pool.query<{ resource: string }>(`select data->>'resource' as resource from public."floAccessLog" where data->>'actorUid' = $1`, [adminUid]);
    assert.ok(written.rows.every(r => !r.resource.includes('@')), written.rows.map(r => r.resource).join()); assert.ok(written.rows.some(r => r.resource === 'account list (limit=1&search=…)'));
    // Views that ran together must not fork the history: each line follows one earlier line, and no
    // other line follows that same one. (Other test files write to this log too.)
    for (const entry of entries) {
      assert.equal((await db.pool.query(`select 1 from public."floAccessLog" where data->>'prevHash' = $1`, [entry.prevHash])).rowCount, 1); if (entry.prevHash === 'GENESIS') continue;
      const prior = await db.pool.query<{ at: string }>(`select data->>'at' as at from public."floAccessLog" where data->>'entryHash' = $1`, [entry.prevHash]); assert.ok(prior.rows[0].at < entry.at, `${prior.rows[0].at} < ${entry.at}`);
    }
  });
});
