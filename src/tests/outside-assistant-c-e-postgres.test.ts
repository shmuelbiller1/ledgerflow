/**
 * Outside-assistant #1470 C01/C02/E03/E07/E09/E10 tests on the real PostgreSQL harness.
 * Covers typed reads through all balance/report contracts, one live operation derivation with the
 * plan policy table, OAuth discovery + dynamic registration + standard authorization/token flow,
 * saved work requests and schedules with owner pause/delete, and the accountant handoff projection
 * with original-step refusal, a single claim and a partner-visible decision.
 */
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { Server } from 'node:http';
import {
  insertUser, makeAccount, makeWorkspace, mintJwt, restoreEnv, saveEnv, setTestEnv, startServer,
  type CreateApp, type Db,
} from './helpers/secHarness';
import { reviewSandbox } from '../server/commands/sandboxReview';
import { derivePartnerAllowedOperations, PARTNER_PLAN_OPERATIONS } from '../server/services/partnerPolicy';
import { nextPartnerSlot, runDuePartnerWorkRequests } from '../server/services/agentWorkRequests';
import { returnEndedHandoffs } from '../server/services/agentHandoffReturn';
import { PARTNER_OPERATION_NAMES } from '../lib/agentPartnerContract';

const hasDb = Boolean(process.env.LF_TEST_DATABASE_URL);
const OPERATIONS = ['capabilities.read', 'reports.read', 'evidence.submit', 'bills.propose', 'work.request', 'status.read'];

interface ApiResult { status: number; headers: Headers; text: string; json: Record<string, unknown> }

