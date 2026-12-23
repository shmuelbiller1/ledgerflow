/**
 * #1335 E4, E6, E7, E9–E13 against the real routes and PostgreSQL: staff capabilities, support
 * notes, invited staff/admin acceptance, tester cohort feedback and safe environment reset,
 * data-rights requests/export/deletion, support timeline, operational overview and read-only
 * billing facts. Runs when LF_TEST_DATABASE_URL is set.
 */
import test, { after, before, describe } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import express from 'express';
import type { Server } from 'node:http';
import { callApi, closeServer, listenOnRandomPort, signTestJwt, useLiveApiEnv } from './helpers/liveApiServer';
import { setMailTransportForTests } from '../server/services/mailer';
import { registerAdminOperationsRoutes } from '../server/routes/adminOperationsRoutes';

const hasDb = Boolean(process.env.LF_TEST_DATABASE_URL);

test('admin operations routes register as one mounted app entry point', () => {
  assert.equal(typeof registerAdminOperationsRoutes, 'function');
});

describe('admin operations routes (PostgreSQL)', { skip: !hasDb && 'needs LF_TEST_DATABASE_URL' }, () => {
  const tag = crypto.randomBytes(4).toString('hex');
  const ids = {
    admin: crypto.randomUUID(), viewer: crypto.randomUUID(), agent: crypto.randomUUID(), billing: crypto.randomUUID(),
    access: crypto.randomUUID(), data: crypto.randomUUID(), target: crypto.randomUUID(), invitee: crypto.randomUUID(),
    inviteeAdmin: crypto.randomUUID(), revokeUser: crypto.randomUUID(), deleted: crypto.randomUUID(), other: crypto.randomUUID(),
  };
  const emailOf = (label: string) => `${label}.${tag}@example.test`;
  const emails = Object.fromEntries(Object.keys(ids).map(k => [k, emailOf(k)])) as Record<keyof typeof ids, string>;
  const wsDemo = `ws_ops_demo_${tag}`;
  const wsLive = `ws_ops_live_${tag}`;
  const grantId = `grant_ops_${tag}`;
  let server: Server | undefined;
  let base = '';
  let prevEnv: Record<string, string | undefined> = {};
  let db: Awaited<ReturnType<(typeof import('../server/db/firestore'))['getDb']>>;
  const tokens: Record<string, string> = {};
  const sent: Array<{ to: string; subject: string; text?: string; html?: string }> = [];

  const api = (method: string, path: string, who: string | null, body?: unknown) =>
    callApi(base, method, path, { ...(who ? { token: tokens[who] } : {}), ...(body !== undefined ? { body } : {}) });

  before(async () => {
    prevEnv = useLiveApiEnv('admin-operations');
    const { getDb } = await import('../server/db/firestore');
    db = getDb();
    const now = new Date().toISOString();

    // auth rows + profiles
    for (const [key, uid] of Object.entries(ids)) {
      await db.pool.query(
        `insert into auth.users (id, email, email_confirmed_at, raw_app_meta_data) values ($1::uuid, $2, now(), $3::jsonb)`,
        [uid, emails[key as keyof typeof ids], JSON.stringify(key === 'admin' ? { admin: true, role: 'admin' } : { provider: 'password' })]);
      await db.collection('users').doc(uid).set({ uid, email: emails[key as keyof typeof ids], role: key === 'admin' ? 'admin' : 'client', createdAt: now, updatedAt: now });
    }
    await db.collection('admins').doc(ids.admin).set({ uid: ids.admin, email: emails.admin, isAdmin: true, updatedAt: now });

    // staff role assignments (E6)
    const staff: Array<[string, string[]]> = [
      [ids.viewer, ['support_viewer']], [ids.agent, ['support_agent']], [ids.billing, ['billing_manager']],
      [ids.access, ['access_manager']], [ids.data, ['data_rights_manager']],
    ];
    for (const [uid, roles] of staff) {
      await db.collection('platformStaffRoles').doc(uid).set({ uid, email: emails[Object.keys(ids).find(k => ids[k as keyof typeof ids] === uid) as keyof typeof ids], roles, status: 'active', reason: 'fixture assignment', updatedAt: now, updatedBy: { uid: ids.admin, email: emails.admin }, history: [] });
    }

    // tester grant + workspaces (E7)
    await db.collection('platformGrants').doc(grantId).set({
      id: grantId, uid: ids.target, email: emails.target, kind: 'tester', scope: 'all_owned_workspaces',
      reason: 'Tester cohort fixture', purpose: 'Acceptance cohort', grantedBy: { uid: ids.admin, email: emails.admin },
      grantedAt: now, expiresAt: null, status: 'active',
    });
    await db.collection('workspaces').doc(wsDemo).set({
      id: wsDemo, uid: ids.target, name: 'Tester Demo', currency: 'USD', plan: 'free', members: [ids.target],
      roles: { [ids.target]: 'owner' }, environment: 'demo', isTestEnvironment: true, createdAt: now,
    });
    await db.collection('workspaces').doc(wsLive).set({
      id: wsLive, uid: ids.target, name: 'Tester Live', currency: 'USD', plan: 'growth', members: [ids.target],
      roles: { [ids.target]: 'owner' }, environment: 'production', stripeSubscriptionId: 'sub_live_1234567890',
      subscriptionStatus: 'active', subscriptionPlan: 'growth', createdAt: now,
    });
    await db.collection('customers').doc(`cust_demo_${tag}`).set({ id: `cust_demo_${tag}`, workspaceId: wsDemo, name: 'Demo Customer' });
    await db.collection('invoices').doc(`inv_demo_${tag}`).set({ id: `inv_demo_${tag}`, workspaceId: wsDemo, customerName: 'Demo Customer', amountCents: 1000, status: 'draft' });
    await db.collection('customers').doc(`cust_live_${tag}`).set({ id: `cust_live_${tag}`, workspaceId: wsLive, name: 'Live Customer' });

    for (const key of Object.keys(ids)) {
      tokens[key] = await signTestJwt({
        uid: ids[key as keyof typeof ids], email: emails[key as keyof typeof ids], aal: 'aal2', authTimeOffsetSec: 0,
        ...(key === 'admin' ? { appMetadata: { admin: true, role: 'admin' } } : { appMetadata: {} }),
      });
    }
    setMailTransportForTests(async message => { sent.push(message); return { delivered: true, provider: 'test' }; });

    const app = express();
    app.use(express.json());
    registerAdminOperationsRoutes(app);
    ({ server, base } = await listenOnRandomPort(app));
  });

  after(async () => {
    setMailTransportForTests(null);
    await closeServer(server);
    if (db) {
      const uidList = Object.values(ids);
      await db.pool.query(`delete from public."platformStaffRoles" where data->>'uid' = any($1::text[])`, [uidList]).catch(() => {});
      await db.pool.query(`delete from public."adminInvitations" where data->>'email' like $1`, [`%${tag}%`]).catch(() => {});
      await db.pool.query(`delete from public."adminNotes" where data->>'targetId' = any($1::text[]) or workspace_id = any($1::text[])`, [uidList, [wsDemo, wsLive]]).catch(() => {});
      await db.pool.query(`delete from public."testerFeedback" where data->>'uid' = any($1::text[])`, [uidList]).catch(() => {});
      await db.pool.query(`delete from public."testerEnvironmentResets" where workspace_id = any($1::text[])`, [[wsDemo, wsLive]]).catch(() => {});
      await db.pool.query(`delete from public."dataRightsRequests" where data->>'subjectUid' = any($1::text[])`, [uidList]).catch(() => {});
      await db.pool.query(`delete from public."platformGrants" where id = $1 or data->>'uid' = any($2::text[])`, [grantId, uidList]).catch(() => {});
      await db.pool.query(`delete from public."customers" where workspace_id = any($1::text[])`, [[wsDemo, wsLive]]).catch(() => {});
      await db.pool.query(`delete from public."invoices" where workspace_id = any($1::text[])`, [[wsDemo, wsLive]]).catch(() => {});
      await db.pool.query(`delete from public."auditLogs" where workspace_id = any($1::text[]) or (workspace_id = 'system' and (data->>'uid' = any($2::text[]) or data->>'email' like $3))`, [[wsDemo, wsLive], uidList, `%${tag}%`]).catch(() => {});
      await db.pool.query(`delete from public."workspaces" where id = any($1::text[])`, [[wsDemo, wsLive]]).catch(() => {});
      await db.pool.query(`delete from public."users" where id = any($1::text[])`, [uidList]).catch(() => {});
      await db.pool.query(`delete from public.admins where id = any($1::text[])`, [[ids.admin, ids.inviteeAdmin, ids.viewer]]).catch(() => {});
      await db.pool.query(`delete from auth.users where id = any($1::uuid[])`, [uidList]).catch(() => {});
      await db.terminate();
    }
    for (const [k, v] of Object.entries(prevEnv)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  });

  test('unauthenticated calls are refused and capabilities separate read, write and billing views', async () => {
    assert.equal((await api('GET', '/api/v1/admin/operations/overview', null)).status, 401);
    assert.equal((await api('GET', '/api/v1/admin/operations/overview', 'target')).status, 403, 'a normal user has no support capability');
    assert.equal((await api('GET', '/api/v1/admin/operations/overview', 'viewer')).status, 200);
    assert.equal((await api('GET', '/api/v1/admin/operations/overview', 'billing')).status, 403, 'billing manager is not a general support viewer');
    assert.equal((await api('GET', '/api/v1/admin/operations/billing?uid=' + ids.target, 'viewer')).status, 403);
    assert.equal((await api('GET', '/api/v1/admin/operations/billing?uid=' + ids.target, 'billing')).status, 200);
    assert.equal((await api('POST', '/api/v1/admin/operations/notes', 'viewer', { targetType: 'user', targetId: ids.target, body: 'x', reason: 'test' })).status, 403);
    assert.equal((await api('POST', '/api/v1/admin/operations/cohort/reset', 'viewer', { uid: ids.target, workspaceId: wsDemo, reason: 'not allowed', confirmation: 'RESET TEST ENVIRONMENT' })).status, 403);
    const me = await api('GET', '/api/v1/admin/operations/me', 'viewer');
    assert.equal(me.status, 200);
    assert.deepEqual((me.json as { data: { capabilities: string[] } }).data.capabilities, ['operations.view']);
  });

  test('fresh MFA step-up is required for sensitive support writes', async () => {
    const stale = await signTestJwt({ uid: ids.agent, email: emails.agent, aal: 'aal2', appMetadata: {} });
    const res = await callApi(base, 'POST', '/api/v1/admin/operations/notes', { token: stale, body: { targetType: 'user', targetId: ids.target, body: 'note', reason: 'reason text' } });
    assert.equal(res.status, 403);
    assert.equal((res.json as { code?: string }).code, 'ADMIN_STEP_UP_REQUIRED');
    const mfaMissing = await signTestJwt({ uid: ids.agent, email: emails.agent, aal: 'aal1', authTimeOffsetSec: 0, appMetadata: {} });
    const res2 = await callApi(base, 'POST', '/api/v1/admin/operations/notes', { token: mfaMissing, body: { targetType: 'user', targetId: ids.target, body: 'note', reason: 'reason text' } });
    assert.equal(res2.status, 403);
    assert.equal((res2.json as { reason?: string }).reason, 'mfa_required');
  });

  test('E13 notes are audited, card-masked, bounded and scoped by target', async () => {
    const res = await api('POST', '/api/v1/admin/operations/notes', 'agent', {
      targetType: 'user', targetId: ids.target, body: 'Paid with 4111 1111 1111 1111, follow up', reason: 'Support call',
    });
    assert.equal(res.status, 200);
    const note = (res.json as { data: { id: string; body: string; authorUid: string } }).data;
    assert.equal(note.body.includes('4111 1111 1111 1111'), false);
    assert.match(note.body, /••••/);
    assert.equal(note.authorUid, ids.agent);
    const list = await api('GET', `/api/v1/admin/operations/notes?targetType=user&targetId=${ids.target}`, 'viewer');
    assert.equal(list.status, 200);
    assert.ok((list.json as { data: Array<{ id: string }> }).data.some(n => n.id === note.id));
    const otherList = await api('GET', `/api/v1/admin/operations/notes?targetType=user&targetId=${ids.other}`, 'viewer');
    assert.equal((otherList.json as { data: unknown[] }).data.length, 0, 'another target sees no notes');
    const tooLong = await api('POST', '/api/v1/admin/operations/notes', 'agent', { targetType: 'user', targetId: ids.target, body: 'x'.repeat(2001), reason: 'Support call' });
    assert.equal(tooLong.status, 400);
    const unknownTarget = await api('POST', '/api/v1/admin/operations/notes', 'agent', { targetType: 'user', targetId: crypto.randomUUID(), body: 'x', reason: 'Support call' });
    assert.equal(unknownTarget.status, 404);
    const audit = await db.pool.query(`select data from public."auditLogs" where workspace_id = 'system' and data->>'action' = 'ADMIN_NOTE_ADDED' and data->>'entityId' = $1`, [note.id]);
    assert.equal(audit.rowCount, 1);
    assert.equal(JSON.stringify(audit.rows[0].data).includes('4111 1111 1111 1111'), false, 'audit does not store the raw note body');
  });

  test('E11 billing ops masks subscription ids, shows still-billed and drift, and writes nothing', async () => {
    const before = await db.pool.query('select data from public.workspaces where id = any($1::text[]) order by id', [[wsDemo, wsLive]]);
    const res = await api('GET', `/api/v1/admin/operations/billing?email=${encodeURIComponent(emails.target)}`, 'billing');
    assert.equal(res.status, 200);
    const view = (res.json as { data: { found: boolean; workspaces: Array<{ id: string; stillBilled: boolean; subscription: { subscriptionIdMasked: string | null }; effectivePlan: string }> } }).data;
    assert.equal(view.found, true);
    const live = view.workspaces.find(w => w.id === wsLive);
    const demo = view.workspaces.find(w => w.id === wsDemo);
    assert.ok(live && demo);
    assert.equal(live.stillBilled, true);
    assert.equal(live.subscription.subscriptionIdMasked, 'sub_••••7890');
    assert.equal(JSON.stringify(view).includes('sub_live_1234567890'), false, 'full subscription id is never returned');
    assert.equal(demo.stillBilled, false);
    const after = await db.pool.query('select data from public.workspaces where id = any($1::text[]) order by id', [[wsDemo, wsLive]]);
    assert.deepEqual(after.rows, before.rows, 'billing ops is read-only');
  });

  test('E7 feedback is masked, reset requires confirmation, removes only the isolated demo rows and refuses the live book', async () => {
    const fb = await api('POST', '/api/v1/admin/operations/cohort/feedback', 'agent', {
      uid: ids.target, outcome: 'issue', message: 'Card 4111 1111 1111 1111 declined during test', workspaceId: wsDemo,
    });
    assert.equal(fb.status, 200);
    assert.match((fb.json as { data: { message: string } }).data.message, /••••/);
    assert.equal((await api('POST', '/api/v1/admin/operations/cohort/feedback', 'agent', { uid: ids.other, outcome: 'issue', message: 'not a tester' })).status, 404);

    const cohort = await api('GET', '/api/v1/admin/operations/cohort', 'viewer');
    assert.equal(cohort.status, 200);
    const row = (cohort.json as { data: Array<{ uid: string; lifecycle: string; workspaces: Array<{ id: string; resetEligible: boolean }> }> }).data.find(r => r.uid === ids.target);
    assert.ok(row);
    assert.equal(row.lifecycle, 'active');
    assert.equal(row.workspaces.find(w => w.id === wsDemo)?.resetEligible, true);
    assert.equal(row.workspaces.find(w => w.id === wsLive)?.resetEligible, false);

    const preview = await api('POST', '/api/v1/admin/operations/cohort/reset/preview', 'access', { uid: ids.target, workspaceId: wsDemo });
    assert.equal(preview.status, 200);
    assert.equal((preview.json as { data: { eligible: boolean; counts: Record<string, number> } }).data.eligible, true);
    assert.equal((preview.json as { data: { counts: Record<string, number> } }).data.counts.customers, 1);

    const livePreview = await api('POST', '/api/v1/admin/operations/cohort/reset/preview', 'access', { uid: ids.target, workspaceId: wsLive });
    assert.equal((livePreview.json as { data: { eligible: boolean; liveAccount: boolean } }).data.eligible, false);
    assert.equal((livePreview.json as { data: { liveAccount: boolean } }).data.liveAccount, true);
    const liveReset = await api('POST', '/api/v1/admin/operations/cohort/reset', 'access', { uid: ids.target, workspaceId: wsLive, reason: 'try live reset', confirmation: 'RESET TEST ENVIRONMENT' });
    assert.equal(liveReset.status, 409);
    assert.equal((await db.collection('customers').doc(`cust_live_${tag}`).get()).exists, true, 'live book untouched');

    const badConfirm = await api('POST', '/api/v1/admin/operations/cohort/reset', 'access', { uid: ids.target, workspaceId: wsDemo, reason: 'reset the demo', confirmation: 'yes' });
    assert.equal(badConfirm.status, 400);
    assert.equal((await db.collection('customers').doc(`cust_demo_${tag}`).get()).exists, true);

    const reset = await api('POST', '/api/v1/admin/operations/cohort/reset', 'access', {
      uid: ids.target, workspaceId: wsDemo, reason: 'reset the demo environment', confirmation: 'RESET TEST ENVIRONMENT',
    });
    assert.equal(reset.status, 200);
    const data = (reset.json as { data: { status: string; totalDeleted: number } }).data;
    assert.equal(data.status, 'completed');
    assert.ok(data.totalDeleted >= 2);
    assert.equal((await db.collection('customers').doc(`cust_demo_${tag}`).get()).exists, false);
    assert.equal((await db.collection('invoices').doc(`inv_demo_${tag}`).get()).exists, false);
    assert.equal((await db.collection('workspaces').doc(wsDemo).get()).exists, true, 'workspace row kept');
    assert.equal((await db.collection('workspaces').doc(wsLive).get()).data()?.stripeSubscriptionId, 'sub_live_1234567890', 'billing fact kept');
    const audit = await db.pool.query(`select 1 from public."auditLogs" where workspace_id = $1 and data->>'action' = 'TESTER_ENVIRONMENT_RESET'`, [wsDemo]);
    assert.equal(audit.rowCount, 1);
  });

  test('E4 invitations hold the role until accepted, hide the token, and only platform admins invite admins', async () => {
    sent.length = 0;
    const invalid = await api('POST', '/api/v1/admin/operations/invitations', 'access', { email: 'not-an-email', role: 'support_viewer', reason: 'Help with support inbox' });
    assert.equal(invalid.status, 400);
    const escalate = await api('POST', '/api/v1/admin/operations/invitations', 'access', { email: emails.inviteeAdmin, role: 'platform_admin', reason: 'Trying to invite an admin' });
    assert.equal(escalate.status, 403, 'an access manager cannot invite a platform admin');

    const created = await api('POST', '/api/v1/admin/operations/invitations', 'access', {
      email: emails.invitee, role: 'support_viewer', reason: 'Help with support inbox', operationId: `op-${tag}-1`,
    });
    assert.equal(created.status, 200);
    const inv = (created.json as { data: Record<string, unknown> }).data;
    assert.equal(inv.status, 'pending');
    assert.equal('tokenHash' in inv, false);
    assert.equal('token' in inv, false);
    assert.equal(sent.length, 1);
    const token = /token=(inv_[A-Za-z0-9_-]+)/.exec(sent[0].text || sent[0].html || '')?.[1];
    assert.ok(token, 'invitation email carries the one-time token');
    const duplicate = await api('POST', '/api/v1/admin/operations/invitations', 'access', {
      email: emails.invitee, role: 'support_viewer', reason: 'Help with support inbox',
    });
    assert.equal(duplicate.status, 409);
    const replay = await api('POST', '/api/v1/admin/operations/invitations', 'access', {
      email: emails.invitee, role: 'support_viewer', reason: 'Help with support inbox', operationId: `op-${tag}-1`,
    });
    assert.equal(replay.status, 200);
    assert.equal((replay.json as { replayed: boolean }).replayed, true);
    assert.equal(sent.length, 1, 'a replay does not send a second email');

    assert.equal((await api('GET', '/api/v1/admin/operations/overview', 'invitee')).status, 403, 'role is not granted before acceptance');
    const wrong = await api('POST', '/api/v1/admin/operations/invitations/accept', 'invitee', { token: 'inv_this_is_not_the_real_token_value' });
    assert.equal(wrong.status, 400);
    const accept = await api('POST', '/api/v1/admin/operations/invitations/accept', 'invitee', { token });
    assert.equal(accept.status, 200);
    assert.equal((accept.json as { data: { role: string } }).data.role, 'support_viewer');
    assert.equal((await api('GET', '/api/v1/admin/operations/overview', 'invitee')).status, 200, 'accepted role works immediately');
    const again = await api('POST', '/api/v1/admin/operations/invitations/accept', 'invitee', { token });
    assert.equal(again.status, 200);
    assert.equal((again.json as { data: { alreadyAccepted: boolean } }).data.alreadyAccepted, true);

    const adminInv = await api('POST', '/api/v1/admin/operations/invitations', 'admin', {
      email: emails.inviteeAdmin, role: 'platform_admin', reason: 'Second platform administrator',
    });
    assert.equal(adminInv.status, 200);
    const adminToken = /token=(inv_[A-Za-z0-9_-]+)/.exec(sent[sent.length - 1].text || '')?.[1];
    assert.ok(adminToken);
    assert.equal((await api('POST', '/api/v1/admin/operations/invitations/accept', 'inviteeAdmin', { token: adminToken })).status, 200);
    const adminRow = await db.collection('users').doc(ids.inviteeAdmin).get();
    assert.equal(adminRow.data()?.role, 'admin');
    assert.equal((await db.collection('admins').doc(ids.inviteeAdmin).get()).data()?.isAdmin, true);
    assert.equal((await api('GET', '/api/v1/admin/operations/staff', 'inviteeAdmin')).status, 200, 'accepted admin has admin capabilities');

    const revokeInv = await api('POST', '/api/v1/admin/operations/invitations', 'access', {
      email: emails.revokeUser, role: 'support_agent', reason: 'Temporary agent invitation',
    });
    assert.equal(revokeInv.status, 200);
    const revokeId = (revokeInv.json as { data: { id: string } }).data.id;
    const revoked = await api('POST', `/api/v1/admin/operations/invitations/${revokeId}/revoke`, 'access', { reason: 'No longer needed' });
    assert.equal(revoked.status, 200);
    assert.equal((revoked.json as { data: { status: string } }).data.status, 'revoked');
  });

  test('E6 support role assignment is platform-admin only and changes capabilities immediately', async () => {
    const denied = await api('PUT', `/api/v1/admin/operations/staff/${ids.viewer}`, 'access', { roles: ['support_agent'], reason: 'Trying to change roles' });
    assert.equal(denied.status, 403);
    const badRole = await api('PUT', `/api/v1/admin/operations/staff/${ids.viewer}`, 'admin', { roles: ['owner'], reason: 'Invalid role assignment' });
    assert.equal(badRole.status, 400);
    const assigned = await api('PUT', `/api/v1/admin/operations/staff/${ids.revokeUser}`, 'admin', { roles: ['support_agent'], reason: 'Cohort support coverage' });
    assert.equal(assigned.status, 200);
    assert.deepEqual((assigned.json as { data: { roles: string[] } }).data.roles, ['support_agent']);
    assert.equal((await api('GET', '/api/v1/admin/operations/cohort', 'revokeUser')).status, 200);
    const revoked = await api('POST', `/api/v1/admin/operations/staff/${ids.revokeUser}/revoke`, 'admin', { reason: 'Coverage ended' });
    assert.equal(revoked.status, 200);
    assert.equal((await api('GET', '/api/v1/admin/operations/cohort', 'revokeUser')).status, 403, 'revoked staff lose the capability at once');
  });

  test('E12 data rights: request lifecycle, confirmed export, admin-only confirmed deletion', async () => {
    assert.equal((await api('GET', '/api/v1/admin/operations/data-rights', 'viewer')).status, 403);
    const noVerification = await api('POST', '/api/v1/admin/operations/data-rights', 'data', { subjectUid: ids.target, type: 'export', reason: 'Subject access request' });
    assert.equal(noVerification.status, 400, 'a request must record how identity was verified');
    const verification = { method: 'signed_in_session', reference: 'session-ref-1' };
    const created = await api('POST', '/api/v1/admin/operations/data-rights', 'data', { subjectUid: ids.target, type: 'export', reason: 'Subject access request', identityVerification: verification });
    assert.equal(created.status, 200);
    const req = (created.json as { data: { id: string; status: string; identityVerification: { method: string; reference: string }; history: Array<{ note: string }> } }).data;
    assert.equal(req.status, 'open');
    assert.deepEqual(req.identityVerification, verification);
    assert.match(req.history[0].note, /identity verified: signed_in_session/);
    assert.equal((await api('POST', '/api/v1/admin/operations/data-rights', 'data', { subjectUid: ids.target, type: 'export', reason: 'Duplicate request', identityVerification: verification })).status, 409);
    const updated = await api('PATCH', `/api/v1/admin/operations/data-rights/${req.id}`, 'data', { status: 'in_review', reason: 'Verifying identity first' });
    assert.equal(updated.status, 200);
    const wrongExport = await api('POST', `/api/v1/admin/operations/data-rights/${req.id}/export`, 'data', { confirmation: 'go' });
    assert.equal(wrongExport.status, 400);
    const exported = await api('POST', `/api/v1/admin/operations/data-rights/${req.id}/export`, 'data', { confirmation: 'EXPORT PERSONAL DATA' });
    assert.equal(exported.status, 200);
    assert.equal((exported.json as { data: { data: { person: { uid: string } }; request: { status: string } } }).data.data.person.uid, ids.target);
    assert.equal((exported.json as { data: { request: { status: string } } }).data.request.status, 'completed');
    assert.equal((await api('PATCH', `/api/v1/admin/operations/data-rights/${req.id}`, 'data', { status: 'rejected', reason: 'Too late to change' })).status, 409);

    const delReq = await api('POST', '/api/v1/admin/operations/data-rights', 'data', { subjectUid: ids.deleted, type: 'deletion', reason: 'Verified deletion request', identityVerification: { method: 'verified_email', reference: 'verified-email-ref' } });
    assert.equal(delReq.status, 200);
    const delId = (delReq.json as { data: { id: string } }).data.id;
    assert.equal((await api('POST', `/api/v1/admin/operations/data-rights/${delId}/delete-account`, 'data', { confirmation: 'DELETE ACCOUNT' })).status, 403, 'data rights manager cannot delete an account');
    assert.equal((await api('POST', `/api/v1/admin/operations/data-rights/${delId}/delete-account`, 'admin', { confirmation: 'wrong' })).status, 400);
    const deleted = await api('POST', `/api/v1/admin/operations/data-rights/${delId}/delete-account`, 'admin', { confirmation: 'DELETE ACCOUNT' });
    assert.equal(deleted.status, 200);
    assert.equal((await db.collection('users').doc(ids.deleted).get()).exists, false, 'profile removed');
    assert.equal((await db.pool.query('select 1 from auth.users where id = $1::uuid', [ids.deleted])).rowCount, 0, 'sign-in removed');
  });

  test('E9/E10 support timeline merges sources without exposing other targets; overview has no fake nulls', async () => {
    const wsNote = await api('POST', '/api/v1/admin/operations/notes', 'agent', { targetType: 'workspace', targetId: wsDemo, body: 'Workspace follow-up', reason: 'Tester check-in' });
    assert.equal(wsNote.status, 200);
    const userTimeline = await api('GET', `/api/v1/admin/operations/timeline?userId=${ids.target}`, 'viewer');
    assert.equal(userTimeline.status, 200);
    const entries = (userTimeline.json as { data: { entries: Array<{ kind: string; detail: string }>; sourcesUnavailable: string[] } }).data;
    assert.ok(entries.entries.some(e => e.kind === 'grant'));
    assert.ok(entries.entries.some(e => e.kind === 'feedback'));
    assert.ok(entries.entries.some(e => e.kind === 'note'));
    assert.ok(entries.entries.some(e => e.kind === 'data_rights'));
    assert.equal(JSON.stringify(entries).includes('4111 1111 1111 1111'), false);
    assert.equal(entries.entries.some(e => e.detail.includes('Workspace follow-up')), false, 'workspace note is not on the user timeline');
    const wsTimeline = await api('GET', `/api/v1/admin/operations/timeline?workspaceId=${wsDemo}`, 'viewer');
    assert.equal(wsTimeline.status, 200);
    const wsEntries = (wsTimeline.json as { data: { entries: Array<{ kind: string; title: string }> } }).data.entries;
    assert.ok(wsEntries.some(e => e.kind === 'reset'));
    assert.ok(wsEntries.some(e => e.kind === 'note'));
    assert.ok(wsEntries.some(e => e.title === 'TESTER_ENVIRONMENT_RESET'));
    assert.equal((await api('GET', '/api/v1/admin/operations/timeline', 'viewer')).status, 400);

    const overview = await api('GET', '/api/v1/admin/operations/overview', 'viewer');
    assert.equal(overview.status, 200);
    const data = (overview.json as { data: { metrics: Record<string, { value: number | null; note?: string }>; unavailable: string[]; jobs: unknown[] } }).data;
    assert.deepEqual(data.unavailable, [], 'all sources answered on the real test database');
    assert.ok((data.metrics.activeGrants.value ?? 0) >= 1);
    assert.ok((data.metrics.activeTesterGrants.value ?? 0) >= 1);
    for (const [name, m] of Object.entries(data.metrics)) {
      assert.equal(typeof m.value, 'number', `${name} is a measured count`);
    }
    assert.ok(data.jobs.length > 0);
  });
});
