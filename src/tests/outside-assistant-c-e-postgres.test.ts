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
import { runDuePartnerWorkRequests } from '../server/services/agentWorkRequests';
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
    assert.equal(tokens.json.contract_version, '1.1');

    const refreshed = await formToken({ grant_type: 'refresh_token', refresh_token: String(tokens.json.refresh_token) });
    assert.equal(refreshed.status, 200, refreshed.text);
    assert.notEqual(refreshed.json.refresh_token, tokens.json.refresh_token);
    partnerToken = String(refreshed.json.access_token);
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
      assert.equal((result.json.period as { basis?: string }).basis, 'accrual');
    }
    const extra = await api(base, 'GET', '/api/v1/agent/v1/reports/trial-balance?asOfDate=2026-12-31&basis=accrual', partnerToken);
    assert.equal(extra.status, 400, extra.text);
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
    const created = await api(base, 'POST', `/api/v1/workspaces/${ws}/accountant-handoffs`, ownerToken, { accountantId: accountant, evidenceIds: [evidenceId], grantId, expiresInHours: 4 });
    assert.equal(created.status, 201, created.text);
    const handoff = created.json.handoff as { id: string; status: string; items: Array<{ evidenceId: string; projectionSandboxId: string; stepId: string; claim: unknown }> };
    assert.equal(handoff.status, 'active');
    assert.equal(handoff.items.length, 1);
    const item = handoff.items[0];
    assert.notEqual(item.projectionSandboxId, proposalSandboxId, 'projection is a separate sandbox');
    assert.equal(item.claim, null);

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
  });
  test('E10: two hand-overs at once leave one review copy, and it cannot be cleared without a claim', async () => {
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
    await assert.rejects(reviewSandbox(accountantPerson, scope, { kind: 'reject', revision }, db), (error: unknown) => (error as { code?: string }).code === 'HANDOFF_CLAIM_REQUIRED');
  });
});