async function api(base: string, method: string, path: string, token?: string, body?: unknown, headers: Record<string, string> = {}): Promise<ApiResult> {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: {
      'X-LedgerFlow-Request': '1',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...headers,
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  return parseResult(response);
}

async function parseResult(response: Response): Promise<ApiResult> {
  const text = await response.text();
  let json: unknown = {};
  try { json = text ? JSON.parse(text) : {}; } catch { /* keep the refusal */ }
  return { status: response.status, headers: response.headers, text, json: (json && typeof json === 'object' ? json : {}) as Record<string, unknown> };
}

function pkce(): { verifier: string; challenge: string } {
  const verifier = crypto.randomBytes(48).toString('base64url');
  return { verifier, challenge: crypto.createHash('sha256').update(verifier).digest('base64url') };
}

describe('Outside assistant C01/C02/E03/E07/E09/E10 (PostgreSQL)', { skip: !hasDb && 'needs LF_TEST_DATABASE_URL' }, () => {
  const tag = crypto.randomBytes(4).toString('hex');
  const ws = `ws_oa_${tag}`;
  const owner = crypto.randomUUID();
  const accountant = crypto.randomUUID();
  const viewer = crypto.randomUUID();
  let db: Db;
  let server: Server | undefined;
  let base = '';
  let ownerToken = '';
  let accountantToken = '';
  let viewerToken = '';
  let savedEnv: Record<string, string | undefined> = {};
  let clientId = '';
  let redirectUri = '';
  let partnerToken = '';
  let grantId = '';
  let evidenceId = '';
  let proposalSandboxId = '';
  let proposalStepId = '';
  const evidenceBody = {
    source: 'partner-upload',
    sourceRef: { externalId: `inv-${tag}`, version: '1', contentHash: crypto.createHash('sha256').update(`doc-${tag}`).digest('hex') },
    vendorName: 'Northwind Supplies', invoiceNumber: `1001-${tag}`, date: '2026-03-15', dueDate: '2026-04-15',
    amountCents: 12500, currency: 'USD', memo: 'Office supplies',
  };

  const formToken = async (payload: Record<string, string>) => {
    const response = await fetch(`${base}/api/v1/agent/v1/oauth/token`, {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(payload).toString(),
    });
    return parseResult(response);
  };

  before(async () => {
    savedEnv = saveEnv();
    const savedRate = process.env.LF_AGENT_RATE_LIMIT_PER_MIN;
    setTestEnv('outsideassistant');
    process.env.SESSION_SECRET = 'test-outside-assistant-session-secret-0000000000001';
    process.env.LF_AGENT_RATE_LIMIT_PER_MIN = '1000';
    savedEnv = { ...savedEnv, LF_AGENT_RATE_LIMIT_PER_MIN: savedRate };
    const { getDb } = await import('../server/db/firestore');
    const appModule = await import('../../server');
    db = getDb();
    for (const [uid, local] of [[owner, 'owner'], [accountant, 'accountant'], [viewer, 'viewer']] as const) {
      await insertUser(db, uid, `${local}_${tag}@outsideassistant.test`);
    }
    await makeWorkspace(db, ws, 'Outside Assistant Books', owner, { [owner]: 'owner', [accountant]: 'accountant', [viewer]: 'viewer' });
    await makeAccount(db, `${ws}_rev`, ws, '4000', 'Services Income', 'revenue', 'Income');
    await makeAccount(db, `${ws}_exp`, ws, '6000', 'Operating Expense', 'expense', 'Expense');
    await makeAccount(db, `${ws}_cash`, ws, '1000', 'Cash', 'asset', 'Cash');
    await makeAccount(db, `${ws}_ap`, ws, '2000', 'Accounts Payable', 'liability', 'Payables');
    await db.collection('transactions').doc(`${ws}_tx_income`).set({
      id: `${ws}_tx_income`, workspaceId: ws, date: '2026-03-10', status: 'completed', description: 'March revenue',
      lines: [{ accountId: `${ws}_rev`, amountCents: -100000 }, { accountId: `${ws}_cash`, amountCents: 100000 }],
    });
    await db.collection('transactions').doc(`${ws}_tx_expense`).set({
      id: `${ws}_tx_expense`, workspaceId: ws, date: '2026-03-12', status: 'completed', description: 'March expense',
      lines: [{ accountId: `${ws}_exp`, amountCents: 40000 }, { accountId: `${ws}_cash`, amountCents: -40000 }],
    });
    ownerToken = await mintJwt(owner, `owner_${tag}@outsideassistant.test`);
    accountantToken = await mintJwt(accountant, `accountant_${tag}@outsideassistant.test`);
    viewerToken = await mintJwt(viewer, `viewer_${tag}@outsideassistant.test`);
    const { createApp } = appModule as { createApp: CreateApp };
    ({ server } = await startServer(createApp));
    base = `http://127.0.0.1:${(server!.address() as { port: number }).port}`;
  });

  after(async () => {
    if (server) await new Promise<void>(resolve => server!.close(() => resolve()));
    restoreEnv(savedEnv);
    if (!db) return;
    for (const table of ['agentEvidence', 'agentGrants', 'agentClients', 'chartAccounts', 'transactions', 'notifications', 'auditLogs', 'workspaces']) {
      await db.pool.query(`delete from public."${table}" where workspace_id = $1 or id = $1`, [ws]).catch(() => {});
    }
    await db.pool.query(`delete from public."agentClients" where data->>'workspaceId' = '__oauth__' and data->>'clientId' = $1`, [clientId]).catch(() => {});
    await db.terminate().catch(() => {});
  });

  test('C02: plan policy table maps every plan and role/sandbox/token scopes only narrow permission', () => {
    const workspace = { roles: { [owner]: 'owner' } };
    for (const plan of Object.keys(PARTNER_PLAN_OPERATIONS)) {
      assert.deepEqual([...PARTNER_PLAN_OPERATIONS[plan as keyof typeof PARTNER_PLAN_OPERATIONS]], PARTNER_OPERATION_NAMES);
      assert.deepEqual(derivePartnerAllowedOperations({ workspace, plan, role: 'owner', grantOperations: OPERATIONS as never, tokenScope: OPERATIONS as never, policy: 'partner' }), OPERATIONS);
    }
    assert.deepEqual(derivePartnerAllowedOperations({ workspace, plan: 'free', role: 'owner', grantOperations: OPERATIONS as never, tokenScope: OPERATIONS as never, policy: 'partner', sandboxAdmitted: false }), ['capabilities.read', 'reports.read', 'status.read']);
    assert.deepEqual(derivePartnerAllowedOperations({ workspace, role: 'viewer', plan: 'pro' as never, grantOperations: OPERATIONS as never, tokenScope: OPERATIONS as never, policy: 'partner' }), ['capabilities.read', 'reports.read', 'status.read']);
    assert.deepEqual(derivePartnerAllowedOperations({ workspace, plan: 'free', role: 'owner', grantOperations: ['capabilities.read', 'bills.propose'] as never, tokenScope: ['capabilities.read'] as never, policy: 'partner' }), ['capabilities.read']);
    assert.deepEqual(derivePartnerAllowedOperations({ workspace, plan: 'free', role: 'owner', grantOperations: OPERATIONS as never, tokenScope: OPERATIONS as never, policy: 'partner' }).includes('work.request'), true);
  });

  test('E09: discovery and dynamic client registration work without cookies; standard OAuth authorize and form token sign in', async () => {
    const asMetadata = await api(base, 'GET', '/.well-known/oauth-authorization-server');
    assert.equal(asMetadata.status, 200, asMetadata.text);
    assert.equal(asMetadata.json.registration_endpoint, `${base}/api/v1/agent/v1/oauth/register`);
    assert.equal(asMetadata.json.token_endpoint, `${base}/api/v1/agent/v1/oauth/token`);
    assert.equal(asMetadata.json.authorization_endpoint, `${base}/oauth/authorize`);
    assert.deepEqual(asMetadata.json.code_challenge_methods_supported, ['S256']);
    const prMetadata = await api(base, 'GET', '/.well-known/oauth-protected-resource');
    assert.equal(prMetadata.status, 200, prMetadata.text);
    assert.equal(prMetadata.json.resource, `${base}/api/v1/agent/v1/mcp`);
    assert.equal(prMetadata.json.registration_endpoint, `${base}/api/v1/agent/v1/oauth/register`);

    const badRedirect = await api(base, 'POST', '/api/v1/agent/v1/oauth/register', undefined, { client_name: 'Bad', redirect_uris: ['http://evil.example/cb'] });
    assert.equal(badRedirect.status, 400, badRedirect.text);
    const secretAttempt = await api(base, 'POST', '/api/v1/agent/v1/oauth/register', undefined, { client_name: 'Secret', redirect_uris: ['http://127.0.0.1:8765/callback'], token_endpoint_auth_method: 'client_secret_basic' });
    assert.equal(secretAttempt.status, 201, secretAttempt.text);
    assert.equal(secretAttempt.json.token_endpoint_auth_method, 'none', 'an app that asks for a secret is told it signs in without one');
    assert.equal(secretAttempt.text.includes('client_secret'), false);

    const registered = await api(base, 'POST', '/api/v1/agent/v1/oauth/register', undefined, {
      client_name: 'MCP Host', redirect_uris: ['http://127.0.0.1:8765/callback', 'http://localhost:8765/callback'],
      scope: OPERATIONS.join(' '),
    });
    assert.equal(registered.status, 201, registered.text);
    clientId = String(registered.json.client_id);
    redirectUri = 'http://127.0.0.1:8765/callback';
    assert.match(clientId, /^lfapp_/);
    assert.equal(registered.json.token_endpoint_auth_method, 'none');
    assert.equal(JSON.stringify(registered.json).includes('client_secret'), false);

    const info = await api(base, 'GET', `/api/v1/agent/v1/oauth/client?client_id=${clientId}&redirect_uri=${encodeURIComponent(redirectUri)}`, ownerToken);
    assert.equal(info.status, 200, info.text);
    assert.equal((info.json.client as { client_name: string }).client_name, 'MCP Host');
    const wrongRedirect = await api(base, 'GET', `/api/v1/agent/v1/oauth/client?client_id=${clientId}&redirect_uri=${encodeURIComponent('http://127.0.0.1:9999/cb')}`, ownerToken);
    assert.equal(wrongRedirect.status, 400, wrongRedirect.text);
    assert.equal(wrongRedirect.json.code, 'INVALID_GRANT');

    const { verifier, challenge } = pkce();
    const state = `state-${tag}`;
    const authorize = await api(base, 'POST', '/api/v1/agent/v1/oauth/authorize', ownerToken, {
      workspaceId: ws, clientId, redirectUri, responseType: 'code', state, codeChallenge: challenge,
      codeChallengeMethod: 'S256', scope: OPERATIONS.join(' '), purpose: 'Automatic sign-in outside assistant',
    });
    assert.equal(authorize.status, 200, authorize.text);
    const redirect = new URL(String(authorize.json.redirectUrl));
    assert.equal(redirect.origin + redirect.pathname, redirectUri);
    assert.equal(redirect.searchParams.get('state'), state);
    grantId = String(redirect.searchParams.get('grant_id'));
    const code = String(redirect.searchParams.get('code'));
    assert.ok(grantId && code);

    const wrong = await formToken({ grant_type: 'authorization_code', code, code_verifier: `${verifier}-wrong` });
    assert.equal(wrong.status, 400, wrong.text);
    const tokens = await formToken({ grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: redirectUri });
    assert.equal(tokens.status, 200, tokens.text);
    partnerToken = String(tokens.json.access_token);
    assert.ok(partnerToken.startsWith('lfp_'));
    assert.equal(tokens.json.grant_id, grantId);
    assert.equal(tokens.json.contract_version, '1.3');

    const refreshed = await formToken({ grant_type: 'refresh_token', refresh_token: String(tokens.json.refresh_token) });
    assert.equal(refreshed.status, 200, refreshed.text);
    assert.notEqual(refreshed.json.refresh_token, tokens.json.refresh_token);
    partnerToken = String(refreshed.json.access_token);
  });

  test('E09: an app that registered for reports only can finish signing in, and gets no more than that', async () => {
    const registered = await api(base, 'POST', '/api/v1/agent/v1/oauth/register', undefined, { client_name: 'Reader', redirect_uris: [redirectUri], scope: 'reports.read' });
    assert.equal(registered.status, 201, registered.text);
    assert.equal(registered.json.scope, 'capabilities.read reports.read status.read');
    const ask = (scope?: string) => api(base, 'POST', '/api/v1/agent/v1/oauth/authorize', ownerToken, {
      workspaceId: ws, clientId: String(registered.json.client_id), redirectUri, codeChallenge: pkce().challenge, ...(scope ? { scope } : {}),
    });
    for (const scope of ['capabilities.read reports.read status.read', undefined]) assert.equal((await ask(scope)).status, 200);
    assert.equal((await ask('reports.read evidence.submit')).status, 403);
    // it registered before "report a problem" existed: the person may still tick that box
    assert.equal((await ask('reports.read support.report')).status, 200);
    await db.pool.query(`delete from public."agentClients" where data->>'clientId' = $1`, [registered.json.client_id]);
  });

  test('an app connected before the ids changed keeps its access, its refresh token and its grant', async () => {
    const { consentAgentGrant, resolveAgentGrantContext, refreshAgentGrantToken, verifyAgentAccessToken } = await import('../server/auth/agentGrant');
    const oldClient = `legacy-${tag}`;
    const hash = (value: string) => crypto.createHash('sha256').update(value).digest('hex');
    const short = hash(`${ws}\u001f${oldClient}`).slice(0, 32);
    const input = { clientId: oldClient, clientName: 'Older app', purpose: 'Reading reports' } as unknown as Parameters<typeof consentAgentGrant>[3];
    const made = await consentAgentGrant(db, ws, { uid: owner }, input);
    const grants = db.collection('agentGrants'); const clients = db.collection('agentClients');
    // Put the records where the first version kept them, with its plain refresh hash.
    const grant = (await grants.doc(made.grant.id).get()).data() as Record<string, unknown>;
    const client = (await clients.where('clientId', '==', oldClient).get()).docs[0];
    const { grantId: _grantId, ...oldRecord } = client.data() as Record<string, unknown>;
    await clients.doc(client.id).delete(); await grants.doc(made.grant.id).delete();
    await clients.doc(`client_${short}`).set({ ...oldRecord, id: `client_${short}` });
    await grants.doc(`grant_${short}`).set({ ...grant, id: `grant_${short}`, refreshHash: hash('older-refresh-token'), refreshExpiresAt: new Date(Date.now() + 3_600_000).toISOString() });
    const tokens = await refreshAgentGrantToken(db, { grantId: `grant_${short}`, clientId: oldClient, refreshToken: 'older-refresh-token' });
    assert.equal((await resolveAgentGrantContext(db, verifyAgentAccessToken(tokens.access_token)!)).grant.id, `grant_${short}`);
    await assert.rejects(refreshAgentGrantToken(db, { grantId: `grant_${short}`, clientId: oldClient, refreshToken: 'older-refresh-token' }), 'an old token works once');
    assert.equal((await consentAgentGrant(db, ws, { uid: owner }, input)).grant.id, `grant_${short}`, 'allowing it again renews the same connection');
  });

  test('E07: weekly and monthly schedules keep their day when a run is late', () => {
    const weekly = { frequency: 'weekly', timeUtc: '09:30', createdAt: '2026-03-02T08:00:00.000Z', nextRunAt: '2026-03-02T09:30:00.000Z' } as const;
    assert.equal(nextPartnerSlot(weekly, Date.parse('2026-03-03T05:00:00Z')), '2026-03-09T09:30:00.000Z');
    assert.equal(nextPartnerSlot(weekly, Date.parse('2026-03-20T05:00:00Z')), '2026-03-23T09:30:00.000Z', 'missed weeks are skipped, still a Monday');
    const monthly = { frequency: 'monthly', timeUtc: '09:30', createdAt: '2026-01-31T10:00:00.000Z', nextRunAt: '2026-02-28T09:30:00.000Z' } as const;
    assert.equal(nextPartnerSlot(monthly, Date.parse('2026-03-01T05:00:00Z')), '2026-03-31T09:30:00.000Z', 'back to the 31st after February');
    assert.equal(nextPartnerSlot({ ...monthly, nextRunAt: '2026-12-31T09:30:00.000Z' }, Date.parse('2027-01-01T05:00:00Z')), '2027-01-31T09:30:00.000Z');
    assert.equal(nextPartnerSlot({ ...weekly, frequency: 'daily' }, Date.parse('2026-03-03T10:00:00Z')), '2026-03-04T09:30:00.000Z');
  });

  test('C01: typed report readers serve all four permitted contract reports and refuse undeclared params', async () => {
    for (const [name, query] of [
      ['profit-and-loss', 'startDate=2026-01-01&endDate=2026-12-31&basis=accrual'],
      ['balance-sheet', 'endDate=2026-12-31&basis=accrual'],
      ['trial-balance', 'asOfDate=2026-12-31'],
      ['cash-flow', 'startDate=2026-01-01&endDate=2026-12-31'],
    ] as const) {
      const result = await api(base, 'GET', `/api/v1/agent/v1/reports/${name}?${query}`, partnerToken);
      assert.equal(result.status, 200, `${name}: ${result.text}`);
      assert.equal(result.json.report, name);
      assert.equal(result.json.status, 'success');
      assert.equal((result.json.period as { basis?: string }).basis, name === 'cash-flow' ? 'cash' : 'accrual', 'cash flow is about cash whatever the books are kept on');
    }
    const extra = await api(base, 'GET', '/api/v1/agent/v1/reports/trial-balance?asOfDate=2026-12-31&basis=accrual', partnerToken);
    assert.equal(extra.status, 400, extra.text);
    const mcpExtra = await api(base, 'POST', '/api/v1/agent/v1/mcp', partnerToken, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'ledgerflow_report_cash_flow', arguments: { startDate: '2026-01-01', endDate: '2026-12-31', basis: 'cash' } } }, { Accept: 'application/json, text/event-stream' });
    assert.match(mcpExtra.text, /are allowed for this report/, 'a setting the report cannot follow is refused, never ignored');
    const balance = await api(base, 'GET', '/api/v1/balances?workspaceId=' + ws + '&asOf=2026-12-31', ownerToken);
    assert.equal(balance.status, 200, balance.text);
    const partnerOnBalances = await api(base, 'GET', '/api/v1/balances?workspaceId=' + ws + '&asOf=2026-12-31', partnerToken);
    assert.equal(partnerOnBalances.status, 401, 'partner token never reaches the person balance route');
  });

  test('E07: work requests and schedules are saved, idempotent, owner-controllable and run due slots once', async () => {
    const submitted = await api(base, 'POST', '/api/v1/agent/v1/evidence', partnerToken, evidenceBody, { 'Idempotency-Key': `ev-${tag}-1` });
    assert.equal(submitted.status, 201, submitted.text);
    evidenceId = String(submitted.json.evidenceId);

    const workBody = { kind: 'draft_bill', evidenceId, accountId: `${ws}_exp`, note: 'Prepare the vendor bill draft', schedule: { frequency: 'daily', timeUtc: '09:30' } };
    const created = await api(base, 'POST', '/api/v1/agent/v1/work-requests', partnerToken, workBody, { 'Idempotency-Key': `work-${tag}-1` });
    assert.equal(created.status, 201, created.text);
    const workRequest = created.json.workRequest as { id: string; status: string; sandboxId?: string; reviewUrl?: string };
    const schedule = created.json.schedule as { id: string; nextRunAt: string; enabled: boolean };
    assert.equal(workRequest.status, 'awaiting_person_review');
    assert.ok(workRequest.reviewUrl);
    assert.equal(schedule.enabled, true);
    assert.ok(Date.parse(schedule.nextRunAt) > Date.now());
    proposalSandboxId = String(workRequest.sandboxId);
    const sandbox = await api(base, 'GET', `/api/v1/workspaces/${ws}/sandboxes/${proposalSandboxId}`, ownerToken);
    assert.equal(sandbox.status, 200, sandbox.text);
    proposalStepId = (sandbox.json.steps as Array<{ id: string }>)[0].id;

    const replay = await api(base, 'POST', '/api/v1/agent/v1/work-requests', partnerToken, workBody, { 'Idempotency-Key': `work-${tag}-1` });
    assert.equal(replay.status, 200, replay.text);
    assert.equal(replay.json.created, false);
    const usage = async () => ((await db.collection('agentGrants').doc(grantId).get()).data() as { usage: { proposals: number } }).usage.proposals;
    assert.equal(await usage(), 2, 'a drafting work request counts as a draft, like a direct one');
    const cut = `work-${tag}-cut`;
    const failing = { kind: 'draft_bill', evidenceId, accountId: `${ws}_exp` };
    const account = db.collection('chartAccounts').doc(`${ws}_exp`);
    // The bill already exists for this evidence, so first take the proposal away to act a cut-off first try.
    const evidenceRef = db.collection('agentEvidence').doc(evidenceId);
    const whole = (await evidenceRef.get()).data() as Record<string, unknown>;
    await evidenceRef.set({ ...whole, proposal: null, status: 'submitted' }, { merge: false });
    await account.update({ archived: true });
    const firstTry = await api(base, 'POST', '/api/v1/agent/v1/work-requests', partnerToken, failing, { 'Idempotency-Key': cut });
    assert.equal(firstTry.status, 422, firstTry.text);
    await account.update({ archived: false });
    await evidenceRef.set(whole, { merge: false });
    const secondTry = await api(base, 'POST', '/api/v1/agent/v1/work-requests', partnerToken, failing, { 'Idempotency-Key': cut });
    assert.equal(secondTry.status, 200, secondTry.text);
    assert.equal((secondTry.json.workRequest as { status: string; sandboxId?: string }).sandboxId, proposalSandboxId, 'the same request again finishes the draft');
    const elsewhere = await api(base, 'POST', '/api/v1/agent/v1/work-requests', partnerToken, { ...failing, accountId: `${ws}_rev` }, { 'Idempotency-Key': `work-${tag}-elsewhere` });
    assert.equal(elsewhere.status, 409, 'BUG-37: another account is not the same request');
    const conflict = await api(base, 'POST', '/api/v1/agent/v1/work-requests', partnerToken, { ...workBody, note: 'Different' }, { 'Idempotency-Key': `work-${tag}-1` });
    assert.equal(conflict.status, 409, conflict.text);

    const listed = await api(base, 'GET', '/api/v1/agent/v1/work-requests', partnerToken);
    assert.equal(listed.status, 200, listed.text);
    assert.equal((listed.json.items as Array<{ id: string }>).some(item => item.id === workRequest.id), true);
    const status = await api(base, 'GET', `/api/v1/agent/v1/status/${workRequest.id}`, partnerToken);
    assert.equal(status.status, 200, status.text);

    const settings = await api(base, 'GET', `/api/v1/workspaces/${ws}/connected-apps`, ownerToken);
    const listedGrant = (settings.json.grants as Array<{ id: string; schedules: Array<{ id: string; enabled: boolean }>; workRequests: Array<{ id: string }> }>).find(grant => grant.id === grantId)!;
    assert.equal(listedGrant.schedules.some(row => row.id === schedule.id && row.enabled), true);
    assert.equal(listedGrant.workRequests.some(row => row.id === workRequest.id), true);
    assert.deepEqual((listedGrant.workRequests.find(row => row.id === workRequest.id) as unknown as { about: unknown }).about, { vendorName: 'Northwind Supplies', invoiceNumber: `1001-${tag}`, date: '2026-03-15', amountCents: 12500, currency: 'USD' });
    assert.equal(listed.text.includes('Northwind'), false, 'the app itself is not told more than it sent');

    const paused = await api(base, 'PATCH', `/api/v1/workspaces/${ws}/connected-apps/${grantId}/schedules/${schedule.id}`, ownerToken, { enabled: false });
    assert.equal(paused.status, 200, paused.text);
    assert.equal((paused.json.grant as { schedules: Array<{ enabled: boolean }> }).schedules[0].enabled, false);
    const duePaused = await runDuePartnerWorkRequests(db, Date.parse(schedule.nextRunAt) + 60_000);
    assert.equal(duePaused.some(row => row.scheduleId === schedule.id), false, 'paused schedule never runs');

    const resumed = await api(base, 'PATCH', `/api/v1/workspaces/${ws}/connected-apps/${grantId}/schedules/${schedule.id}`, ownerToken, { enabled: true });
    assert.equal(resumed.status, 200, resumed.text);
    const resumedNext = (resumed.json.grant as { schedules: Array<{ nextRunAt: string }> }).schedules[0].nextRunAt;
    const due = await runDuePartnerWorkRequests(db, Date.parse(resumedNext) + 60_000);
    assert.equal(due.filter(row => row.scheduleId === schedule.id).length, 1);
    const again = await runDuePartnerWorkRequests(db, Date.parse(resumedNext) + 120_000);
    assert.equal(again.some(row => row.scheduleId === schedule.id), false, 'one run per due slot');

    const grantRef = db.collection('agentGrants').doc(grantId);
    // A draft made by the schedule counts against the daily allowance, as when the app asks itself.
    const grantNow = async () => (await grantRef.get()).data() as { budget: Record<string, number>; usage: { proposals: number }; schedules: Array<{ nextRunAt: string }> };
    const runNext = async () => (await runDuePartnerWorkRequests(db, Date.parse((await grantNow()).schedules[0].nextRunAt) + 60_000)).find(row => row.scheduleId === schedule.id)!.outcome;
    const { budget } = await grantNow();
    const drafted = (await evidenceRef.get()).data() as Record<string, unknown>;
    await evidenceRef.set({ ...drafted, proposal: null, status: 'submitted' }, { merge: false });
    await grantRef.update({ budget: { ...budget, proposalsPerDay: 0 } });
    assert.match(await runNext(), /^failed:.*daily proposal budget/);
    assert.equal(((await evidenceRef.get()).data() as { proposal?: unknown }).proposal ?? null, null);
    await grantRef.update({ budget });
    assert.doesNotMatch(await runNext(), /^failed/);
    assert.equal((await grantNow()).usage.proposals, 1);
    await runNext();
    assert.equal((await grantNow()).usage.proposals, 0, 'the next day the draft is there already: nothing new is counted');

    // Work it may no longer ask for does not run, even when the schedule is still on.
    const allowed = (await grantRef.get()).data() as { operations: string[]; schedules: Array<{ nextRunAt: string }> };
    await grantRef.update({ operations: allowed.operations.filter(name => name !== 'work.request') });
    const refused = await runDuePartnerWorkRequests(db, Date.parse(allowed.schedules[0].nextRunAt) + 60_000);
    assert.match(refused.find(row => row.scheduleId === schedule.id)!.outcome, /^failed:.*work\.request/);
    await grantRef.update({ operations: allowed.operations });
    // A grant for one report's own figure never opens the totals of another report.
    await grantRef.update({ fields: ['income'] });
    assert.equal((await api(base, 'GET', '/api/v1/agent/v1/reports/profit-and-loss?startDate=2026-01-01&endDate=2026-12-31', partnerToken)).status, 200);
    const wider = await api(base, 'GET', '/api/v1/agent/v1/reports/trial-balance?asOfDate=2026-12-31', partnerToken);
    assert.equal(wider.status, 403, wider.text);
    assert.equal(wider.json.code, 'REPORT_NOT_GRANTED');
    await grantRef.update({ fields: ['totals'] });

    const removed = await api(base, 'DELETE', `/api/v1/workspaces/${ws}/connected-apps/${grantId}/schedules/${schedule.id}`, ownerToken);
    assert.equal(removed.status, 200, removed.text);
    assert.equal((removed.json.grant as { schedules: unknown[] }).schedules.length, 0);
    const viewerDenied = await api(base, 'PATCH', `/api/v1/workspaces/${ws}/connected-apps/${grantId}/schedules/none`, viewerToken, { enabled: true });
    assert.equal(viewerDenied.status, 403, viewerDenied.text);
  });

  test('C02 live role: a viewer grant drops write operations and refuses evidence submission', async () => {
    const ref = db.collection('workspaces').doc(ws);
    const original = (await ref.get()).data() as Record<string, unknown>;
    const roles = { ...(original.roles as Record<string, string>), [owner]: 'viewer' };
    await ref.set({ ...original, roles }, { merge: false });
    try {
      const caps = await api(base, 'GET', '/api/v1/agent/v1/capabilities', partnerToken);
      assert.equal(caps.status, 200, caps.text);
      assert.deepEqual((caps.json.operations as Array<{ name: string }>).map(op => op.name), ['capabilities.read', 'reports.read', 'status.read']);
      const denied = await api(base, 'POST', '/api/v1/agent/v1/evidence', partnerToken, { ...evidenceBody, sourceRef: { externalId: `inv2-${tag}` } }, { 'Idempotency-Key': `ev-${tag}-viewer` });
      assert.equal(denied.status, 403, denied.text);
      assert.equal(denied.json.code, 'ROLE_REQUIRED');
    } finally {
      await ref.set(original, { merge: false });
    }
  });

  test('E10: owner hands evidence to a named accountant; original step is refused, one claim decides the projection and partner sees the result', async () => {
    type Bill = { evidenceId: string; vendorName: string; app: string; amountCents: number; currency: string; decision?: string };
    const deskOf = async (token: string) => (await api(base, 'GET', `/api/v1/workspaces/${ws}/accountant-desk`, token)).json as unknown as {
      handoffs: Array<{ id: string; forMe: boolean; otherPerson: string; sandboxId: string; bills: Bill[] }>; waiting: Bill[]; reviewers: Array<{ uid: string }>;
    };
    const before = await deskOf(ownerToken);
    const offered = before.waiting.find(bill => bill.evidenceId === evidenceId);
    assert.ok(offered?.app && offered.vendorName, 'the owner sees which bill of which app waits');
    assert.deepEqual([offered.amountCents, offered.currency], [evidenceBody.amountCents, evidenceBody.currency]);
    assert.deepEqual(before.reviewers.map(person => person.uid), [accountant], 'a viewer cannot be asked to decide');
    assert.deepEqual(await deskOf(viewerToken).then(({ handoffs, waiting, reviewers }) => [handoffs, waiting, reviewers]), [[], [], []], 'a viewer is told nothing');
    const created = await api(base, 'POST', `/api/v1/workspaces/${ws}/accountant-handoffs`, ownerToken, { accountantId: accountant, evidenceIds: [evidenceId], grantId, expiresInHours: 4 });
    assert.equal(created.status, 201, created.text);
    const handoff = created.json.handoff as { id: string; status: string; items: Array<{ evidenceId: string; projectionSandboxId: string; stepId: string; claim: unknown }> };
    assert.equal(handoff.status, 'active');
    assert.equal(handoff.items.length, 1);
    const item = handoff.items[0];
    assert.notEqual(item.projectionSandboxId, proposalSandboxId, 'projection is a separate sandbox');
    assert.equal(item.claim, null);

    const told = (await db.collection('notifications').where('workspaceId', '==', ws).where('uid', '==', accountant).get()).docs.map(doc => doc.data());
    assert.equal(told.filter(row => row.recordId === item.projectionSandboxId).length, 1, 'the accountant is told once, and the notice opens the copy');
    const [mine, theirs] = await Promise.all([deskOf(ownerToken), deskOf(accountantToken)]);
    assert.equal(mine.waiting.some(bill => bill.evidenceId === evidenceId), false);
    assert.deepEqual([mine, theirs].map(desk => desk.handoffs.map(row => [row.id, row.forMe, row.bills[0].decision])), [[[handoff.id, false, 'pending']], [[handoff.id, true, 'pending']]]);
    assert.equal(theirs.handoffs[0].sandboxId, item.projectionSandboxId);
    assert.deepEqual([theirs.waiting, theirs.reviewers], [[], []], 'only an owner hands over');

    // The original owner step cannot be decided while the handoff is active.
    const ownerPerson = { user: { uid: owner, email: `owner_${tag}@outsideassistant.test`, admin: false }, headers: {} } as unknown as Parameters<typeof reviewSandbox>[0];
    const originalReview = await api(base, 'GET', `/api/v1/workspaces/${ws}/sandboxes/${proposalSandboxId}`, ownerToken);
    const originalRevision = String(originalReview.json.revision);
    await assert.rejects(
      reviewSandbox(ownerPerson, { workspaceId: ws, sandboxId: proposalSandboxId }, { kind: 'accept', stepIds: [proposalStepId], revision: originalRevision }, db),
      (error: unknown) => (error as { code?: string }).code === 'HANDOFF_ACTIVE',
    );

    // Another member cannot claim it; the named accountant claims it once.
    const wrongClaim = await api(base, 'POST', `/api/v1/workspaces/${ws}/accountant-handoffs/${handoff.id}/items/${evidenceId}/claim`, viewerToken);
    assert.equal(wrongClaim.status, 403, wrongClaim.text);
    const claim = await api(base, 'POST', `/api/v1/workspaces/${ws}/accountant-handoffs/${handoff.id}/items/${evidenceId}/claim`, accountantToken);
    assert.equal(claim.status, 200, claim.text);
    assert.equal((claim.json.claim as { evidenceId: string }).evidenceId, evidenceId);
    const claimAgain = await api(base, 'POST', `/api/v1/workspaces/${ws}/accountant-handoffs/${handoff.id}/items/${evidenceId}/claim`, accountantToken);
    assert.equal(claimAgain.status, 200, claimAgain.text);
    assert.equal((claimAgain.json.claim as { claimId: string }).claimId, (claim.json.claim as { claimId: string }).claimId, 'one active claim per item');

    const projectionReview = await api(base, 'GET', `/api/v1/workspaces/${ws}/sandboxes/${item.projectionSandboxId}`, accountantToken);
    assert.equal(projectionReview.status, 200, projectionReview.text);
    const projectionRevision = String(projectionReview.json.revision);
    const accountantPerson = { user: { uid: accountant, email: `accountant_${tag}@outsideassistant.test`, admin: false }, headers: {} } as unknown as Parameters<typeof reviewSandbox>[0];
    // A review that changed underneath records nothing, so the item must stay open for the accountant.
    const stale = await reviewSandbox(accountantPerson, { workspaceId: ws, sandboxId: item.projectionSandboxId }, { kind: 'accept', stepIds: [item.stepId], revision: 'an-older-revision' }, db);
    assert.equal(stale.outcome, 'review-changed');
    const stillOpen = await api(base, 'GET', `/api/v1/workspaces/${ws}/accountant-handoffs`, accountantToken);
    const openItem = (stillOpen.json.handoffs as Array<{ id: string; items: Array<{ decisionStatus: string; claim: { state: string } | null }> }>).find(row => row.id === handoff.id)!.items[0];
    assert.equal(openItem.decisionStatus, 'pending', 'nothing was recorded, so it is not "applied"');
    assert.equal(openItem.claim?.state, 'active');
    const decided = await reviewSandbox(accountantPerson, { workspaceId: ws, sandboxId: item.projectionSandboxId }, { kind: 'accept', stepIds: [item.stepId], revision: projectionRevision }, db);
    assert.ok(decided.revision);

    const partnerStatus = await api(base, 'GET', `/api/v1/agent/v1/status/${evidenceId}`, partnerToken);
    assert.equal(partnerStatus.status, 200, partnerStatus.text);
    assert.equal(partnerStatus.json.kind, 'proposal');
    assert.equal(partnerStatus.json.status, 'accepted');
    const statusList = await api(base, 'GET', '/api/v1/agent/v1/status?limit=10', partnerToken);
    assert.equal(statusList.status, 200, statusList.text);
    const proposalItem = (statusList.json.items as Array<{ kind: string; status: string }>).find(row => row.kind === 'proposal');
    assert.equal(proposalItem?.status, 'accepted');

    const afterDecision = await api(base, 'GET', `/api/v1/workspaces/${ws}/accountant-handoffs`, ownerToken);
    const listed = (afterDecision.json.handoffs as Array<{ id: string; items: Array<{ evidenceId: string; decisionStatus: string }> }>).find(row => row.id === handoff.id)!;
    assert.equal(listed.items.find(row => row.evidenceId === evidenceId)?.decisionStatus, 'applied');
    assert.equal((await deskOf(ownerToken)).handoffs[0].bills[0].decision, 'applied');
  });

  test('E10 revocation: owner revoke and grant revoke both stop handoff access', async () => {
    const revoke = await api(base, 'DELETE', `/api/v1/workspaces/${ws}/accountant-handoffs/ho_missing`, ownerToken);
    assert.equal(revoke.status, 404, revoke.text);
    // A second evidence/proposal can still be handed off, then revoked before any decision.
    const submitted = await api(base, 'POST', '/api/v1/agent/v1/evidence', partnerToken, {
      ...evidenceBody, sourceRef: { externalId: `inv-rev-${tag}` }, invoiceNumber: `2002-${tag}`,
    }, { 'Idempotency-Key': `ev-${tag}-rev` });
    assert.equal(submitted.status, 201, submitted.text);
    const secondEvidenceId = String(submitted.json.evidenceId);
    const proposed = await api(base, 'POST', '/api/v1/agent/v1/proposals/bill', partnerToken, { evidenceId: secondEvidenceId, accountId: `${ws}_exp` }, { 'Idempotency-Key': `bill-${tag}-rev` });
    assert.equal(proposed.status, 201, proposed.text);
    const handoffRes = await api(base, 'POST', `/api/v1/workspaces/${ws}/accountant-handoffs`, ownerToken, { accountantId: accountant, evidenceIds: [secondEvidenceId] });
    assert.equal(handoffRes.status, 201, handoffRes.text);
    const handoffId = String((handoffRes.json.handoff as { id: string }).id);
    const claimed = await api(base, 'POST', `/api/v1/workspaces/${ws}/accountant-handoffs/${handoffId}/items/${secondEvidenceId}/claim`, accountantToken);
    assert.equal(claimed.status, 200, claimed.text);
    const revoked = await api(base, 'DELETE', `/api/v1/workspaces/${ws}/accountant-handoffs/${handoffId}`, ownerToken);
    assert.equal(revoked.status, 200, revoked.text);
    assert.equal((revoked.json.handoff as { status: string }).status, 'revoked');
    const claimAfter = await api(base, 'POST', `/api/v1/workspaces/${ws}/accountant-handoffs/${handoffId}/items/${secondEvidenceId}/claim`, accountantToken);
    assert.ok(claimAfter.status === 409 || claimAfter.status === 404, claimAfter.text);

    // The bill is back with the person as one open draft; the accountant's copy can never be accepted.
    const openCopies = async (uid: string) => (await db.pool.query<{ sandbox: string; step: string }>(`select s.id as sandbox, t.id as step from sandbox.sandboxes s join sandbox."sandboxSteps" t on t.sandbox_id = s.id
      where s.workspace_id = $1 and s.person_id = $2 and t.state not in ('accepted', 'rejected', 'undone') and t.input::text like $3`, [ws, uid, `%${secondEvidenceId}%`])).rows;
    const person = (uid: string) => ({ user: { uid, admin: false }, headers: {} }) as unknown as Parameters<typeof reviewSandbox>[0];
    assert.equal((await openCopies(owner)).length, 1);
    assert.equal((await openCopies(accountant)).length, 0);
    const mine = (await openCopies(owner))[0];
    const desk = (await api(base, 'GET', `/api/v1/workspaces/${ws}/accountant-desk`, ownerToken)).json as unknown as { handoffs: Array<{ id: string }>; waiting: Array<{ evidenceId: string }> };
    assert.ok(desk.waiting.some(bill => bill.evidenceId === secondEvidenceId), 'taken back, it can be handed over again');
    assert.equal(desk.handoffs.some(row => row.id === handoffId), false);
    const status = await api(base, 'GET', `/api/v1/agent/v1/status/${secondEvidenceId}`, partnerToken);
    assert.equal(status.json.status, 'awaiting_person_review');
    assert.equal(status.json.sandboxId, mine.sandbox);

    // Handed over again, it runs out: the daily job brings it back once, however often it runs.
    const again = await api(base, 'POST', `/api/v1/workspaces/${ws}/accountant-handoffs`, ownerToken, { accountantId: accountant, evidenceIds: [secondEvidenceId], expiresInHours: 1 });
    assert.equal(again.status, 201, again.text);
    const copy = (await openCopies(accountant))[0];
    assert.equal((await openCopies(owner)).length, 0);
    const later = Date.now() + 2 * 3_600_000;
    await Promise.all([returnEndedHandoffs(db, later), returnEndedHandoffs(db, later)]);
    await returnEndedHandoffs(db, later);
    assert.equal((await openCopies(owner)).length, 1);
    assert.equal((await openCopies(accountant)).length, 0);
    // Neither of the accountant's two old copies can be accepted, whatever became of their drafts.
    const { prepareHandoffAction } = await import('../server/services/agentHandoff');
    const firstCopy = (handoffRes.json.handoff as { items: Array<{ projectionSandboxId: string; stepId: string }> }).items[0];
    for (const [sandbox, step, code] of [[firstCopy.projectionSandboxId, firstCopy.stepId, 'HANDOFF_NOT_FOUND'], [copy.sandbox, copy.step, 'HANDOFF_EXPIRED']]) {
      await assert.rejects(prepareHandoffAction(db, ws, sandbox, { uid: accountant }, { kind: 'accept', stepIds: [step], revision: 'x' }, later), (error: unknown) => (error as { code?: string }).code === code);
    }
    // While a hand-over is being filled, nothing in the accountant's draft can be accepted.
    const evidenceRef = db.collection('agentEvidence').doc(secondEvidenceId);
    const whole = (await evidenceRef.get()).data() as Record<string, unknown>;
    assert.deepEqual(whole.preparingIn, []);
    await evidenceRef.set({ ...whole, preparingIn: ['draft-being-filled'] }, { merge: false });
    await assert.rejects(prepareHandoffAction(db, ws, 'draft-being-filled', { uid: accountant }, { kind: 'accept', stepIds: ['s'], revision: 'x' }), (error: unknown) => (error as { code?: string }).code === 'HANDOFF_ACTIVE');
    await evidenceRef.set(whole, { merge: false });

    // And the person can record it themselves.
    const back = (await openCopies(owner))[0];
    const { revision } = await reviewSandbox(person(owner), { workspaceId: ws, sandboxId: back.sandbox }, { kind: 'review' }, db);
    const accepted = await reviewSandbox(person(owner), { workspaceId: ws, sandboxId: back.sandbox }, { kind: 'accept', stepIds: [back.step], revision }, db);
    assert.equal(accepted.steps.find(step => step.id === back.step)?.state, 'accepted', JSON.stringify(accepted));
    assert.equal((await api(base, 'GET', `/api/v1/agent/v1/status/${secondEvidenceId}`, partnerToken)).json.status, 'accepted');
  });
  test('E10: two hand-overs at once leave one review copy, and the accountant decides it without a step before', async () => {
    const submitted = await api(base, 'POST', '/api/v1/agent/v1/evidence', partnerToken, {
      ...evidenceBody, sourceRef: { externalId: `inv-two-${tag}` }, invoiceNumber: `3003-${tag}`,
    }, { 'Idempotency-Key': `ev-${tag}-two` });
    assert.equal(submitted.status, 201, submitted.text);
    const id = String(submitted.json.evidenceId);
    const proposed = await api(base, 'POST', '/api/v1/agent/v1/proposals/bill', partnerToken, { evidenceId: id, accountId: `${ws}_exp` }, { 'Idempotency-Key': `bill-${tag}-two` });
    assert.equal(proposed.status, 201, proposed.text);
    const both = await Promise.all([1, 2].map(() => api(base, 'POST', `/api/v1/workspaces/${ws}/accountant-handoffs`, ownerToken, { accountantId: accountant, evidenceIds: [id] })));
    assert.equal(both.filter(result => result.status === 201).length, 1, both.map(result => result.text).join('\n'));
    const open = await db.pool.query(`select s.id from sandbox.sandboxes s join sandbox."sandboxSteps" t on t.sandbox_id = s.id
      where s.workspace_id = $1 and s.person_id = $2 and t.state not in ('accepted', 'rejected', 'undone') and t.input::text like $3`, [ws, accountant, `%${id}%`]);
    assert.equal(open.rowCount, 1, 'the losing copy is closed');

    const handoff = both.find(result => result.status === 201)!.json.handoff as { items: Array<{ projectionSandboxId: string }> };
    const accountantPerson = { user: { uid: accountant, email: `accountant_${tag}@outsideassistant.test`, admin: false }, headers: {} } as unknown as Parameters<typeof reviewSandbox>[0];
    const scope = { workspaceId: ws, sandboxId: handoff.items[0].projectionSandboxId };
    const { revision } = await reviewSandbox(accountantPerson, scope, { kind: 'review' }, db);
    const saved = async () => (await db.collection('agentEvidence').doc(id).get()).data() as { retainUntil: string; decisionClaim?: unknown; handoff: Record<string, unknown> & { decision?: { byUid: string; outcome: string } } };
    // Another tab is saving an answer at this moment: only that one counts.
    const ref = db.collection('agentEvidence').doc(id);
    const waiting = await saved();
    await ref.set({ ...waiting, decisionClaim: { id: 'claim_other_tab', handoffId: waiting.handoff.id, evidenceId: id, claimantId: accountant, at: '', state: 'applying', expiresAt: new Date(Date.now() + 60_000).toISOString() } }, { merge: false });
    await assert.rejects(reviewSandbox(accountantPerson, scope, { kind: 'reject', revision }, db), (error: unknown) => (error as { code?: string }).code === 'HANDOFF_CLAIM_REQUIRED');
    await ref.set({ ...waiting, decisionClaim: null }, { merge: false });
    // The review page sends only this: pressing Reject is the claim, and it is saved as the accountant's decision.
    await reviewSandbox(accountantPerson, scope, { kind: 'reject', revision }, db);
    const after = await saved();
    assert.deepEqual([after.handoff.decision?.byUid, after.handoff.decision?.outcome, after.decisionClaim], [accountant, 'rejected', null]);
    assert.equal((await openDrafts(accountant, id)).length, 0);
  });

  test('E10: evidence near the end of its keeping time is kept while it is handed over', async () => {
    const id = await proposedBill('old', '3503');
    const ref = db.collection('agentEvidence').doc(id);
    await ref.update({ retainUntil: new Date(Date.now() + 3_600_000).toISOString() });
    const created = await api(base, 'POST', `/api/v1/workspaces/${ws}/accountant-handoffs`, ownerToken, { accountantId: accountant, evidenceIds: [id] });
    assert.equal(created.status, 201, created.text);
    const kept = (await ref.get()).data() as { retainUntil: string };
    assert.ok(Date.parse(kept.retainUntil) > Date.now() + 13 * 86_400_000, 'longer than the copy can stay open');
    const { items: [item] } = created.json.handoff as { items: Array<{ projectionSandboxId: string; stepId: string }> };
    const scope = { workspaceId: ws, sandboxId: item.projectionSandboxId };
    const { revision } = await reviewSandbox(as(accountant), scope, { kind: 'review' }, db);
    await reviewSandbox(as(accountant), scope, { kind: 'accept', stepIds: [item.stepId], revision }, db);
    assert.equal((await api(base, 'GET', `/api/v1/agent/v1/status/${id}`, partnerToken)).json.status, 'accepted');
  });

  const proposedBill = async (name: string, number: string): Promise<string> => {
    const submitted = await api(base, 'POST', '/api/v1/agent/v1/evidence', partnerToken, {
      ...evidenceBody, sourceRef: { externalId: `inv-${name}-${tag}` }, invoiceNumber: `${number}-${tag}`,
    }, { 'Idempotency-Key': `ev-${tag}-${name}` });
    assert.equal(submitted.status, 201, submitted.text);
    const id = String(submitted.json.evidenceId);
    const proposed = await api(base, 'POST', '/api/v1/agent/v1/proposals/bill', partnerToken, { evidenceId: id, accountId: `${ws}_exp` }, { 'Idempotency-Key': `bill-${tag}-${name}` });
    assert.equal(proposed.status, 201, proposed.text);
    return id;
  };
  const as = (uid: string) => ({ user: { uid, admin: false }, headers: {} }) as unknown as Parameters<typeof reviewSandbox>[0];
  const openDrafts = async (uid: string, id: string) => (await db.pool.query<{ sandbox: string; step: string }>(`select s.id as sandbox, t.id as step from sandbox.sandboxes s join sandbox."sandboxSteps" t on t.sandbox_id = s.id
    where s.workspace_id = $1 and s.person_id = $2 and t.state not in ('accepted', 'rejected', 'undone') and t.input::text like $3`, [ws, uid, `%${id}%`])).rows;
  /** Runs `work` while the first database transaction after `when` turns true fails, as if the server stopped there. */
  const failingOnce = async <T>(when: () => Promise<boolean>, work: () => Promise<T>): Promise<T> => {
    const real = db.runTransaction;
    let failed = false;
    (db as { runTransaction: unknown }).runTransaction = async (...args: unknown[]) => {
      if (!failed && await when()) { failed = true; throw new Error('the server stopped here'); }
      return (real as (...all: unknown[]) => Promise<unknown>).apply(db, args);
    };
    try { return await work(); } finally { (db as { runTransaction: unknown }).runTransaction = real; assert.ok(failed, 'the failure was reached'); }
  };

  test('E10: a rejection whose note was lost stays the accountant\'s decision', async () => {
    const id = await proposedBill('lost', '4004');
    const created = await api(base, 'POST', `/api/v1/workspaces/${ws}/accountant-handoffs`, ownerToken, { accountantId: accountant, evidenceIds: [id], expiresInHours: 1 });
    assert.equal(created.status, 201, created.text);
    const { id: handoffId, items: [item] } = created.json.handoff as { id: string; items: Array<{ projectionSandboxId: string; stepId: string }> };
    const claimPath = `/api/v1/workspaces/${ws}/accountant-handoffs/${handoffId}/items/${id}/claim`;
    assert.equal((await api(base, 'POST', claimPath, accountantToken)).status, 200);
    const scope = { workspaceId: ws, sandboxId: item.projectionSandboxId };
    const { revision } = await reviewSandbox(as(accountant), scope, { kind: 'review' }, db);
    const stepRejected = async () => (await db.pool.query(`select 1 from sandbox."sandboxSteps" where id = $1 and state = 'rejected'`, [item.stepId])).rowCount === 1;
    await assert.rejects(failingOnce(stepRejected, () => reviewSandbox(as(accountant), scope, { kind: 'reject', stepIds: [item.stepId], revision }, db)), /stopped here/);

    const later = Date.now() + 2 * 3_600_000;
    await returnEndedHandoffs(db, later);
    assert.equal((await openDrafts(owner, id)).length, 0, 'a rejected bill is not offered again');
    const saved = (await db.collection('agentEvidence').doc(id).get()).data() as { handoff: { status: string; decision?: { outcome: string } } };
    assert.equal(saved.handoff.decision?.outcome, 'rejected');
    assert.equal((await api(base, 'GET', `/api/v1/agent/v1/status/${id}`, partnerToken)).json.status, 'rejected');
    assert.equal((await api(base, 'POST', claimPath, accountantToken)).status, 409);
  });

  test('E10: an ended copy the accountant only cleared away still gives the bill back', async () => {
    const id = await proposedBill('cleared', '5005');
    const created = await api(base, 'POST', `/api/v1/workspaces/${ws}/accountant-handoffs`, ownerToken, { accountantId: accountant, evidenceIds: [id], expiresInHours: 1 });
    assert.equal(created.status, 201, created.text);
    const [item] = (created.json.handoff as { items: Array<{ projectionSandboxId: string; stepId: string }> }).items;
    const ref = db.collection('agentEvidence').doc(id);
    const row = (await ref.get()).data() as { handoff: Record<string, unknown> };
    await ref.set({ ...row, handoff: { ...row.handoff, expiresAt: new Date(Date.now() - 1000).toISOString() } }, { merge: false });
    const scope = { workspaceId: ws, sandboxId: item.projectionSandboxId };
    const { revision } = await reviewSandbox(as(accountant), scope, { kind: 'review' }, db);
    await reviewSandbox(as(accountant), scope, { kind: 'reject', stepIds: [item.stepId], revision }, db);
    await returnEndedHandoffs(db);
    assert.equal((await openDrafts(owner, id)).length, 1);
  });

  test('E10: a hand-over that fails half way gives every bill back, and never one that was recorded', async () => {
    const ids = [await proposedBill('half-a', '6006'), await proposedBill('half-b', '7007')];
    const handOver = () => api(base, 'POST', `/api/v1/workspaces/${ws}/accountant-handoffs`, ownerToken, { accountantId: accountant, evidenceIds: ids });
    const before = (await Promise.all(ids.map(id => openDrafts(owner, id)))).map(rows => rows[0]);
    const firstClosed = async () => ((await db.pool.query(`select 1 from sandbox."sandboxSteps" where id = any($1) and state = 'rejected'`, [before.map(row => row.step)])).rowCount ?? 0) > 0;
    const failed = await failingOnce(firstClosed, handOver);
    assert.ok(failed.status >= 400, failed.text);
    for (const id of ids) {
      assert.equal((await openDrafts(owner, id)).length, 1, 'the person can still decide it');
      assert.equal((await openDrafts(accountant, id)).length, 0);
    }
    const again = await handOver();
    assert.equal(again.status, 201, again.text);
    const { id: handoffId } = again.json.handoff as { id: string };
    assert.equal((await api(base, 'DELETE', `/api/v1/workspaces/${ws}/accountant-handoffs/${handoffId}`, ownerToken)).status, 200);

    // The person records the second bill in the moment between saving the hand-over and closing their draft.
    const mine = (await openDrafts(owner, ids[1]))[0];
    const real = db.runTransaction;
    let recorded = false;
    (db as { runTransaction: unknown }).runTransaction = async (...args: unknown[]) => {
      const answer = await (real as (...all: unknown[]) => Promise<unknown>).apply(db, args);
      const row = recorded ? undefined : (await db.collection('agentEvidence').doc(ids[1]).get()).data() as { handoff?: { status: string } };
      if (row?.handoff?.status === 'active') {
        recorded = true;
        await db.pool.query(`update sandbox."sandboxSteps" set state = 'accepted' where id = $1`, [mine.step]);
      }
      return answer;
    };
    let race: ApiResult;
    try { race = await handOver(); } finally { (db as { runTransaction: unknown }).runTransaction = real; }
    assert.ok(recorded);
    assert.equal(race.status, 409, race.text);
    assert.equal((await openDrafts(owner, ids[0])).length, 1);
    assert.equal((await openDrafts(owner, ids[1])).length, 0, 'a recorded bill is not offered a second time');
    for (const id of ids) assert.equal((await openDrafts(accountant, id)).length, 0);
  });
});
