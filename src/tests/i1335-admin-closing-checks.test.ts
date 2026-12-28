/**
 * #1335 A4, B5, B7, C4, C6, E14, E16: the closing checks of the platform administration issue, against the real
 * routes and PostgreSQL with made-up accounts only. More than 100 workspaces, unknown values, what support and a
 * workspace view must not show, access that needs a grant, a confirmation that no longer fits, the audit file, and
 * the customer's Billing answer next to the administrator's for every way a plan can come about.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { Server } from 'node:http';
import { callApi, closeServer, listenOnRandomPort, restoreEnv, signTestJwt, useLiveApiEnv } from './helpers/liveApiServer';
import { forgetRecentAdminViews } from '../server/services/adminViewLog';

const hasDb = Boolean(process.env.LF_TEST_DATABASE_URL);
const iso = (offsetMs = 0) => new Date(Date.now() + offsetMs).toISOString();
const DAY = 86_400_000;

describe('#1335 closing checks (PostgreSQL)', { skip: !hasDb && 'needs LF_TEST_DATABASE_URL' }, () => {
  const tag = crypto.randomBytes(5).toString('hex');
  const ids = { admin: crypto.randomUUID(), owner: crypto.randomUUID(), viewer: crypto.randomUUID(), partner: crypto.randomUUID(), support: crypto.randomUUID() };
  const email = (who: keyof typeof ids) => `${who}.${tag}@example.test`;
  const ws = (name: string) => `ws_c35_${tag}_${name}`;
  const tokens: Record<string, string> = {};
  let env: Record<string, string | undefined> = {};
  let server: Server | undefined;
  let base = '';
  let db: Awaited<ReturnType<(typeof import('../server/db/firestore'))['getDb']>>;
  const get = async <T>(path: string, who = 'admin') => {
    const res = await callApi(base, 'GET', path, { token: tokens[who] });
    return { status: res.status, body: res.json as T };
  };
  const send = (method: string, path: string, body: unknown, who = 'admin') => callApi(base, method, path, { token: tokens[who], body });
  const putWorkspace = (id: string, data: Record<string, unknown> = {}) => db.collection('workspaces').doc(id).set({
    id, uid: ids.owner, name: `Closing ${id}`, currency: 'USD', members: [ids.owner], roles: { [ids.owner]: 'owner' }, createdAt: iso(), ...data,
  });
  const putGrant = (id: string, data: Record<string, unknown>) => db.collection('platformGrants').doc(id).set({
    id, uid: ids.owner, email: email('owner'), kind: 'complimentary', level: 'full', scope: 'selected_workspaces', reason: 'Closing check',
    grantedBy: { uid: ids.admin, email: email('admin') }, grantedAt: iso(), expiresAt: null, status: 'active', ...data,
  });
  const auditRow = (id: string, data: Record<string, unknown>) => db.collection('auditLogs').doc(`${tag}_${id}`).set({
    id: `${tag}_${id}`, uid: ids.owner, userId: ids.owner, email: email('owner'), entityType: 'transaction', entityId: 'x', severity: 'info', ...data,
  });

  before(async () => {
    env = useLiveApiEnv('i1335-closing');
    const [{ getDb }, { createApp }] = await Promise.all([import('../server/db/firestore'), import('../../server')]);
    db = getDb();
    for (const who of Object.keys(ids) as (keyof typeof ids)[]) {
      const meta = who === 'admin' ? { admin: true, role: 'admin' } : {};
      await db.pool.query('insert into auth.users (id, email, email_confirmed_at, raw_app_meta_data) values ($1::uuid, $2, now(), $3::jsonb)', [ids[who], email(who), JSON.stringify(meta)]);
      await db.collection('users').doc(ids[who]).set({ uid: ids[who], email: email(who), role: who === 'admin' ? 'admin' : 'client', updatedAt: iso() });
      tokens[who] = await signTestJwt({ uid: ids[who], email: email(who), aal: 'aal2', authTimeOffsetSec: 0, appMetadata: meta, userMetadata: { email_verified: true } });
    }
    tokens.password = await signTestJwt({ uid: ids.admin, email: email('admin'), aal: 'aal1', authTimeOffsetSec: 0, appMetadata: { admin: true, role: 'admin' } });
    await db.collection('admins').doc(ids.admin).set({ uid: ids.admin, email: email('admin'), isAdmin: true, updatedAt: iso() });
    await db.collection('platformStaffRoles').doc(ids.support).set({ uid: ids.support, email: email('support'), roles: ['support_viewer'], status: 'active', reason: 'Closing check', updatedAt: iso() });
    ({ server, base } = await listenOnRandomPort(await createApp()));
  });

  after(async () => {
    await closeServer(server);
    if (db) {
      const like = `ws_c35_${tag}%`;
      const people = Object.values(ids);
      await db.pool.query('delete from public."auditLogs" where workspace_id like $1 or id like $2 or data->>\'uid\' = any($3::text[])', [like, `${tag}%`, people]);
      await db.pool.query('delete from public.transactions where workspace_id like $1', [like]);
      await db.pool.query('delete from public."billingLedgerTraces" where workspace_id like $1', [like]);
      await db.pool.query('delete from public."platformGrants" where data->>\'uid\' = any($1::text[]) or id like $2', [people, `%${tag}%`]);
      await db.pool.query('delete from public.workspaces where id like $1', [like]);
      for (const table of ['"platformStaffRoles"', 'admins', 'users']) await db.pool.query(`delete from public.${table} where id = any($1::text[])`, [people]);
      await db.pool.query('delete from auth.users where id = any($1::uuid[])', [people]);
      await db.terminate();
    }
    restoreEnv(env);
  });

  type Row = { id: string; plan: string | null; effectivePlan: string; seatCount: number; seatLimit: number; maxSeats: number | null; computeCreditBalance: number | null; txCount: number; planSource: string; billingBypassed: boolean; tester: boolean };
  type Page = { total: number; tenants: Row[]; nextStartAfter: string | null; checkedAt: string };

  it('E14/E16: every one of 120 workspaces is reachable, counts are real and an unknown value stays unknown', async () => {
    const page = Array.from({ length: 120 }, (_, i) => ws(`p${String(i).padStart(3, '0')}`));
    await db.pool.query(
      `insert into public.workspaces (id, data) select id, jsonb_build_object('id', id, 'uid', $2::text, 'name', 'Paged ' || id, 'currency', 'USD', 'members', jsonb_build_array($2::text), 'roles', jsonb_build_object($2::text, 'owner')) from unnest($1::text[]) id`,
      [page, ids.owner]);
    const last = page[119];
    await db.pool.query(
      `insert into public.transactions (id, data) select $1 || n, jsonb_build_object('id', $1 || n, 'workspaceId', $2::text, 'date', '2026-01-01', 'status', 'draft', 'amountCents', 0) from generate_series(1, 7) n`,
      [`${tag}_t`, last]);

    const seen: Row[] = [];
    let startAfter = '';
    for (let guard = 0; guard < 10; guard++) {
      const { status, body } = await get<Page>(`/api/v1/admin/telemetry?search=${tag}_p&limit=50${startAfter ? `&startAfter=${startAfter}` : ''}`);
      assert.equal(status, 200, JSON.stringify(body).slice(0, 300));
      assert.equal(body.total, 120);
      assert.ok(Number.isFinite(Date.parse(body.checkedAt)));
      seen.push(...body.tenants);
      if (!body.nextStartAfter) break;
      startAfter = body.nextStartAfter;
    }
    assert.deepEqual(seen.map(r => r.id), page);
    const row = seen[119];
    assert.equal(row.txCount, 7, 'the 120th workspace is counted too');
    assert.deepEqual([row.plan, row.maxSeats, row.computeCreditBalance], [null, null, null], 'nothing is invented');
    assert.deepEqual([row.effectivePlan, row.seatCount, row.seatLimit], ['free', 1, 1]);
    assert.equal((await get('/api/v1/admin/telemetry?limit=5000')).status, 400);
    assert.equal((await get('/api/v1/admin/telemetry', 'owner')).status, 403);
    assert.equal((await get('/api/v1/admin/telemetry', 'support')).status, 403);
  });

  it('SF-09: an open workspace search writes one viewed row, not one for every poll', async () => {
    forgetRecentAdminViews();
    const before = iso();
    const views = async () => Number((await db.pool.query<{ n: string }>(
      `select count(*)::text as n from public."floAccessLog" where data->>'actorUid' = $1 and data->>'action' = 'view_customer_records' and data->>'at' >= $2 and data->>'resource' like 'workspace list%'`,
      [ids.admin, before])).rows[0].n);
    const search = encodeURIComponent(`${tag}_p`);
    assert.equal((await get(`/api/v1/admin/telemetry?search=${search}`)).status, 200);
    assert.equal(await views(), 1, 'opening a search writes one viewed row');
    assert.equal((await get(`/api/v1/admin/telemetry?search=${search}`)).status, 200);
    assert.equal(await views(), 1, 'the 15-second poll of the same search adds no row');
    assert.equal((await get(`/api/v1/admin/telemetry?search=${search}&startAfter=ws_c35_${tag}_p050`)).status, 200);
    assert.equal(await views(), 1, 'paging inside the same search adds no row');
    assert.equal((await get(`/api/v1/admin/telemetry?search=${encodeURIComponent(`${tag}_q`)}`)).status, 200);
    assert.equal(await views(), 2, 'a changed search writes a new row');
  });

  it('B5/C4: the workspace view finds an old grant behind 200 newer ones and leaves the customer’s own settings out', async () => {
    const id = ws('detail');
    await putWorkspace(id, { plan: 'free', taxId: '12-3456789', bankAccountNumber: '000123456789', companyAddress: '1 Example Road' });
    await putGrant(`g_old_${tag}`, { workspaceIds: [id], grantedAt: '2020-01-01T00:00:00.000Z' });
    await db.pool.query(
      `insert into public."platformGrants" (id, data) select $1 || n, jsonb_build_object('id', $1 || n, 'uid', 'someone-else', 'kind', 'tester', 'scope', 'all_owned_workspaces', 'status', 'active', 'grantedAt', $2::text, 'reason', 'Other person') from generate_series(1, 210) n`,
      [`g_new_${tag}_`, iso(DAY)]);
    const { body } = await get<{ grants: { id: string }[]; entitlement: { effectivePlan: string } }>(`/api/v1/admin/workspaces/${id}`);
    assert.deepEqual(body.grants.map(g => g.id), [`g_old_${tag}`]);
    assert.equal(body.entitlement.effectivePlan, 'enterprise');
    assert.doesNotMatch(JSON.stringify(body), /12-3456789|000123456789|Example Road/);
  });

  it('C4/E9/E16: support sees the newest events of a busy workspace, and never what is in the books', async () => {
    const id = ws('busy');
    await putWorkspace(id);
    await db.pool.query(
      `insert into public."auditLogs" (id, data) select $1 || n, jsonb_build_object('id', $1 || n, 'workspaceId', $2::text, 'uid', $3::text, 'action', 'PAYMENT_RECORDED', 'entityType', 'payments', 'entityId', 'pay-' || n, 'timestamp', to_char(timestamp '2026-01-01' + n * interval '1 minute', 'YYYY-MM-DD"T"HH24:MI:SS".000Z"'), 'details', jsonb_build_object('description', 'Payment ' || n || ' of $4,200.00 recorded for Harbour Dental')) from generate_series(1, 400) n`,
      [`${tag}_a`, id, ids.owner]);
    await auditRow('newest', { workspaceId: id, action: 'MEMBER_ADDED', entityId: 'member-1', timestamp: '2026-02-01T00:00:00.000Z', details: { description: 'Added a member' } });
    type Timeline = { data: { entries: { at: string; title: string; detail: string; ref: string | null }[] } };
    for (const target of [`workspaceId=${id}`, `userId=${ids.owner}`]) {
      const first = (await get<Timeline>(`/api/v1/admin/operations/timeline?${target}&limit=50`, 'support')).body.data.entries;
      assert.doesNotMatch(JSON.stringify(first), /Harbour|4,200|pay-/, target);
      const events = first.filter(e => e.at.startsWith('2026-0'));
      assert.equal(events[0]?.detail, 'Added a member', target);
      assert.equal(events[1]?.at, '2026-01-01T06:40:00.000Z', 'event 400, not an arbitrary one');
      assert.equal(events[1]?.title, 'PAYMENT_RECORDED');
      const older = (await get<Timeline>(`/api/v1/admin/operations/timeline?${target}&limit=5&before=2026-01-01T03:00:00.000Z`, 'support')).body.data.entries;
      assert.deepEqual(older.map(e => e.at), [179, 178, 177, 176, 175].map(m => new Date(Date.UTC(2026, 0, 1, 0, m)).toISOString()));
    }
  });

  it('A5/C1: free access is only ever a grant, and never for an account that does not exist', async () => {
    const id = ws('flag');
    await putWorkspace(id);
    assert.equal((await send('PUT', `/api/v1/admin/workspaces/${id}`, { bypassBilling: true })).status, 400);
    assert.equal((await db.collection('workspaces').doc(id).get()).data()?.bypassBilling, undefined);
    assert.equal((await send('PUT', `/api/v1/admin/workspaces/${id}`, { bypassBilling: false })).status, 200);
    const nobody = crypto.randomUUID();
    assert.equal((await send('POST', '/api/v1/admin/platform-grants/preview', { uid: nobody, kind: 'tester' })).status, 404);
    assert.equal((await send('POST', `/api/v1/admin/users/${nobody}/suspend`, { reason: 'Nobody uses this id' })).status, 404);
    assert.equal((await db.collection('users').doc(nobody).get()).exists, false);
  });

  it('A4: a grant whose workspaces changed after the confirmation writes nothing', async () => {
    const { createPlatformGrant } = await import('../server/services/platformGrantService');
    const id = ws('confirm');
    await putWorkspace(id, { uid: ids.partner, members: [ids.partner], roles: { [ids.partner]: 'owner' } });
    const input = { uid: ids.partner, email: email('partner'), kind: 'tester' as const, reason: 'Closing check' };
    const actor = { uid: ids.admin, email: email('admin') };
    await assert.rejects(createPlatformGrant(db, actor, { ...input, confirmedWorkspaceIds: [] }), /changed after the preview/);
    await assert.rejects(createPlatformGrant(db, actor, { ...input, confirmedWorkspaceIds: [ws('gone')] }), /changed after the preview/);
    assert.equal((await db.collection('platformGrants').where('uid', '==', ids.partner).get()).docs.length, 0);
    assert.equal((await createPlatformGrant(db, actor, { ...input, confirmedWorkspaceIds: [id] })).workspaces[0].id, id);
    await db.pool.query('delete from public."platformGrants" where data->>\'uid\' = $1', [ids.partner]);
  });

  it('E14: the audit list takes whole days; the file has no book details and is itself on the audit trail', async () => {
    const id = ws('audit');
    await auditRow('evening', { workspaceId: id, action: 'PAYMENT_RECORDED', timestamp: '2026-03-05T21:30:00.000Z', details: { description: 'Payment from Harbour Dental', before: { total: 1 } } });
    const listed = await get<{ logs: unknown[] }>(`/api/v1/admin/audit-logs?workspaceId=${id}&startDate=2026-03-05&endDate=2026-03-05&userId=&action=&limit=50`);
    assert.equal(listed.body.logs.length, 1, 'an evening event belongs to its own day');
    for (const bad of ['limit=100000', 'limit=abc', 'endDate=notadate']) assert.equal((await get(`/api/v1/admin/audit-logs?${bad}`)).status, 400, bad);

    const exportAs = (who: string, body: unknown = { workspaceId: id, reason: 'Yearly access review' }) => fetch(`${base}/api/v1/admin/audit-logs/export`, {
      method: 'POST', headers: { Authorization: `Bearer ${tokens[who]}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    for (const who of ['owner', 'support', 'password']) assert.equal((await exportAs(who)).status, 403, who);
    assert.equal((await callApi(base, 'POST', '/api/v1/admin/audit-logs/export', { body: {} })).status, 401);
    assert.equal((await exportAs('admin', { workspaceId: id, reason: 'short' })).status, 400);
    const file = await exportAs('admin');
    assert.equal(file.status, 200);
    const csv = await file.text();
    assert.match(csv, /2026-03-05T21:30:00\.000Z.*PAYMENT_RECORDED/);
    assert.doesNotMatch(csv, /Harbour|total/);
    const trail = await db.pool.query<{ d: string }>(`select data->'details'->>'description' as d from public."auditLogs" where data->>'action' = 'ADMIN_AUDIT_EXPORTED' and data->>'uid' = $1`, [ids.admin]);
    assert.deepEqual(trail.rows.map(r => r.d), ['Exported the metadata of 1 audit records: Yearly access review']);
  });

  it('B7: the customer’s Billing answer equals the administrator’s for every way a plan comes about', async () => {
    const paid = { plan: 'growth', stripeSubscriptionId: `sub_${tag}`, subscriptionStatus: 'active', subscriptionPlan: 'growth', paymentStatus: 'active' };
    const cases: Record<string, { data: Record<string, unknown>; grant?: Record<string, unknown>; plan: string; source: string }> = {
      free: { data: { plan: 'free' }, plan: 'free', source: 'default_free' },
      alias: { data: { plan: 'sandbox' }, plan: 'free', source: 'default_free' },
      paid: { data: paid, plan: 'growth', source: 'paid_subscription' },
      override: { data: { plan: 'pro' }, plan: 'pro', source: 'plan_override' },
      legacy: { data: { plan: 'pro', bypassBilling: true }, plan: 'pro', source: 'legacy_bypass' },
      paidgrant: { data: paid, grant: { level: 'pro', expiresAt: iso(20 * DAY) }, plan: 'pro', source: 'platform_grant' },
      paidtester: { data: paid, grant: { kind: 'tester', level: undefined }, plan: 'growth', source: 'platform_grant' },
      coowner: { data: { plan: 'free', members: [ids.owner, ids.partner], roles: { [ids.owner]: 'owner', [ids.partner]: 'owner' } }, grant: { uid: ids.partner }, plan: 'enterprise', source: 'platform_grant' },
      ended: { data: { plan: 'enterprise', planBeforeGrant: 'free', bypassBilling: true, bypassBillingGrantId: `g_${tag}_ended`, bypassBillingUntil: iso(-DAY) }, grant: { expiresAt: iso(-DAY) }, plan: 'free', source: 'grant_baseline' },
      keptlegacy: { data: { plan: 'enterprise', planBeforeGrant: 'free', legacyBypassBilling: true, bypassBilling: false }, plan: 'free', source: 'grant_baseline' },
    };
    for (const [name, c] of Object.entries(cases)) {
      await putWorkspace(ws(name), c.data);
      if (c.grant) await putGrant(`g_${tag}_${name}`, { workspaceIds: [ws(name)], ...JSON.parse(JSON.stringify({ level: 'full', ...c.grant })), ...(c.grant.kind === 'tester' ? { level: null } : {}) });
    }
    type Person = { data: { workspaces: { id: string; billingBypassed: boolean; coveringGrantExpiresAt: string | null; entitlement: { effectivePlan: string; planSource: string; tester: boolean } }[] } };
    type Detail = { workspace: { seatLimit: number }; entitlement: { effectivePlan: string; planSource: string; billingBypassed: boolean; tester: boolean; stillBilled: boolean; grantExpiresAt: string | null } };
    const directory = (await get<Person>(`/api/v1/admin/users/${ids.owner}`)).body.data.workspaces;
    for (const [name, c] of Object.entries(cases)) {
      const customer = (await get<Record<string, unknown>>(`/api/v1/billing/status?workspaceId=${ws(name)}`, 'owner')).body;
      const shown = [customer.effectivePlan, customer.planSource, customer.effectiveBillingBypassed, customer.effectiveTester];
      assert.deepEqual(shown.slice(0, 2), [c.plan, c.source], name);
      const person = directory.find(w => w.id === ws(name))!;
      assert.deepEqual([person.entitlement.effectivePlan, person.entitlement.planSource, person.billingBypassed, person.entitlement.tester], shown, `${name}: person page`);
      assert.equal(person.coveringGrantExpiresAt, customer.effectiveGrantExpiresAt, `${name}: end date`);
      const { workspace, entitlement: e } = (await get<Detail>(`/api/v1/admin/workspaces/${ws(name)}`)).body;
      assert.deepEqual([e.effectivePlan, e.planSource, e.billingBypassed, e.tester], shown, `${name}: workspace page`);
      assert.deepEqual([workspace.seatLimit, e.stillBilled, e.grantExpiresAt], [customer.effectiveSeatLimit, customer.hasSubscription, customer.effectiveGrantExpiresAt], `${name}: seats, charges, end`);
      const row = (await get<Page>(`/api/v1/admin/telemetry?search=${ws(name)}`)).body.tenants.find(r => r.id === ws(name))!;
      assert.deepEqual([row.effectivePlan, row.planSource, row.billingBypassed, row.tester, row.seatLimit], [...shown, customer.effectiveSeatLimit], `${name}: registry`);
    }
  });

  it('AI costs: an admin sees provider cost beside charged credits for a business and month; customers and support are refused', async () => {
    const costWs = ws('aicost');
    const legacyWs = ws('ailegacy');
    const setupWs = ws('aisetup');
    await putWorkspace(costWs, { plan: 'growth', members: [ids.owner, ids.viewer], roles: { [ids.owner]: 'owner', [ids.viewer]: 'viewer' } });
    await putWorkspace(legacyWs, { plan: 'pro', aiCreditMarkup: 0.5 });
    await putWorkspace(setupWs, { plan: 'free' });
    const trace = (id: string, workspaceId: string, timestamp: string, data: Record<string, unknown>) => db.collection('billingLedgerTraces').doc(`${tag}_${id}`).set({
      id: `${tag}_${id}`, workspaceId, timestamp, algorithmName: 'ASSISTANT_TURN', ...data,
    });
    await trace('ai-a1', costWs, '2026-11-06T10:00:00.000Z', { aiCredits: 84, assistantTurn: { path: 'model', model: 'model-a', modelCalls: 1, costCents: 7, providerCostCents: 7, ok: true } });
    await trace('ai-a2', costWs, '2026-11-06T11:00:00.000Z', { assistantTurn: { path: 'model', model: 'model-a', modelCalls: 1, costCents: 0.5, providerCostCents: 0.5, ok: true } });
    await trace('ai-a3', costWs, '2026-11-06T12:00:00.000Z', { aiCredits: 0, assistantTurn: { path: 'model', model: 'model-a', modelCalls: 1, costCents: null, providerCostCents: 21, ok: false } });
    await trace('ai-a4', costWs, '2026-11-06T13:00:00.000Z', { assistantTurn: { path: 'model', model: 'model-b', modelCalls: 1, costCents: null, ok: true } });
    await trace('ai-a-old', costWs, '2026-10-06T10:00:00.000Z', { aiCredits: 500, assistantTurn: { path: 'model', model: 'model-a', modelCalls: 1, costCents: 100, providerCostCents: 100, ok: true } });
    // one business used AI only to set itself up, and only one of the two calls told its cost
    await trace('ai-s1', setupWs, '2026-11-08T10:00:00.000Z', { algorithmName: 'BUSINESS_SETUP', aiCredits: 60, assistantTurn: { path: 'model', model: 'model-a', modelCalls: 2, costCents: 5, providerCostCents: 4, providerCostCalls: 1, ok: true } });
    await trace('ai-b1', legacyWs, '2026-11-07T10:00:00.000Z', { assistantTurn: { path: 'model', model: 'model-b', modelCalls: 1, costCents: 10, providerCostCents: 9, ok: true } });

    const admin = await get<{ month: string; checkedAt: string; rows: Array<{ workspaceId: string; name: string; providerCostCents: number; chargedCredits: number; turns: number; unpricedTurns: number }> }>('/api/v1/admin/ai-costs?month=2026-11');
    assert.equal(admin.status, 200, JSON.stringify(admin.body));
    assert.equal(admin.body.month, '2026-11');
    assert.ok(Number.isFinite(Date.parse(admin.body.checkedAt)));
    assert.deepEqual(admin.body.rows.find(r => r.workspaceId === costWs), {
      workspaceId: costWs, name: `Closing ${costWs}`, providerCostCents: 28.5, chargedCredits: 90, turns: 4, unpricedTurns: 1,
    });
    assert.deepEqual(admin.body.rows.find(r => r.workspaceId === setupWs), {
      workspaceId: setupWs, name: `Closing ${setupWs}`, providerCostCents: 4, chargedCredits: 60, turns: 1, unpricedTurns: 1,
    }, 'setup counts, and a cost told for one of two calls is marked as incomplete');
    assert.deepEqual(admin.body.rows.find(r => r.workspaceId === legacyWs), {
      workspaceId: legacyWs, name: `Closing ${legacyWs}`, providerCostCents: 9, chargedCredits: 150, turns: 1, unpricedTurns: 0,
    });
    for (const bad of ['2026-13', 'not-a-month', '2026-1']) assert.equal((await get(`/api/v1/admin/ai-costs?month=${bad}`)).status, 400, bad);
    assert.equal((await get('/api/v1/admin/ai-costs?month=2026-11', 'owner')).status, 403);
    assert.equal((await get('/api/v1/admin/ai-costs?month=2026-11', 'support')).status, 403);

    // The same business's owner and viewer see credits only, never the admin's cost fields.
    for (const who of ['owner', 'viewer']) {
      const customer = await get<{ usage: { assistant: Record<string, unknown> } }>(`/api/v1/workspaces/${costWs}/usage`, who);
      assert.equal(customer.status, 200, `${who}: ${JSON.stringify(customer.body)}`);
      assert.match(JSON.stringify(customer.body), /"credits"/);
      assert.doesNotMatch(JSON.stringify(customer.body), /providerCostCents|costCents|markup/, who);
    }
    assert.equal((await get(`/api/v1/workspaces/${costWs}/usage`, 'partner')).status, 403, 'a stranger reads no usage');
    const customerTurns = await get<{ turns: Array<Record<string, unknown>> }>(`/api/v1/workspaces/${costWs}/usage/assistant-turns`, 'owner');
    assert.equal(customerTurns.status, 200, JSON.stringify(customerTurns.body));
    assert.ok(customerTurns.body.turns.length > 0);
    assert.doesNotMatch(JSON.stringify(customerTurns.body), /providerCostCents|costCents|markup/);
    assert.equal((await get(`/api/v1/workspaces/${costWs}/usage/assistant-turns`, 'viewer')).status, 403);
    assert.equal((await get(`/api/v1/workspaces/${costWs}/usage/assistant-turns`, 'partner')).status, 403);

    // A real member login cannot read the trace table directly from PostgreSQL; an admin can.
    const readTracesAs = async (uid: string, email: string) => {
      const client = await db.pool.connect();
      try {
        await client.query('begin');
        await client.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ role: 'authenticated', sub: uid, email, aal: 'aal2' })]);
        await client.query('set local role authenticated');
        const result = await client.query<{ n: number }>('select count(*)::int as n from public."billingLedgerTraces" where workspace_id = $1', [costWs]);
        await client.query('rollback');
        return result.rows[0]?.n;
      } finally { client.release(); }
    };
    assert.deepEqual([await readTracesAs(ids.owner, email('owner')), await readTracesAs(ids.viewer, email('viewer')), await readTracesAs(ids.partner, email('partner'))], [0, 0, 0], 'owner, viewer and stranger read no AI cost trace directly');
    assert.equal(await readTracesAs(ids.admin, email('admin')), 5, 'a platform admin still reads the traces directly');
  });

  it('C6: the snapshot for the dry run is one read, holds no names or texts, and the report reads it', async () => {
    const sql = readFileSync(new URL('../../scripts/grant-migration-export.sql', import.meta.url), 'utf8');
    const client = await db.pool.connect();
    let snapshot: { workspaces: { id: string }[]; platformGrants: { id: string }[] };
    try {
      await client.query('begin read only');
      snapshot = (await client.query<{ snapshot: typeof snapshot }>(sql)).rows[0].snapshot;
    } finally { await client.query('rollback'); client.release(); }
    assert.ok(snapshot.workspaces.some(w => w.id === ws('legacy')));
    assert.doesNotMatch(JSON.stringify(snapshot), new RegExp(`@example|Closing|12-3456789|sub_${tag}`));
    const { analyzeGrantMigration } = await import('../../scripts/grant-migration-report.mjs');
    const report = analyzeGrantMigration(snapshot);
    assert.ok(report.items.some(i => i.workspaceId === ws('legacy') && i.category === 'legacy_bypass_no_grant'));
    assert.equal(report.comparison.find(r => r.workspaceId === ws('paidgrant'))?.proposed.effectivePlan, 'pro');
  });
});
