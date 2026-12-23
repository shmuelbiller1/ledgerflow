/**
 * #1335 A4/B3/D1: real HTTP API regression matrix over the effective-entitlement/grant model.
 *
 * Covers: normal/free/paid/tester/complimentary, before and after new workspace creation,
 * selected vs all-owned scope, member vs owner, expiry/revoke, paid subscription retained,
 * unauthorized callers and the read-only before/after grant preview.
 */
import test, { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { Server } from 'node:http';
import { callApi, closeServer, listenOnRandomPort, signTestJwt, useLiveApiEnv } from './helpers/liveApiServer';
import { registerAdminDirectoryRoutes } from '../server/routes/adminDirectoryRoutes';
import { workspaceBillingBypassed } from '../server/services/platformGrantService';

const hasDb = Boolean(process.env.LF_TEST_DATABASE_URL);

test('the D1 matrix suite imports the canonical admin directory registrar and requires PostgreSQL in CI', () => {
  assert.equal(typeof registerAdminDirectoryRoutes, 'function');
  if (process.env.GITHUB_ACTIONS === 'true' || process.env.CI === 'true') {
    assert.equal(hasDb, true, 'The PostgreSQL-backed D1 admin grant matrix must not skip in CI: set LF_TEST_DATABASE_URL');
  }
});

describe('D1: admin grant/effective-entitlement API matrix', { skip: !hasDb && 'needs LF_TEST_DATABASE_URL' }, () => {
  const tag = crypto.randomBytes(4).toString('hex');
  const adminUid = crypto.randomUUID();
  const targetUid = crypto.randomUUID();
  const selectedUid = crypto.randomUUID();
  const adminEmail = `admin.d1.${tag}@example.test`;
  const targetEmail = `target.d1.${tag}@example.test`;
  const selectedEmail = `selected.d1.${tag}@example.test`;
  const wsOwned = `ws_d1_owned_${tag}`;
  const wsPaid = `ws_d1_paid_${tag}`;
  const wsMember = `ws_d1_member_${tag}`;
  const wsSelectedA = `ws_d1_selected_a_${tag}`;
  const wsSelectedB = `ws_d1_selected_b_${tag}`;
  const wsCreatedLater = `ws_d1_later_${tag}`;
  const wsPaidLater = `ws_d1_paid_later_${tag}`;
  const allWs = [wsOwned, wsPaid, wsMember, wsSelectedA, wsSelectedB, wsCreatedLater, wsPaidLater];
  const allUsers = [adminUid, targetUid, selectedUid];
  let adminToken = '';
  let targetToken = '';
  let selectedToken = '';
  let server: Server | undefined;
  let base = '';
  let prevEnv: Record<string, string | undefined> = {};
  let db: Awaited<ReturnType<(typeof import('../server/db/firestore'))['getDb']>>;
  const api = (method: string, path: string, token = adminToken, body?: unknown) =>
    callApi(base, method, path, { token, body });
  // E15: the server requires the previewId issued for the same input before it creates a grant.
  const previewGrant = async (body: Record<string, unknown>, token = adminToken) => {
    const preview = await api('POST', '/api/v1/admin/platform-grants/preview', token, body);
    assert.equal(preview.status, 200, JSON.stringify(preview.json));
    return (preview.json as { data: { previewId: string; ok: boolean } }).data;
  };
  const createGrant = async (body: Record<string, unknown>, token = adminToken) => {
    const preview = await previewGrant(body, token);
    return api('POST', '/api/v1/admin/platform-grants', token, { ...body, previewId: preview.previewId });
  };

  before(async () => {
    prevEnv = useLiveApiEnv('d1-grant-matrix');
    const [{ getDb }, { createApp }] = await Promise.all([import('../server/db/firestore'), import('../../server')]);
    db = getDb();
    await db.pool.query(
      `insert into auth.users (id, email, email_confirmed_at, raw_app_meta_data) values
       ($1::uuid, $2, now(), '{"admin":true,"role":"admin"}'::jsonb),
       ($3::uuid, $4, now(), '{"provider":"password"}'::jsonb),
       ($5::uuid, $6, now(), '{"provider":"password"}'::jsonb)`,
      [adminUid, adminEmail, targetUid, targetEmail, selectedUid, selectedEmail]);
    await db.collection('users').doc(adminUid).set({ uid: adminUid, email: adminEmail, role: 'admin', updatedAt: new Date().toISOString() });
    await db.collection('admins').doc(adminUid).set({ uid: adminUid, email: adminEmail, isAdmin: true, updatedAt: new Date().toISOString() });
    await db.collection('users').doc(targetUid).set({ uid: targetUid, email: targetEmail, role: 'client', updatedAt: new Date().toISOString() });
    await db.collection('users').doc(selectedUid).set({ uid: selectedUid, email: selectedEmail, role: 'client', updatedAt: new Date().toISOString() });
    await db.collection('workspaces').doc(wsOwned).set({ currency: 'USD', uid: targetUid, name: 'D1 Owned', plan: 'free', members: [targetUid], roles: { [targetUid]: 'owner' }, createdAt: new Date().toISOString() });
    await db.collection('workspaces').doc(wsPaid).set({ currency: 'USD', uid: targetUid, name: 'D1 Paid', plan: 'growth', members: [targetUid], roles: { [targetUid]: 'owner' }, stripeSubscriptionId: `sub_d1_${tag}`, subscriptionStatus: 'active', subscriptionPlan: 'growth', createdAt: new Date().toISOString() });
    await db.collection('workspaces').doc(wsMember).set({ currency: 'USD', uid: 'other-owner', name: 'D1 Member', plan: 'pro', members: ['other-owner', targetUid], roles: { 'other-owner': 'owner', [targetUid]: 'member' }, createdAt: new Date().toISOString() });
    await db.collection('workspaces').doc(wsSelectedA).set({ currency: 'USD', uid: selectedUid, name: 'D1 Selected A', plan: 'free', members: [selectedUid], roles: { [selectedUid]: 'owner' }, createdAt: new Date().toISOString() });
    await db.collection('workspaces').doc(wsSelectedB).set({ currency: 'USD', uid: selectedUid, name: 'D1 Selected B', plan: 'free', members: [selectedUid], roles: { [selectedUid]: 'owner' }, createdAt: new Date().toISOString() });
    adminToken = await signTestJwt({ uid: adminUid, email: adminEmail, aal: 'aal2', authTimeOffsetSec: 0, appMetadata: { admin: true, role: 'admin' } });
    targetToken = await signTestJwt({ uid: targetUid, email: targetEmail, aal: 'aal2', appMetadata: {} });
    selectedToken = await signTestJwt({ uid: selectedUid, email: selectedEmail, aal: 'aal2', appMetadata: {} });
    ({ server, base } = await listenOnRandomPort(await createApp()));
  });

  after(async () => {
    await closeServer(server);
    if (db) {
      await db.pool.query('delete from public."workspaces" where id = any($1::text[])', [allWs]);
      await db.pool.query('delete from public."users" where id = any($1::text[])', [allUsers]);
      await db.pool.query('delete from public.admins where id = any($1::text[])', [allUsers]);
      await db.pool.query(`delete from public."platformGrants" where id like $1 or data->>'uid' = any($2::text[])`, [`%${tag}%`, allUsers]);
      await db.pool.query('delete from public."auditLogs" where workspace_id = any($1::text[])', [allWs]);
      await db.pool.query(`delete from public."auditLogs" where workspace_id = 'system' and data->>'uid' = $1`, [adminUid]);
      await db.pool.query('delete from public."idempotencyKeys" where id like $1', [`%${tag}%`]);
      await db.pool.query('delete from auth.users where id = any($1::uuid[])', [allUsers]);
      await db.terminate();
    }
    for (const [key, value] of Object.entries(prevEnv)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  });

  it('D1/A4: all-owned grant covers the existing owned workspace and a workspace created after the grant, but not a member workspace', async () => {
    const preview = await api('POST', '/api/v1/admin/platform-grants/preview', adminToken, {
      uid: targetUid, kind: 'complimentary', level: 'full', scope: 'all_owned_workspaces',
    });
    assert.equal(preview.status, 200, JSON.stringify(preview.json));
    const p = (preview.json as { data: { ok: boolean; previewId: string; coversFutureWorkspaces: boolean; stillBilled: string[]; workspaces: Array<{ id: string; before: { effectivePlan: string; billingBypassed: boolean }; after: { effectivePlan: string; billingBypassed: boolean; planSource: string } }> } }).data;
    assert.equal(p.ok, true);
    assert.match(p.previewId, /^[0-9a-f]{64}$/);
    assert.equal(p.coversFutureWorkspaces, true);
    assert.deepEqual(p.stillBilled, ['D1 Paid']);
    assert.deepEqual(p.workspaces.map(w => w.id).sort(), [wsOwned, wsPaid].sort(), 'member-only workspace is not covered');
    const ownedPreview = p.workspaces.find(w => w.id === wsOwned)!;
    assert.equal(ownedPreview.before.effectivePlan, 'free');
    assert.equal(ownedPreview.before.billingBypassed, false);
    assert.equal(ownedPreview.after.effectivePlan, 'enterprise');
    assert.equal(ownedPreview.after.planSource, 'platform_grant');
    assert.equal(ownedPreview.after.billingBypassed, true);
    const existing = await db.collection('platformGrants').where('uid', '==', targetUid).get();
    assert.equal(existing.size, 0, 'preview writes nothing');

    const created = await api('POST', '/api/v1/admin/platform-grants', adminToken, {
      uid: targetUid, kind: 'complimentary', level: 'full', scope: 'all_owned_workspaces',
      reason: 'D1 matrix all-owned scope fixture', previewId: p.previewId,
    });
    assert.equal(created.status, 200, JSON.stringify(created.json));
    const data = (created.json as { data: { grant: { id: string }; workspaces: Array<{ id: string }>; coversFutureWorkspaces: boolean; stillBilled: string[] } }).data;
    assert.deepEqual(data.workspaces.map(w => w.id).sort(), [wsOwned, wsPaid].sort());
    assert.equal(data.coversFutureWorkspaces, false);
    assert.deepEqual(data.stillBilled, ['D1 Paid'], 'paid Stripe workspace is reported as still billed');

    // Workspace created AFTER the grant: the durable all-owned grant covers it (A4).
    await db.collection('workspaces').doc(wsCreatedLater).set({ currency: 'USD', uid: targetUid, name: 'D1 Created Later', plan: 'free', members: [targetUid], roles: { [targetUid]: 'owner' }, createdAt: new Date().toISOString() });
    const detail = await api('GET', `/api/v1/admin/users/${targetUid}`, adminToken);
    assert.equal(detail.status, 200, JSON.stringify(detail.json));
    const rows = (detail.json as { data: { workspaces: Array<{ id: string; relationship: string; billingBypassed: boolean; coveringGrantId: string | null }>; activeGrants: Array<{ id: string; kind: string }> } }).data;
    const later = rows.workspaces.find(w => w.id === wsCreatedLater)!;
    assert.equal(later.relationship, 'owner');
    assert.equal(later.billingBypassed, true, 'a future-owned workspace is covered by the active all-owned grant');
    assert.equal(later.coveringGrantId, data.grant.id);
    const member = rows.workspaces.find(w => w.id === wsMember)!;
    assert.equal(member.relationship, 'member');
    assert.equal(member.billingBypassed, false, 'membership is not ownership and is not covered');
    assert.equal(rows.activeGrants.some(g => g.kind === 'complimentary'), true);
    const laterWs = (await db.collection('workspaces').doc(wsCreatedLater).get()).data()!;
    assert.equal(await workspaceBillingBypassed(db, laterWs, wsCreatedLater), true);

    // Paid subscription facts are retained while the grant is active.
    const paid = (await db.collection('workspaces').doc(wsPaid).get()).data()!;
    assert.equal(paid.stripeSubscriptionId, `sub_d1_${tag}`);
    assert.equal(paid.subscriptionStatus, 'active');

    // Revoke: the future workspace loses bypass, paid facts stay.
    const revoked = await api('POST', `/api/v1/admin/platform-grants/${data.grant.id}/revoke`, adminToken, { reason: 'D1 matrix revoke fixture' });
    assert.equal(revoked.status, 200, JSON.stringify(revoked.json));
    const laterAfter = (await db.collection('workspaces').doc(wsCreatedLater).get()).data()!;
    assert.equal(await workspaceBillingBypassed(db, laterAfter, wsCreatedLater), false);
    const paidAfter = (await db.collection('workspaces').doc(wsPaid).get()).data()!;
    assert.equal(paidAfter.stripeSubscriptionId, `sub_d1_${tag}`);
    assert.equal(paidAfter.subscriptionStatus, 'active');
    assert.equal(paidAfter.plan, 'growth', 'revoking a grant never cancels or overwrites Stripe facts');
  });

  it('D1/A4: selected-scope grant covers only named owned workspaces and not later workspaces; tester leaves the plan meter unchanged', async () => {
    const rejected = await createGrant({
      uid: selectedUid, kind: 'tester', scope: 'selected_workspaces', workspaceIds: [wsMember],
      reason: 'D1 matrix selected non-owned fixture',
    });
    assert.equal(rejected.status, 400, JSON.stringify(rejected.json));

    const created = await createGrant({
      uid: selectedUid, kind: 'tester', scope: 'selected_workspaces', workspaceIds: [wsSelectedA],
      reason: 'D1 matrix selected scope fixture',
    });
    assert.equal(created.status, 200, JSON.stringify(created.json));
    const grantId = (created.json as { data: { grant: { id: string }; workspaces: Array<{ id: string }> } }).data.grant.id;
    const detail = await api('GET', `/api/v1/admin/users/${selectedUid}`, adminToken);
    const rows = (detail.json as { data: { workspaces: Array<{ id: string; billingBypassed: boolean; entitlement: { effectivePlan: string; tester: boolean } }> } }).data;
    const a = rows.workspaces.find(w => w.id === wsSelectedA)!;
    const b = rows.workspaces.find(w => w.id === wsSelectedB)!;
    assert.equal(a.billingBypassed, true);
    assert.equal(a.entitlement.effectivePlan, 'free', 'a tester grant does not raise the plan meter');
    assert.equal(a.entitlement.tester, true);
    assert.equal(b.billingBypassed, false, 'an unselected owned workspace is not covered');

    await db.collection('workspaces').doc(`${wsSelectedB}_later`).set({ currency: 'USD', uid: selectedUid, name: 'D1 Selected Later', plan: 'free', members: [selectedUid], roles: { [selectedUid]: 'owner' }, createdAt: new Date().toISOString() });
    allWs.push(`${wsSelectedB}_later`);
    const later = (await db.collection('workspaces').doc(`${wsSelectedB}_later`).get()).data()!;
    assert.equal(await workspaceBillingBypassed(db, later, `${wsSelectedB}_later`), false, 'selected scope never covers future workspaces');
    await api('POST', `/api/v1/admin/platform-grants/${grantId}/revoke`, adminToken, { reason: 'D1 matrix selected revoke fixture' });
  });

  it('D1: unauthorized and non-admin callers cannot read the directory, preview, grant or revoke', async () => {
    for (const [method, path, body] of [
      ['GET', '/api/v1/admin/users', undefined],
      ['GET', `/api/v1/admin/users/${targetUid}`, undefined],
      ['POST', '/api/v1/admin/platform-grants/preview', { uid: targetUid, kind: 'tester', scope: 'all_owned_workspaces' }],
      ['POST', '/api/v1/admin/platform-grants', { uid: targetUid, kind: 'tester', scope: 'all_owned_workspaces', reason: 'unauthorized attempt' }],
    ] as const) {
      const signedOut = await api(method, path, '', body);
      assert.ok([401, 403].includes(signedOut.status), `${method} ${path} refuses signed-out: ${signedOut.status}`);
      const ordinary = await api(method, path, targetToken, body);
      assert.equal(ordinary.status, 403, `${method} ${path} refuses an ordinary customer`);
      const otherOrdinary = await api(method, path, selectedToken, body);
      assert.equal(otherOrdinary.status, 403, `${method} ${path} refuses a different ordinary customer`);
    }
    const grants = await db.collection('platformGrants').where('uid', '==', targetUid).get();
    assert.equal(grants.docs.filter(doc => doc.data().status === 'active').length, 0, 'refused calls created no active grant');
  });

  it('D1/B4: stale and password-only admin sessions are refused before any grant or role write; fresh AAL2 passes', async () => {
    const id = crypto.randomUUID();
    const email = `stale-admin.d1.${tag}@example.test`;
    await db.pool.query(
      `insert into auth.users (id, email, email_confirmed_at, raw_app_meta_data) values ($1::uuid, $2, now(), '{"admin":true,"role":"admin"}'::jsonb)`,
      [id, email]);
    await db.collection('users').doc(id).set({ uid: id, email, role: 'admin', updatedAt: new Date().toISOString() });
    await db.collection('admins').doc(id).set({ uid: id, email, isAdmin: true, updatedAt: new Date().toISOString() });
    allUsers.push(id);
    try {
      const appMeta = { admin: true, role: 'admin' };
      const stale = await signTestJwt({ uid: id, email, aal: 'aal2', authTimeOffsetSec: -3600, appMetadata: appMeta });
      const passwordOnly = await signTestJwt({ uid: id, email, aal: 'aal1', appMetadata: appMeta });
      const fresh = await signTestJwt({ uid: id, email, aal: 'aal2', authTimeOffsetSec: 0, appMetadata: appMeta });
      const before = (await db.collection('platformGrants').where('uid', '==', targetUid).get()).docs.filter(d => d.data().status === 'active').length;
      const body = { uid: targetUid, kind: 'tester', scope: 'all_owned_workspaces', reason: 'Step-up must refuse stale and password-only sessions' };
      for (const [token, reason] of [[stale, 'stale_auth'], [passwordOnly, 'mfa_required']] as const) {
        const refused = await api('POST', '/api/v1/admin/platform-grants', token, body);
        assert.equal(refused.status, 403, JSON.stringify(refused.json));
        assert.equal((refused.json as { code?: string }).code, 'ADMIN_STEP_UP_REQUIRED');
        assert.equal((refused.json as { reason?: string }).reason, reason);
      }
      const roleRefused = await api('PUT', `/api/v1/admin/users/${targetUid}/role`, passwordOnly, { role: 'admin' });
      assert.equal(roleRefused.status, 403, JSON.stringify(roleRefused.json));
      assert.equal((roleRefused.json as { code?: string }).code, 'ADMIN_STEP_UP_REQUIRED');
      const after = (await db.collection('platformGrants').where('uid', '==', targetUid).get()).docs.filter(d => d.data().status === 'active').length;
      assert.equal(after, before, 'refused step-up calls wrote no grant');
      assert.notEqual((await db.collection('users').doc(targetUid).get()).data()?.role, 'admin', 'refused role change wrote nothing');
      const allowed = await api('POST', '/api/v1/admin/platform-grants/preview', fresh, { uid: targetUid, kind: 'tester', scope: 'all_owned_workspaces' });
      assert.equal(allowed.status, 200, 'a fresh AAL2 session reaches the read-only preview');
      const previewId = (allowed.json as { data: { previewId: string } }).data.previewId;
      const freshWrite = await api('POST', '/api/v1/admin/platform-grants', fresh, { ...body, previewId });
      assert.equal(freshWrite.status, 200, JSON.stringify(freshWrite.json));
      const grantId = (freshWrite.json as { data: { grant: { id: string } } }).data.grant.id;
      await api('POST', `/api/v1/admin/platform-grants/${grantId}/revoke`, fresh, { reason: 'D1 step-up fixture cleanup' });
    } finally {
      await db.pool.query('delete from public."platformGrants" where data->>\'uid\' = $1', [targetUid]);
      await db.pool.query(`delete from public."auditLogs" where workspace_id = 'system' and data->>'uid' = any($1::text[])`, [[id, adminUid]]);
      await db.pool.query('delete from public."idempotencyKeys" where id like $1', [`%${tag}%`]);
    }
  });

  it('D1/B3/B6/C7: explicit AI-credit grant with preview, canonical plan override, and retired give-access route', async () => {
    const preview = await api('POST', '/api/v1/admin/platform-grants/preview', adminToken, {
      uid: targetUid, kind: 'complimentary', level: 'growth', scope: 'all_owned_workspaces', aiCredits: 2500,
    });
    assert.equal(preview.status, 200, JSON.stringify(preview.json));
    const p = (preview.json as { data: { ok: boolean; previewId: string; aiCredits: { grant: number; month: string }; workspaces: Array<{ id: string; before: { aiCreditsGranted: number }; after: { aiCreditsGranted: number } }> } }).data;
    assert.equal(p.ok, true);
    assert.equal(p.aiCredits.grant, 2500);
    assert.equal(p.aiCredits.month, new Date().toISOString().slice(0, 7));
    const ownedPreview = p.workspaces.find(w => w.id === wsOwned)!;
    assert.equal(ownedPreview.before.aiCreditsGranted, 0);
    assert.equal(ownedPreview.after.aiCreditsGranted, 2500);
    assert.equal((await db.collection('platformGrants').where('uid', '==', targetUid).get()).docs.filter(d => d.data().status === 'active').length, 0, 'preview writes no grant');

    const selectedPreview = await previewGrant({
      uid: targetUid, kind: 'complimentary', level: 'growth', scope: 'selected_workspaces', workspaceIds: [wsOwned], aiCredits: 2500,
    });
    const created = await api('POST', '/api/v1/admin/platform-grants', adminToken, {
      uid: targetUid, kind: 'complimentary', level: 'growth', scope: 'selected_workspaces', workspaceIds: [wsOwned],
      reason: 'D1 explicit AI-credit grant fixture', aiCredits: 2500, previewId: selectedPreview.previewId,
    });
    assert.equal(created.status, 200, JSON.stringify(created.json));
    const data = (created.json as { data: { grant: { id: string; aiCredits?: number } } }).data;
    assert.equal(data.grant.aiCredits, 2500);
    const wsAfter = (await db.collection('workspaces').doc(wsOwned).get()).data()!;
    assert.equal(wsAfter.aiCreditsGranted, 2500);
    assert.equal(wsAfter.aiCreditsGrantedMonth, new Date().toISOString().slice(0, 7));
    assert.equal(wsAfter.aiCreditsGrantSource, 'platform_grant');
    const { assistantUsage } = await import('../server/middleware/planCapacity');
    assert.equal((await assistantUsage(db, wsOwned, wsAfter))?.credits?.granted, 2500, 'the one credit meter reads the grant mirror');
    const tooMany = await api('POST', '/api/v1/admin/platform-grants', adminToken, {
      uid: targetUid, kind: 'tester', scope: 'all_owned_workspaces', reason: 'D1 over-ceiling credit refusal fixture', aiCredits: 10_000_001,
    });
    assert.equal(tooMany.status, 400, 'an amount above the safety ceiling is refused');
    const revoked = await api('POST', `/api/v1/admin/platform-grants/${data.grant.id}/revoke`, adminToken, { reason: 'D1 AI-credit grant cleanup' });
    assert.equal(revoked.status, 200, JSON.stringify(revoked.json));
    const wsRevoked = (await db.collection('workspaces').doc(wsOwned).get()).data()!;
    assert.equal(wsRevoked.aiCreditsGranted, 0, 'revoking clears the grant-owned credit mirror');
    assert.equal((await assistantUsage(db, wsOwned, wsRevoked))?.credits?.granted, 0);

    // canonical plan override (replaces legacy give-access presets)
    const override = await api('POST', '/api/v1/admin/plan-overrides', adminToken, {
      uid: targetUid, level: 'pro', reason: 'D1 canonical plan override fixture',
    });
    assert.equal(override.status, 200, JSON.stringify(override.json));
    const wsPlan = (await db.collection('workspaces').doc(wsOwned).get()).data()!;
    assert.equal(wsPlan.plan, 'pro');
    assert.equal(wsPlan.bypassBilling, false);

    // retired legacy path: 410, no write, no grant, no role change
    const before = (await db.collection('platformGrants').where('uid', '==', targetUid).get()).docs.filter(d => d.data().status === 'active').length;
    const legacy = await api('POST', '/api/v1/admin/give-access', adminToken, {
      email: targetEmail, level: 'full', makeAdmin: true,
    });
    assert.equal(legacy.status, 410, JSON.stringify(legacy.json));
    assert.equal((legacy.json as { code?: string }).code, 'LEGACY_GIVE_ACCESS_RETIRED');
    assert.equal((await db.collection('platformGrants').where('uid', '==', targetUid).get()).docs.filter(d => d.data().status === 'active').length, before);
    assert.notEqual((await db.collection('users').doc(targetUid).get()).data()?.role, 'admin');
  });
});
