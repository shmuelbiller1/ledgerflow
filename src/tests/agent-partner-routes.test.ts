/**
 * Section E (#1470) exit tests: an outside client reads a permitted number, submits evidence and
 * gets a review link; acceptance is impossible with its credentials; owner revocation stops
 * existing tokens, cached answers, jobs/status links; the existing accounting client keeps working.
 * Runs only when LF_TEST_DATABASE_URL is set (CI provides it).
 */
import { after, before, describe, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { Server } from 'node:http';
import {
  insertUser, makeAccount, makeApiKey, makeWorkspace, mintJwt, restoreEnv, saveEnv, setTestEnv, startServer,
  type CreateApp, type Db,
} from './helpers/secHarness';
import { assertAgentGrantUsable, type AgentRequest } from '../server/auth/agentGrant';
import { issueAssistantToken } from '../server/auth/assistantToken';
import { encodeAgentCursor } from '../server/services/agentPartner';
import { reviewSandbox } from '../server/commands/sandboxReview';
import { partnerApi as api, partnerErrorCode as errorCode, partnerPkce as pkce, type PartnerApiResult as ApiResult } from './helpers/partnerApi';

const hasDb = Boolean(process.env.LF_TEST_DATABASE_URL);
const ALL_OPERATIONS = ['capabilities.read', 'reports.read', 'evidence.submit', 'bills.propose', 'work.request', 'status.read'];

describe('Section E: one external assistant', { skip: !hasDb && 'needs LF_TEST_DATABASE_URL' }, () => {
  const tag = crypto.randomBytes(4).toString('hex');
  const ws = `ws_se_${tag}`;
  const owner = crypto.randomUUID();
  const viewer = crypto.randomUUID();
  const outsider = crypto.randomUUID();
  let server: Server | undefined;
  let createApp: CreateApp | undefined;
  let savedEnv: Record<string, string | undefined> = {};
  let db: Db;
  let base = '';
  let ownerToken = '';
  let viewerToken = '';
  let outsiderToken = '';
  let partnerToken = '';
  let refreshToken = '';
  let grantId = '';
  let sandboxId = '';
  let stepId = '';
  let evidenceId = '';
  const reportPath = `/api/v1/agent/v1/reports/profit-and-loss?startDate=2026-01-01&endDate=2026-12-31`;
  const evidenceBody = {
    source: 'partner-upload',
    sourceRef: { externalId: 'inv-1001', version: '1', contentHash: crypto.createHash('sha256').update('document-1001').digest('hex') },
    vendorName: 'Northwind Supplies', invoiceNumber: '1001', date: '2026-03-15', dueDate: '2026-04-15',
    amountCents: 12500, currency: 'USD', memo: 'Office supplies',
  };

  before(async () => {
    // Keep the daily budgets and waiting notices on one UTC day, even when this file runs across midnight.
    mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-20T12:00:00Z') });
    savedEnv = saveEnv();
    const savedRate = process.env.LF_AGENT_RATE_LIMIT_PER_MIN;
    const savedPoolMax = process.env.PG_POOL_MAX;
    setTestEnv('sectione');
    process.env.PG_POOL_MAX = '5';
    process.env.SESSION_SECRET = 'test-section-e-session-secret-000000000000001';
    process.env.LF_AGENT_RATE_LIMIT_PER_MIN = '1000';
    savedEnv = { ...savedEnv, LF_AGENT_RATE_LIMIT_PER_MIN: savedRate };
    if (savedPoolMax !== undefined) savedEnv.PG_POOL_MAX = savedPoolMax;
    const { getDb } = await import('../server/db/firestore');
    const appModule = await import('../../server');
    db = getDb();
    for (const [uid, local] of [[owner, 'owner'], [viewer, 'viewer'], [outsider, 'outsider']] as const) {
      await insertUser(db, uid, `${local}_${tag}@sectione.test`);
    }
    await makeWorkspace(db, ws, 'Section E Books', owner, { [owner]: 'owner', [viewer]: 'viewer' });
    await makeAccount(db, `${ws}_rev`, ws, '4000', 'Services Income', 'revenue', 'Income');
    await makeAccount(db, `${ws}_exp`, ws, '6000', 'Operating Expense', 'expense', 'Expense');
    await makeAccount(db, `${ws}_other`, ws, '6100', 'Repairs', 'expense', 'Expense');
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
    ownerToken = await mintJwt(owner, `owner_${tag}@sectione.test`);
    viewerToken = await mintJwt(viewer, `viewer_${tag}@sectione.test`);
    outsiderToken = await mintJwt(outsider, `outsider_${tag}@sectione.test`);
    createApp = appModule.createApp;
    ({ server } = await startServer(createApp));
    base = `http://127.0.0.1:${(server!.address() as { port: number }).port}`;
  });

  after(async () => {
    mock.timers.reset();
    if (server) await new Promise<void>(resolve => server!.close(() => resolve()));
    if (savedEnv.PG_POOL_MAX === undefined) delete process.env.PG_POOL_MAX;
    restoreEnv(savedEnv);
    if (!db) return;
    for (const table of ['agentEvidence', 'agentGrants', 'agentClients', 'chartAccounts', 'transactions', 'auditLogs', 'workspaces']) {
      await db.pool.query(`delete from public."${table}" where workspace_id = $1 or id = $1`, [ws]).catch(() => {});
    }
    await db.terminate().catch(() => {});
  });

  async function consent(clientId: string, options: { operations?: string[] | null; budget?: Record<string, number>; purpose?: string } = {}, token = ownerToken) {
    const { verifier, challenge } = pkce();
    const body: Record<string, unknown> = {
      clientId, clientName: `${clientId} app`, clientVersion: '1.0.0', purpose: options.purpose ?? 'Accounts payable assistant',
      fields: ['totals'], sources: ['partner-upload'], expiresInDays: 30,
      codeChallenge: challenge, codeChallengeMethod: 'S256',
      ...(options.budget ? { budget: options.budget } : {}),
    };
    if (options.operations !== null) body.operations = options.operations ?? ALL_OPERATIONS;
    const res = await api(base, 'POST', `/api/v1/workspaces/${ws}/connected-apps`, token, body);
    return { res, verifier };
  }

  // External apps call the token endpoint without a browser CSRF header or cookie.
  async function tokenRequest(payload: unknown): Promise<ApiResult> {
    const response = await fetch(`${base}/api/v1/agent/v1/oauth/token`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
    });
    const text = await response.text();
    let json: unknown = {};
    try { json = text ? JSON.parse(text) : {}; } catch { /* keep the refusal */ }
    return { status: response.status, headers: response.headers, text, json: (json && typeof json === 'object' ? json : {}) as Record<string, unknown> };
  }

  async function exchange(grant: string, code: string, verifier: string, clientId = 'partner-sample') {
    return tokenRequest({ grant_type: 'authorization_code', grant_id: grant, client_id: clientId, code, code_verifier: verifier });
  }

  /** Fresh app means a fresh per-IP limiter; prior refusal tests must not leak their 4xx count into the next case. */
  async function restartServer(): Promise<void> {
    if (server) await new Promise<void>(resolve => server!.close(() => resolve()));
    ({ server } = await startServer(createApp!));
    base = `http://127.0.0.1:${(server!.address() as { port: number }).port}`;
  }

  test('owner consent creates an explicit grant and PKCE exchange issues a short-lived partner token', async () => {
    const { res, verifier } = await consent('partner-sample');
    assert.equal(res.status, 201, res.text);
    const body = res.json as { grant: Record<string, unknown>; authorizationCode: string; tokenEndpoint: string; mcpEndpoint: string };
    grantId = String(body.grant.id);
    assert.equal(body.grant.status, 'active');
    assert.deepEqual(body.grant.operations, ALL_OPERATIONS);
    assert.deepEqual(body.grant.sources, ['partner-upload']);
    assert.deepEqual(body.grant.fields, ['totals']);
    assert.equal(body.grant.oauthFlow, 'authorization_code_pkce');
    assert.equal(JSON.stringify(body.grant).includes('codeHash'), false);
    assert.equal(JSON.stringify(body.grant).includes(body.authorizationCode), false);
    assert.equal(body.tokenEndpoint, '/api/v1/agent/v1/oauth/token');
    assert.equal(body.mcpEndpoint, '/api/v1/agent/v1/mcp');

    // A wrong verifier is refused without burning the one-time code; the right one succeeds.
    const wrong = await exchange(grantId, body.authorizationCode, `${verifier}-wrong`);
    assert.equal(wrong.status, 400, wrong.text);
    assert.equal(errorCode(wrong), 'INVALID_CODE_VERIFIER');
    const tokens = await exchange(grantId, body.authorizationCode, verifier);
    assert.equal(tokens.status, 200, tokens.text);
    const tokenBody = tokens.json as { token_type: string; access_token: string; expires_in: number; refresh_token: string; scope: string; contract_version: string };
    assert.equal(tokenBody.token_type, 'Bearer');
    assert.ok(tokenBody.access_token.startsWith('lfp_'));
    assert.equal(tokenBody.expires_in, 900);
    assert.ok(tokenBody.refresh_token.length >= 32);
    assert.equal(tokenBody.contract_version, '1.3');
    assert.equal(tokenBody.scope, ALL_OPERATIONS.join(' '));
    partnerToken = tokenBody.access_token;
    refreshToken = tokenBody.refresh_token;

    // The code is one-time.
    const replay = await exchange(grantId, body.authorizationCode, verifier);
    assert.equal(replay.status, 400, replay.text);
    assert.equal(errorCode(replay), 'INVALID_GRANT');

    // Refresh rotates and keeps working before revocation.
    const refreshed = await tokenRequest({
      grant_type: 'refresh_token', grant_id: grantId, client_id: 'partner-sample', refresh_token: refreshToken,
    });
    assert.equal(refreshed.status, 200, refreshed.text);
    const rotated = refreshed.json as { access_token: string; refresh_token: string };
    assert.ok(rotated.access_token.startsWith('lfp_'));
    assert.notEqual(rotated.refresh_token, refreshToken);
    partnerToken = rotated.access_token;
    refreshToken = rotated.refresh_token;
  });

  test('wrong credential types are denied in every direction', async () => {
    const apiKey = await makeApiKey(db, `lf_id_${ws}_abc123`, ws, owner, ['read:transactions']);
    const assistantToken = issueAssistantToken({ sandboxId: crypto.randomUUID(), personId: owner, workspaceId: ws, role: 'owner' }).token;

    const partnerOnPerson = await api(base, 'GET', `/api/v1/workspaces/${ws}/connected-apps`, partnerToken);
    assert.equal(partnerOnPerson.status, 401, 'partner token is refused by person settings');
    const partnerOnWorkspace = await api(base, 'GET', '/api/v1/workspaces', partnerToken);
    assert.equal(partnerOnWorkspace.status, 401, 'partner token is refused by apiAuthenticate');
    const partnerOnSandbox = await api(base, 'GET', `/api/v1/workspaces/${ws}/sandboxes`, partnerToken);
    assert.equal(partnerOnSandbox.status, 401, 'partner token is refused by person sandbox routes');
    const partnerOnAssistant = await api(base, 'GET', '/api/v1/sandboxes/not-a-sandbox', partnerToken);
    assert.equal(partnerOnAssistant.status, 401, 'partner token is refused by assistant routes');
    const partnerOnReport = await api(base, 'GET', `/api/v1/reports/profit-and-loss?workspaceId=${ws}`, partnerToken);
    assert.equal(partnerOnReport.status, 401, 'partner token is refused by the existing accounting report API');

    for (const [label, token] of [['person JWT', ownerToken], ['API key', apiKey], ['assistant token', assistantToken]] as const) {
      const attempt = await api(base, 'GET', '/api/v1/agent/v1/capabilities', token);
      assert.equal(attempt.status, 401, `${label} is refused by the partner surface`);
      assert.equal(errorCode(attempt), 'AGENT_CREDENTIAL_REQUIRED', label);
    }
    const anonymous = await api(base, 'GET', '/api/v1/agent/v1/capabilities');
    assert.equal(anonymous.status, 401);
    assert.equal(errorCode(anonymous), 'AGENT_CREDENTIAL_REQUIRED');
    const apiKeyAnonymous = await api(base, 'GET', '/api/v1/agent/v1/capabilities', undefined, undefined, { 'X-API-Key': apiKey });
    assert.equal(apiKeyAnonymous.status, 401);
  });

  test('capabilities, correlation ID, version negotiation and the permitted report number', async () => {
    const caps = await api(base, 'GET', '/api/v1/agent/v1/capabilities', partnerToken, undefined, {
      'X-Correlation-Id': 'corr-exit-1', 'X-Agent-Contract-Version': '1.0',
    });
    assert.equal(caps.status, 200, caps.text);
    assert.equal(caps.headers.get('x-correlation-id'), 'corr-exit-1');
    assert.equal(caps.headers.get('x-agent-contract-version'), '1.3');
    assert.equal(caps.headers.get('cache-control'), 'private, no-store');
    const capBody = caps.json as {
      contractVersion: string; correlationId: string; workspace: { id: string; currency: string };
      operations: Array<{ name: string }>; reports: Array<{ name: string; fields: string[] }>;
      grant: { id: string; operations: string[]; fields: string[]; budget: { requestsPerDay: number } };
      prohibited: string[]; mcp: { endpoint: string };
    };
    assert.equal(capBody.contractVersion, '1.3');
    assert.equal(capBody.correlationId, 'corr-exit-1');
    assert.equal(capBody.workspace.id, ws);
    assert.equal(capBody.workspace.currency, 'USD');
    assert.deepEqual(capBody.operations.map(operation => operation.name), ALL_OPERATIONS);
    assert.deepEqual(capBody.reports.map(report => report.name), ['profit-and-loss', 'balance-sheet', 'trial-balance', 'cash-flow']);
    assert.deepEqual(capBody.reports[0].fields, ['totals', 'income', 'expense', 'cogs', 'netIncome']);
    assert.equal(capBody.grant.budget.requestsPerDay, 500);
    assert.ok(capBody.prohibited.includes('accept'));
    assert.equal(capBody.mcp.endpoint, '/api/v1/agent/v1/mcp');
    assert.match(caps.headers.get('x-correlation-id') || '', /corr-exit-1/);
    assert.doesNotMatch(caps.text, /providerCostCents|costCents|"markup"/, 'a connected app never sees AI cost fields');
    assert.equal((await api(base, 'GET', `/api/v1/workspaces/${ws}/usage`, partnerToken)).status, 401, 'a connected app cannot read the customer usage answer');
    assert.equal((await api(base, 'GET', '/api/v1/admin/ai-costs?month=2026-11', partnerToken)).status, 401, 'a connected app cannot read the admin cost page');

    const generatedCorrelation = await api(base, 'GET', '/api/v1/agent/v1/capabilities', partnerToken);
    assert.equal(generatedCorrelation.status, 200);
    assert.ok((generatedCorrelation.headers.get('x-correlation-id') || '').length >= 8);

    const badVersion = await api(base, 'GET', '/api/v1/agent/v1/capabilities', partnerToken, undefined, { 'X-Agent-Contract-Version': '9.9' });
    assert.equal(badVersion.status, 400, badVersion.text);
    assert.equal(errorCode(badVersion), 'UNSUPPORTED_VERSION');
    assert.ok((badVersion.json as { correlationId?: string }).correlationId);

    const report = await api(base, 'GET', reportPath, partnerToken);
    assert.equal(report.status, 200, report.text);
    const reportBody = report.json as {
      status: string; cached: boolean; currency: string;
      totals: { income: number; expense: number; netIncome: number };
      fields: string[];
    };
    assert.equal(reportBody.status, 'success');
    assert.equal(reportBody.cached, false);
    assert.equal(reportBody.currency, 'USD');
    assert.deepEqual(reportBody.fields, ['totals']);
    assert.equal(reportBody.totals.income, 100000);
    assert.equal(reportBody.totals.expense, 40000);
    assert.equal(reportBody.totals.netIncome, 60000);
    assert.equal((report.json as { books?: string }).books, 'posted', 'C04: an outside app is told the figures are the saved books, never a draft');
    assert.equal((reportBody as unknown as { income?: unknown }).income, undefined, 'ungranted report fields are not returned');

    const cached = await api(base, 'GET', reportPath, partnerToken);
    assert.equal(cached.status, 200, cached.text);
    assert.equal((cached.json as { cached: boolean }).cached, true, 'second read is the cached answer');
    assert.equal((cached.json as { totals: { netIncome: number } }).totals.netIncome, 60000);

    const otherReport = await api(base, 'GET', '/api/v1/agent/v1/reports/balance-sheet', partnerToken);
    assert.equal(otherReport.status, 200, otherReport.text);
    assert.equal((otherReport.json as { report: string }).report, 'balance-sheet');
    const unknownReport = await api(base, 'GET', '/api/v1/agent/v1/reports/trial-balance-extra', partnerToken);
    assert.equal(unknownReport.status, 404, unknownReport.text);
    const extraParam = await api(base, 'GET', `${reportPath}&labels=region:north`, partnerToken);
    assert.equal(extraParam.status, 400, extraParam.text);
    assert.equal(errorCode(extraParam), 'INVALID_INPUT');
    const repeatedParam = await api(base, 'GET', `${reportPath}&startDate=2026-02-01`, partnerToken);
    assert.equal(repeatedParam.status, 400, repeatedParam.text);
    assert.equal(errorCode(repeatedParam), 'INVALID_INPUT');
  });

  test('evidence submission is idempotent, detects duplicates and refuses unallowed sources', async () => {
    const first = await api(base, 'POST', '/api/v1/agent/v1/evidence', partnerToken, evidenceBody, { 'Idempotency-Key': 'evidence-key-0001' });
    assert.equal(first.status, 201, first.text);
    const firstBody = first.json as { evidenceId: string; created: boolean; duplicateStatus: string; statusUrl: string };
    evidenceId = firstBody.evidenceId;
    assert.match(evidenceId, /^ev_/);
    assert.equal(firstBody.created, true);
    assert.equal(firstBody.duplicateStatus, 'new');
    assert.equal(firstBody.statusUrl, `/api/v1/agent/v1/status/${evidenceId}`);

    const replay = await api(base, 'POST', '/api/v1/agent/v1/evidence', partnerToken, evidenceBody, { 'Idempotency-Key': 'evidence-key-0001' });
    assert.equal(replay.status, 200, replay.text);
    assert.equal((replay.json as { evidenceId: string; created: boolean }).evidenceId, evidenceId);
    assert.equal((replay.json as { created: boolean }).created, false);

    const conflict = await api(base, 'POST', '/api/v1/agent/v1/evidence', partnerToken, { ...evidenceBody, amountCents: 99999 }, { 'Idempotency-Key': 'evidence-key-0001' });
    assert.equal(conflict.status, 409, conflict.text);
    assert.equal(errorCode(conflict), 'IDEMPOTENCY_CONFLICT');

    const duplicate = await api(base, 'POST', '/api/v1/agent/v1/evidence', partnerToken, evidenceBody, { 'Idempotency-Key': 'evidence-key-0002' });
    assert.equal(duplicate.status, 200, duplicate.text);
    assert.equal((duplicate.json as { duplicateStatus: string }).duplicateStatus, 'duplicate');
    assert.equal((duplicate.json as { evidenceId: string }).evidenceId, evidenceId);
    assert.equal((duplicate.json as { duplicateOfId: string }).duplicateOfId, evidenceId);
    assert.equal((duplicate.json as { created: boolean }).created, false);

    // The same source id with a corrected amount is a conflict, not a silent duplicate.
    const changed = await api(base, 'POST', '/api/v1/agent/v1/evidence', partnerToken, { ...evidenceBody, amountCents: 99900 }, { 'Idempotency-Key': 'evidence-key-0007' });
    assert.equal(changed.status, 409, changed.text);
    assert.equal(errorCode(changed), 'EVIDENCE_CONFLICT');
    assert.equal((changed.json as { details?: { existingEvidenceId?: string } }).details?.existingEvidenceId, evidenceId);

    const badSource = await api(base, 'POST', '/api/v1/agent/v1/evidence', partnerToken, { ...evidenceBody, source: 'gmail' }, { 'Idempotency-Key': 'evidence-key-0003' });
    assert.equal(badSource.status, 403, badSource.text);
    assert.equal(errorCode(badSource), 'FORBIDDEN');

    const missingKey = await api(base, 'POST', '/api/v1/agent/v1/evidence', partnerToken, evidenceBody);
    assert.equal(missingKey.status, 400, missingKey.text);
    assert.equal(errorCode(missingKey), 'INVALID_INPUT');

    const count = await db.pool.query<{ n: number }>(`select count(*)::int as n from public."agentEvidence" where workspace_id = $1`, [ws]);
    assert.equal(count.rows[0].n, 1, 'duplicate deliveries never create a second evidence record');
  });

  test('concurrent evidence deliveries are atomic for the idempotency key and canonical source', async () => {
    const raceBody = { ...evidenceBody, sourceRef: { externalId: 'inv-2001', version: '1' }, invoiceNumber: '2001', amountCents: 5000 };
    const sameKey = await Promise.all([
      api(base, 'POST', '/api/v1/agent/v1/evidence', partnerToken, raceBody, { 'Idempotency-Key': 'evidence-race-key-1' }),
      api(base, 'POST', '/api/v1/agent/v1/evidence', partnerToken, raceBody, { 'Idempotency-Key': 'evidence-race-key-1' }),
    ]);
    assert.deepEqual(sameKey.map(result => result.status).sort((a, b) => a - b), [200, 201], sameKey.map(result => result.text).join(' | '));
    assert.equal(new Set(sameKey.map(result => (result.json as { evidenceId: string }).evidenceId)).size, 1);

    const differentKey = { ...evidenceBody, sourceRef: { externalId: 'inv-2002', version: '1' }, invoiceNumber: '2002', amountCents: 6000 };
    const canonical = await Promise.all([
      api(base, 'POST', '/api/v1/agent/v1/evidence', partnerToken, differentKey, { 'Idempotency-Key': 'evidence-race-key-2' }),
      api(base, 'POST', '/api/v1/agent/v1/evidence', partnerToken, differentKey, { 'Idempotency-Key': 'evidence-race-key-3' }),
    ]);
    assert.deepEqual(canonical.map(result => result.status).sort((a, b) => a - b), [200, 201], canonical.map(result => result.text).join(' | '));
    assert.equal(new Set(canonical.map(result => (result.json as { evidenceId: string }).evidenceId)).size, 1);
    assert.equal(canonical.filter(result => (result.json as { duplicateStatus: string }).duplicateStatus === 'duplicate').length, 1);

    const count = await db.pool.query<{ n: number }>(`select count(*)::int as n from public."agentEvidence" where workspace_id = $1`, [ws]);
    assert.equal(count.rows[0].n, 3, 'concurrent deliveries create one record per canonical delivery');
  });

  test('one draft bill proposal returns a person review link and no live bill can be accepted by the partner', async () => {
    const proposed = await api(base, 'POST', '/api/v1/agent/v1/proposals/bill', partnerToken, { evidenceId, accountId: `${ws}_exp` }, { 'Idempotency-Key': 'proposal-key-0001' });
    assert.equal(proposed.status, 201, proposed.text);
    const body = proposed.json as {
      status: string; proposalStatus: string; proposalId: string; stepId: string; sandboxId: string; reviewUrl: string; created: boolean;
    };
    assert.equal(body.status, 'success');
    assert.equal(body.proposalStatus, 'awaiting_person_review');
    assert.equal(body.created, true);
    stepId = body.stepId;
    sandboxId = body.sandboxId;
    assert.ok(stepId);
    assert.match(body.reviewUrl, new RegExp(`sandboxId=${sandboxId}`));
    assert.match(body.reviewUrl, /#sandbox-review/);
    assert.equal(body.reviewUrl.includes('accept'), false);

    const again = await api(base, 'POST', '/api/v1/agent/v1/proposals/bill', partnerToken, { evidenceId, accountId: `${ws}_exp` }, { 'Idempotency-Key': 'proposal-key-0002' });
    assert.equal(again.status, 200, again.text);
    assert.equal((again.json as { created: boolean }).created, false);
    assert.equal((again.json as { stepId: string }).stepId, stepId, 'one proposal per evidence');
    assert.equal((again.json as { sandboxId: string }).sandboxId, sandboxId);
    // BUG-37 (#1671): asking for another account is not a retry
    const elsewhere = await api(base, 'POST', '/api/v1/agent/v1/proposals/bill', partnerToken, { evidenceId, accountId: `${ws}_other` }, { 'Idempotency-Key': 'proposal-key-0003' });
    assert.equal(elsewhere.status, 409, elsewhere.text);
    assert.match(elsewhere.text, /EVIDENCE_ALREADY_PROPOSED/);
    assert.match(elsewhere.text, new RegExp(stepId));
    // the draft was made but the note about it was lost: it is found again, with the account it was made on
    await db.pool.query(`update public."agentEvidence" set data = data - 'proposal' where id = $1`, [evidenceId]);
    for (const [accountId, status] of [[`${ws}_other`, 409], [`${ws}_exp`, 200]] as const) {
      const found = await api(base, 'POST', '/api/v1/agent/v1/proposals/bill', partnerToken, { evidenceId, accountId }, { 'Idempotency-Key': `proposal-key-${status}0` });
      assert.equal(found.status, status, found.text);
      if (status === 200) assert.equal((found.json as { stepId: string }).stepId, stepId);
    }

    // The review link is a person screen: the owner's session opens the draft step; it is still pending and a draft.
    const review = await api(base, 'GET', `/api/v1/workspaces/${ws}/sandboxes/${sandboxId}`, ownerToken);
    assert.equal(review.status, 200, review.text);
    const reviewBody = review.json as {
      revision: string;
      steps: Array<{ id: string; command: string; state: string; input: { bill: { status: string; amountCents: number; metadata: { evidenceId: string } } } }>;
    };
    const step = reviewBody.steps.find(candidate => candidate.id === stepId);
    assert.ok(step, 'the review link points at the proposed step');
    assert.equal(step!.command, 'bill.create');
    assert.equal(step!.state, 'pending');
    assert.equal(step!.input.bill.status, 'draft');
    assert.equal(step!.input.bill.amountCents, 12500);
    assert.equal(step!.input.bill.metadata.evidenceId, evidenceId);

    // #1470 B03: the review names the app from its grant, and a recheck (which redrafts every step) keeps the name.
    const appOf = (row: unknown) => (row as { preview: { submittedApp?: string } }).preview.submittedApp;
    const grantName = String((await db.collection('agentGrants').doc(grantId).get()).data()?.clientName);
    assert.equal(appOf(step), grantName);
    const person = { user: { uid: owner, email: 'owner@example.test', admin: false }, headers: {} } as unknown as Parameters<typeof reviewSandbox>[0];
    const rechecked = await reviewSandbox(person, { workspaceId: ws, sandboxId }, { kind: 'review' }, db);
    assert.equal(appOf(rechecked.steps.find(candidate => candidate.id === stepId)), grantName);

    // B02: only the person who allowed the app is told, once although the app asked twice; the notice points at this
    // draft and carries neither the supplier nor the amount, because it may also be sent by email.
    const notices = (await db.collection('notifications').where('workspaceId', '==', ws).get()).docs.map(doc => doc.data()!)
      .filter(row => row.kind === 'draft.ready');
    assert.equal(notices.length, 1);
    assert.deepEqual([notices[0].uid, notices[0].recordId, notices[0].linkTab], [owner, sandboxId, 'sandbox-review']);
    assert.equal(notices[0].title, `${grantName} prepared a bill for you to check`);
    // without its ids: a random one may hold these digits
    assert.doesNotMatch(JSON.stringify(notices[0]).replace(/[0-9a-f-]{8,}/gi, ''), /Northwind|125[.,]?00/);

    // No live bill or journal entry exists: a proposal is only a sandbox step.
    const liveBills = await db.collection('bills').where('workspaceId', '==', ws).get();
    const liveEntries = await db.collection('journalEntries').where('workspaceId', '==', ws).get();
    assert.equal(liveBills.docs.length, 0);
    assert.equal(liveEntries.docs.length, 0);

    // A notice lost the first time (a database failure) is sent when the app asks again while the step still waits.
    const noticeOfStep = async () => (await db.collection('notifications').where('workspaceId', '==', ws).get()).docs.filter(doc => String(doc.data()!.eventKey).startsWith('waiting:'));
    await db.collection('notifications').doc((await noticeOfStep())[0].id).delete();
    const askAgain = (key: string) => api(base, 'POST', '/api/v1/agent/v1/proposals/bill', partnerToken, { evidenceId, accountId: `${ws}_exp` }, { 'Idempotency-Key': key });
    assert.equal((await askAgain('proposal-key-again-1')).status, 200);
    assert.equal((await noticeOfStep()).length, 1);

    // Acceptance with the partner credential is impossible: the person accept route refuses lfp_ entirely.
    const partnerAccept = await api(base, 'POST', `/api/v1/workspaces/${ws}/sandboxes/${sandboxId}/accept`, partnerToken, {
      revision: reviewBody.revision, stepIds: [stepId],
    });
    assert.ok(partnerAccept.status === 401 || partnerAccept.status === 403, `partner accept status ${partnerAccept.status}`);
    assert.equal((await db.collection('bills').where('workspaceId', '==', ws).get()).docs.length, 0, 'still no live bill');

    // There is no partner accept address at all.
    const noPartnerAccept = await api(base, 'POST', `/api/v1/agent/v1/proposals/bill/${stepId}/accept`, partnerToken, {});
    assert.equal(noPartnerAccept.status, 404, noPartnerAccept.text);

    // A viewer cannot invent an approval route or consent for the workspace.
    const viewerConsent = await consent('viewer-client', {}, viewerToken);
    assert.equal(viewerConsent.res.status, 403, 'only an owner can consent');
    const viewerList = await api(base, 'GET', `/api/v1/workspaces/${ws}/connected-apps`, viewerToken);
    assert.equal(viewerList.status, 403);
    const outsiderConsent = await consent('outsider-client', {}, outsiderToken);
    assert.ok([403, 404].includes(outsiderConsent.res.status), `non-member consent status ${outsiderConsent.res.status}`);

    // Once the person rejects the draft, both partner status endpoints report the authoritative state.
    const rejected = await api(base, 'POST', `/api/v1/workspaces/${ws}/sandboxes/${sandboxId}/reject`, ownerToken, {
      revision: reviewBody.revision, stepIds: [stepId],
    });
    assert.equal(rejected.status, 200, rejected.text);
    const statusRejected = await api(base, 'GET', `/api/v1/agent/v1/status/${evidenceId}`, partnerToken);
    assert.equal(statusRejected.status, 200, statusRejected.text);
    assert.equal((statusRejected.json as { status: string }).status, 'rejected');
    const proposalAfterReject = await api(base, 'POST', '/api/v1/agent/v1/proposals/bill', partnerToken, { evidenceId, accountId: `${ws}_exp` }, { 'Idempotency-Key': 'proposal-key-0004' });
    assert.equal(proposalAfterReject.status, 200, proposalAfterReject.text);
    assert.equal((proposalAfterReject.json as { proposalStatus: string }).proposalStatus, 'rejected');
    assert.equal((proposalAfterReject.json as { created: boolean }).created, false);
    await db.collection('notifications').doc((await noticeOfStep())[0].id).delete();
    assert.equal((await askAgain('proposal-key-again-2')).status, 200);
    assert.equal((await noticeOfStep()).length, 0, 'a step already decided is not announced');
  });

  test('authorized status uses opaque pagination bound to the grant and returns review links', async () => {
    // Add one more distinct evidence record so there are two status rows to paginate.
    const second = await api(base, 'POST', '/api/v1/agent/v1/evidence', partnerToken, {
      ...evidenceBody, sourceRef: { externalId: 'inv-1002', version: '1' }, invoiceNumber: '1002', amountCents: 2200,
    }, { 'Idempotency-Key': 'evidence-key-0004' });
    assert.equal(second.status, 201, second.text);

    const page1 = await api(base, 'GET', '/api/v1/agent/v1/status?limit=1', partnerToken);
    assert.equal(page1.status, 200, page1.text);
    const page1Body = page1.json as { items: Array<{ id: string; kind: string }>; nextCursor: string | null };
    assert.equal(page1Body.items.length, 1);
    assert.ok(typeof page1Body.nextCursor === 'string' && page1Body.nextCursor.length > 10);
    const cursor = page1Body.nextCursor!;
    assert.equal(cursor.includes(grantId), false, 'cursor is opaque');

    const seen = new Set([page1Body.items[0].id]);
    let pageCursor: string | null = cursor;
    while (pageCursor) {
      const page = await api(base, 'GET', `/api/v1/agent/v1/status?limit=1&cursor=${encodeURIComponent(pageCursor)}`, partnerToken);
      assert.equal(page.status, 200, page.text);
      const pageBody = page.json as { items: Array<{ id: string }>; nextCursor: string | null };
      assert.equal(pageBody.items.length, 1);
      assert.equal(seen.has(pageBody.items[0].id), false, 'pagination never repeats a row');
      seen.add(pageBody.items[0].id);
      pageCursor = pageBody.nextCursor;
    }
    assert.ok(seen.size >= 2);

    const tampered = await api(base, 'GET', `/api/v1/agent/v1/status?limit=1&cursor=${encodeURIComponent(`${cursor.slice(0, -2)}xx`)}`, partnerToken);
    assert.equal(tampered.status, 400, tampered.text);
    assert.equal(errorCode(tampered), 'INVALID_CURSOR');

    const otherGrantCursor = encodeAgentCursor('grant_someone_else', 1);
    const wrongGrant = await api(base, 'GET', `/api/v1/agent/v1/status?limit=1&cursor=${encodeURIComponent(otherGrantCursor)}`, partnerToken);
    assert.equal(wrongGrant.status, 400, wrongGrant.text);
    assert.equal(errorCode(wrongGrant), 'INVALID_CURSOR');

    const statusByEvidence = await api(base, 'GET', `/api/v1/agent/v1/status/${evidenceId}`, partnerToken);
    assert.equal(statusByEvidence.status, 200, statusByEvidence.text);
    const statusBody = statusByEvidence.json as { reviewUrl?: string; kind: string; sandboxId?: string };
    assert.equal(statusBody.kind, 'proposal');
    assert.equal(statusBody.sandboxId, sandboxId);
    assert.match(String(statusBody.reviewUrl), /#sandbox-review/);

    const statusByStep = await api(base, 'GET', `/api/v1/agent/v1/status/${stepId}`, partnerToken);
    assert.equal(statusByStep.status, 200, statusByStep.text);
    assert.equal((statusByStep.json as { proposalId: string }).proposalId, stepId);

    const missing = await api(base, 'GET', '/api/v1/agent/v1/status/does-not-exist', partnerToken);
    assert.equal(missing.status, 404, missing.text);
    assert.equal(errorCode(missing), 'NOT_FOUND');
  });

  test('concurrent proposals recover one sandbox step for the same evidence', async () => {
    const raceEvidence = await api(base, 'POST', '/api/v1/agent/v1/evidence', partnerToken, {
      ...evidenceBody, sourceRef: { externalId: 'inv-7001', version: '1' }, invoiceNumber: '7001', amountCents: 7700,
    }, { 'Idempotency-Key': 'evidence-key-7001' });
    assert.equal(raceEvidence.status, 201, raceEvidence.text);
    const raceEvidenceId = (raceEvidence.json as { evidenceId: string }).evidenceId;
    const results = await Promise.all([
      api(base, 'POST', '/api/v1/agent/v1/proposals/bill', partnerToken, { evidenceId: raceEvidenceId, accountId: `${ws}_exp` }, { 'Idempotency-Key': 'proposal-race-key-1' }),
      api(base, 'POST', '/api/v1/agent/v1/proposals/bill', partnerToken, { evidenceId: raceEvidenceId, accountId: `${ws}_exp` }, { 'Idempotency-Key': 'proposal-race-key-2' }),
    ]);
    const successes = results.filter(result => result.status === 200 || result.status === 201);
    assert.ok(successes.length >= 1, results.map(result => result.text).join(' | '));
    for (const refused of results.filter(result => result.status >= 300)) {
      assert.equal(refused.status, 409, refused.text);
      assert.equal(errorCode(refused), 'PROPOSAL_IN_PROGRESS');
      assert.equal((refused.json as { retryable?: boolean }).retryable, true);
    }
    assert.equal(results.some(result => result.status === 201), true, 'exactly one request creates the draft');
    const proposalIds = new Set(successes.map(result => (result.json as { stepId: string }).stepId));
    const sandboxIds = new Set(successes.map(result => (result.json as { sandboxId: string }).sandboxId));
    assert.equal(proposalIds.size, 1, 'concurrent proposals reuse one step');
    assert.equal(sandboxIds.size, 1, 'concurrent proposals reuse one sandbox');

    const raceSandboxId = [...sandboxIds][0];
    const review = await api(base, 'GET', `/api/v1/workspaces/${ws}/sandboxes/${raceSandboxId}`, ownerToken);
    assert.equal(review.status, 200, review.text);
    const steps = (review.json as { steps: Array<{ command: string; input: { bill: { metadata: { evidenceId: string } } } }> }).steps;
    assert.equal(steps.filter(step => step.command === 'bill.create' && step.input.bill.metadata.evidenceId === raceEvidenceId).length, 1, 'only one draft bill step exists for the evidence');

    // A lost lineage write after the sandbox commit recovers the existing step instead of drafting twice.
    await db.collection('agentEvidence').doc(raceEvidenceId).update({ proposal: null, status: 'submitted' });
    await db.collection('agentGrants').doc(grantId).update({ openSandboxId: null });
    const recovered = await api(base, 'POST', '/api/v1/agent/v1/proposals/bill', partnerToken, { evidenceId: raceEvidenceId, accountId: `${ws}_exp` }, { 'Idempotency-Key': 'proposal-race-key-3' });
    assert.equal(recovered.status, 200, recovered.text);
    assert.equal((recovered.json as { created: boolean }).created, false, 'recovery does not create a new proposal');
    assert.equal((recovered.json as { stepId: string }).stepId, [...proposalIds][0], 'recovery returns the committed step');
    assert.equal((recovered.json as { sandboxId: string }).sandboxId, raceSandboxId);
    const told = (await db.collection('notifications').where('workspaceId', '==', ws).get()).docs.map(doc => doc.data()!);
    assert.equal(told.filter(row => row.kind === 'draft.ready').length, 1, 'however much an app sends, the person is told once a day');
    const reviewAfter = await api(base, 'GET', `/api/v1/workspaces/${ws}/sandboxes/${raceSandboxId}`, ownerToken);
    assert.equal(reviewAfter.status, 200, reviewAfter.text);
    const stepsAfter = (reviewAfter.json as { steps: Array<{ command: string; input: { bill: { metadata: { evidenceId: string } } } }> }).steps;
    assert.equal(stepsAfter.filter(step => step.command === 'bill.create' && step.input.bill.metadata.evidenceId === raceEvidenceId).length, 1, 'recovery never drafts a second step');

    // The person decides before the app asks again: the link is repaired, but nobody is asked to check it.
    const raceStepId = [...proposalIds][0];
    const decided = await api(base, 'POST', `/api/v1/workspaces/${ws}/sandboxes/${raceSandboxId}/reject`, ownerToken, { revision: (reviewAfter.json as { revision: string }).revision, stepIds: [raceStepId] });
    assert.equal(decided.status, 200, decided.text);
    for (const doc of (await db.collection('notifications').where('workspaceId', '==', ws).get()).docs) await db.collection('notifications').doc(doc.id).delete();
    await db.collection('agentEvidence').doc(raceEvidenceId).update({ proposal: null, status: 'submitted' });
    const repaired = await api(base, 'POST', '/api/v1/agent/v1/proposals/bill', partnerToken, { evidenceId: raceEvidenceId, accountId: `${ws}_exp` }, { 'Idempotency-Key': 'proposal-race-key-4' });
    assert.equal((repaired.json as { proposalStatus?: string }).proposalStatus, 'rejected', repaired.text);
    assert.equal((await db.collection('notifications').where('workspaceId', '==', ws).get()).docs.filter(doc => doc.data()!.kind === 'draft.ready').length, 0, 'a decided step is not announced');
  });

  test('settings show usage, last access and errors; revocation stops tokens, cached responses, jobs and status links', async () => {
    const listing = await api(base, 'GET', `/api/v1/workspaces/${ws}/connected-apps`, ownerToken);
    assert.equal(listing.status, 200, listing.text);
    const grants = (listing.json as { grants: Array<Record<string, unknown>> }).grants;
    const main = grants.find(grant => grant.id === grantId)!;
    assert.ok(main, 'main grant is listed');
    assert.ok(typeof main.lastAccessAt === 'string' && main.lastAccessAt.length > 0, 'last access is recorded');
    const usage = main.usage as { requests: number; evidence: number; proposals: number };
    assert.ok(usage.requests >= 4, `usage requests ${usage.requests}`);
    assert.ok(usage.evidence >= 2, `usage evidence ${usage.evidence}`);
    assert.ok(usage.proposals >= 1, `usage proposals ${usage.proposals}`);
    assert.equal(JSON.stringify(main).includes('codeHash'), false);
    assert.equal(JSON.stringify(main).includes('refreshHash'), false);
    assert.deepEqual(main.schedules, []);
    assert.ok(main.lastError !== undefined);

    const auditRows = async () => (await db.collection('auditLogs').where('workspaceId', '==', ws).get()).docs.map(doc => doc.data() as { action?: string; uid?: string; entityId?: string; details?: Record<string, unknown> });
    const consentedAudit = (await auditRows()).find(row => row.action === 'AGENT_GRANT_CONSENTED' && row.entityId === grantId);
    assert.ok(consentedAudit, 'consent writes an audit entry');
    assert.equal(consentedAudit!.uid, owner);
    assert.equal(consentedAudit!.details?.clientId, 'partner-sample');
    assert.deepEqual(consentedAudit!.details?.operations, ALL_OPERATIONS);

    const revoked = await api(base, 'DELETE', `/api/v1/workspaces/${ws}/connected-apps/${grantId}`, ownerToken);
    assert.equal(revoked.status, 200, revoked.text);
    assert.equal((revoked.json as { grant: { status: string } }).grant.status, 'revoked');
    const revokedAudit = (await auditRows()).find(row => row.action === 'AGENT_GRANT_REVOKED' && row.entityId === grantId);
    assert.ok(revokedAudit, 'revocation writes an audit entry');
    assert.equal(revokedAudit!.uid, owner);
    assert.equal(revokedAudit!.details?.clientId, 'partner-sample');

    // Existing access token, cached report, status link and every write stop immediately.
    const caps = await api(base, 'GET', '/api/v1/agent/v1/capabilities', partnerToken);
    assert.equal(caps.status, 401, caps.text);
    assert.equal(errorCode(caps), 'AGENT_GRANT_REVOKED');
    const cachedReport = await api(base, 'GET', reportPath, partnerToken);
    assert.equal(cachedReport.status, 401, cachedReport.text);
    assert.equal(errorCode(cachedReport), 'AGENT_GRANT_REVOKED');
    const statusLink = await api(base, 'GET', `/api/v1/agent/v1/status/${evidenceId}`, partnerToken);
    assert.equal(statusLink.status, 401, statusLink.text);
    assert.equal(errorCode(statusLink), 'AGENT_GRANT_REVOKED');
    const statusPage = await api(base, 'GET', '/api/v1/agent/v1/status', partnerToken);
    assert.equal(statusPage.status, 401, statusPage.text);
    const evidence = await api(base, 'POST', '/api/v1/agent/v1/evidence', partnerToken, evidenceBody, { 'Idempotency-Key': 'evidence-key-0005' });
    assert.equal(evidence.status, 401, evidence.text);
    const proposal = await api(base, 'POST', '/api/v1/agent/v1/proposals/bill', partnerToken, { evidenceId, accountId: `${ws}_exp` }, { 'Idempotency-Key': 'proposal-key-0003' });
    assert.equal(proposal.status, 401, proposal.text);

    // Refresh token is dead too.
    const refresh = await tokenRequest({
      grant_type: 'refresh_token', grant_id: grantId, client_id: 'partner-sample', refresh_token: refreshToken,
    });
    assert.equal(refresh.status, 401, refresh.text);
    assert.equal(errorCode(refresh), 'AGENT_GRANT_REVOKED');

    // A worker/job or sandbox draft using the grant context refuses the revoked grant.
    await assert.rejects(
      () => assertAgentGrantUsable(db, { grantId, workspaceId: ws, personId: owner, tokenVersion: 2 }),
      (error: unknown) => (error as { code?: string }).code === 'AGENT_GRANT_REVOKED',
    );
    const revokedPartnerReq = {
      user: { uid: owner, admin: false, agentGrantId: grantId, agentGrantVersion: 2 }, headers: {},
    } as unknown as AgentRequest;
    await assert.rejects(
      () => reviewSandbox(revokedPartnerReq, { workspaceId: ws, sandboxId }, { kind: 'add', command: 'bill.create', input: {} }, db),
      (error: unknown) => (error as { code?: string }).code === 'AGENT_GRANT_REVOKED',
    );

    // Existing accounting client and the person's settings keep working.
    const existingReport = await api(base, 'GET', `/api/v1/reports/profit-and-loss?workspaceId=${ws}`, ownerToken);
    assert.equal(existingReport.status, 200, existingReport.text);
    assert.equal((existingReport.json as { netIncome: number }).netIncome, 60000);
    const stillListed = await api(base, 'GET', `/api/v1/workspaces/${ws}/connected-apps`, ownerToken);
    assert.equal(stillListed.status, 200, stillListed.text);
    assert.equal((stillListed.json as { grants: Array<{ id: string; status: string }> }).grants.find(grant => grant.id === grantId)?.status, 'revoked');
  });

  test('consent defaults to the minimal read subset, enforces budget and independent grants keep working', async () => {
    const { res, verifier } = await consent('read-only-app', { operations: null, budget: { requestsPerDay: 3, evidencePerDay: 1, proposalsPerDay: 1 } });
    assert.equal(res.status, 201, res.text);
    const body = res.json as { grant: { id: string; operations: string[]; fields: string[] } ; authorizationCode: string };
    assert.deepEqual(body.grant.operations, ['capabilities.read', 'reports.read', 'status.read']);
    assert.deepEqual(body.grant.fields, ['totals']);
    const exchanged = await exchange(body.grant.id, body.authorizationCode, verifier, 'read-only-app');
    assert.equal(exchanged.status, 200, exchanged.text);
    const token = (exchanged.json as { access_token: string }).access_token;

    // The earlier revoked grant did not affect this independent grant.
    const caps = await api(base, 'GET', '/api/v1/agent/v1/capabilities', token);
    assert.equal(caps.status, 200, caps.text);
    assert.deepEqual((caps.json as { operations: Array<{ name: string }> }).operations.map(operation => operation.name), ['capabilities.read', 'reports.read', 'status.read']);

    const report = await api(base, 'GET', reportPath, token);
    assert.equal(report.status, 200, report.text);
    assert.equal((report.json as { totals: { netIncome: number } }).totals.netIncome, 60000);

    // Explicit operations were not granted.
    const deniedEvidence = await api(base, 'POST', '/api/v1/agent/v1/evidence', token, evidenceBody, { 'Idempotency-Key': 'evidence-key-0006' });
    assert.equal(deniedEvidence.status, 403, deniedEvidence.text);
    assert.equal(errorCode(deniedEvidence), 'OPERATION_NOT_GRANTED');

    const status = await api(base, 'GET', '/api/v1/agent/v1/status', token);
    assert.equal(status.status, 200, status.text);
    // Budget: 3 requests used (capabilities, report, status); the next capability is over the limit of 3.
    const fourth = await api(base, 'GET', '/api/v1/agent/v1/capabilities', token);
    assert.equal(fourth.status, 429, fourth.text);
    assert.equal(errorCode(fourth), 'GRANT_BUDGET_EXCEEDED');
    assert.ok((fourth.json as { retryable?: boolean }).retryable);
  });

  test('per-grant rate limit returns a structured 429 with correlation ID', async () => {
    const { res, verifier } = await consent('rate-limited-app');
    assert.equal(res.status, 201, res.text);
    const body = res.json as { grant: { id: string }; authorizationCode: string };
    const exchanged = await exchange(body.grant.id, body.authorizationCode, verifier, 'rate-limited-app');
    assert.equal(exchanged.status, 200, exchanged.text);
    const token = (exchanged.json as { access_token: string }).access_token;

    process.env.LF_AGENT_RATE_LIMIT_PER_MIN = '2';
    let limited: Server | undefined;
    try {
      ({ server: limited } = await startServer(createApp!));
      const limitedBase = `http://127.0.0.1:${(limited.address() as { port: number }).port}`;
      const first = await api(limitedBase, 'GET', '/api/v1/agent/v1/capabilities', token);
      const second = await api(limitedBase, 'GET', '/api/v1/agent/v1/capabilities', token);
      const third = await api(limitedBase, 'GET', '/api/v1/agent/v1/capabilities', token);
      assert.equal(first.status, 200, first.text);
      assert.equal(second.status, 200, second.text);
      assert.equal(third.status, 429, third.text);
      assert.equal(errorCode(third), 'RATE_LIMITED');
      assert.ok(third.headers.get('x-correlation-id'));
      assert.equal(third.headers.get('retry-after'), '60');
      assert.ok((third.json as { correlationId?: string }).correlationId);
    } finally {
      process.env.LF_AGENT_RATE_LIMIT_PER_MIN = '1000';
      if (limited) await new Promise<void>(resolve => limited!.close(() => resolve()));
    }
  });

  test('a refresh token reused under concurrent requests revokes the grant', async () => {
    await restartServer();
    const { res, verifier } = await consent('refresh-race-app');
    assert.equal(res.status, 201, res.text);
    const body = res.json as { grant: { id: string }; authorizationCode: string };
    const exchanged = await exchange(body.grant.id, body.authorizationCode, verifier, 'refresh-race-app');
    assert.equal(exchanged.status, 200, exchanged.text);
    const initial = exchanged.json as { refresh_token: string };
    const results = await Promise.all(Array.from({ length: 6 }, () => tokenRequest({
      grant_type: 'refresh_token', grant_id: body.grant.id, client_id: 'refresh-race-app', refresh_token: initial.refresh_token,
    })));
    const statuses = results.map(result => result.status);
    assert.equal(statuses.filter(status => status === 200).length, 1, results.map(result => result.text).join(' | '));
    assert.ok(statuses.filter(status => status !== 200).every(status => status === 400 || status === 401),
      results.map(result => result.text).join(' | '));
    const winner = results.find(result => result.status === 200)!;
    const winnerBody = winner.json as { access_token: string; refresh_token: string };
    const stored = (await db.collection('agentGrants').doc(body.grant.id).get()).data() as { status?: string; revokedAt?: string | null; refreshHash?: string | null };
    assert.equal(stored.status, 'revoked', 'a reused token revokes the grant');
    assert.ok(stored.revokedAt, 'revocation is recorded');
    assert.equal(stored.refreshHash, null, 'the active refresh token is cleared');
    const caps = await api(base, 'GET', '/api/v1/agent/v1/capabilities', winnerBody.access_token);
    assert.equal(caps.status, 401, caps.text);
    assert.equal(errorCode(caps), 'AGENT_GRANT_REVOKED');
    const rotated = await tokenRequest({ grant_type: 'refresh_token', grant_id: body.grant.id, client_id: 'refresh-race-app', refresh_token: winnerBody.refresh_token });
    assert.equal(rotated.status, 401, rotated.text);
    assert.equal(errorCode(rotated), 'AGENT_GRANT_REVOKED');
    const oldAgain = await tokenRequest({ grant_type: 'refresh_token', grant_id: body.grant.id, client_id: 'refresh-race-app', refresh_token: initial.refresh_token });
    assert.equal(oldAgain.status, 401, oldAgain.text);
    assert.equal(errorCode(oldAgain), 'AGENT_GRANT_REVOKED');
  });

  test('reusing a rotated refresh token revokes the grant and its whole token family', async () => {
    await restartServer();
    const { res, verifier } = await consent('refresh-reuse-app');
    assert.equal(res.status, 201, res.text);
    const body = res.json as { grant: { id: string }; authorizationCode: string };
    const exchanged = await exchange(body.grant.id, body.authorizationCode, verifier, 'refresh-reuse-app');
    assert.equal(exchanged.status, 200, exchanged.text);
    const first = exchanged.json as { access_token: string; refresh_token: string };
    const refreshed = await tokenRequest({
      grant_type: 'refresh_token', grant_id: body.grant.id, client_id: 'refresh-reuse-app', refresh_token: first.refresh_token,
    });
    assert.equal(refreshed.status, 200, refreshed.text);
    const rotated = refreshed.json as { access_token: string; refresh_token: string };

    const reused = await tokenRequest({
      grant_type: 'refresh_token', grant_id: body.grant.id, client_id: 'refresh-reuse-app', refresh_token: first.refresh_token,
    });
    assert.equal(reused.status, 400, reused.text);
    assert.equal(errorCode(reused), 'INVALID_GRANT');
    const stored = (await db.collection('agentGrants').doc(body.grant.id).get()).data() as {
      status?: string; revokedAt?: string | null; refreshHash?: string | null; tokenVersion?: number;
    };
    assert.equal(stored.status, 'revoked', 'reuse revokes the grant');
    assert.ok(stored.revokedAt, 'revocation is recorded');
    assert.equal(stored.refreshHash, null, 'the active refresh token is cleared');
    assert.equal(stored.tokenVersion, 2, 'existing access tokens are invalidated');

    const caps = await api(base, 'GET', '/api/v1/agent/v1/capabilities', rotated.access_token);
    assert.equal(caps.status, 401, caps.text);
    assert.equal(errorCode(caps), 'AGENT_GRANT_REVOKED');
    const rotatedAgain = await tokenRequest({
      grant_type: 'refresh_token', grant_id: body.grant.id, client_id: 'refresh-reuse-app', refresh_token: rotated.refresh_token,
    });
    assert.equal(rotatedAgain.status, 401, rotatedAgain.text);
    assert.equal(errorCode(rotatedAgain), 'AGENT_GRANT_REVOKED');
    const oldAgain = await tokenRequest({
      grant_type: 'refresh_token', grant_id: body.grant.id, client_id: 'refresh-reuse-app', refresh_token: first.refresh_token,
    });
    assert.equal(oldAgain.status, 401, oldAgain.text);
    assert.equal(errorCode(oldAgain), 'AGENT_GRANT_REVOKED');
  });

  test('old refresh tokens cannot outlive a new consent', async () => {
    await restartServer();
    const first = await consent('reconsent-race-app');
    assert.equal(first.res.status, 201, first.res.text);
    const firstBody = first.res.json as { grant: { id: string }; authorizationCode: string };
    const exchanged = await exchange(firstBody.grant.id, firstBody.authorizationCode, first.verifier, 'reconsent-race-app');
    assert.equal(exchanged.status, 200, exchanged.text);
    const old = exchanged.json as { access_token: string; refresh_token: string };
    const [reconsented, refreshed] = await Promise.all([
      consent('reconsent-race-app'),
      tokenRequest({ grant_type: 'refresh_token', grant_id: firstBody.grant.id, client_id: 'reconsent-race-app', refresh_token: old.refresh_token }),
    ]);
    assert.equal(reconsented.res.status, 201, reconsented.res.text);
    assert.ok([200, 400, 401].includes(refreshed.status), refreshed.text);
    if (refreshed.status === 200) {
      const possible = refreshed.json as { access_token: string; refresh_token: string };
      const staleAccess = await api(base, 'GET', '/api/v1/agent/v1/capabilities', possible.access_token);
      assert.equal(staleAccess.status, 401, 'tokens from the losing consent are refused after re-consent');
      const staleRefresh = await tokenRequest({ grant_type: 'refresh_token', grant_id: firstBody.grant.id, client_id: 'reconsent-race-app', refresh_token: possible.refresh_token });
      assert.ok([400, 401].includes(staleRefresh.status), 'a refresh minted during the race cannot survive the new consent');
    }
    const oldAgain = await tokenRequest({ grant_type: 'refresh_token', grant_id: firstBody.grant.id, client_id: 'reconsent-race-app', refresh_token: old.refresh_token });
    assert.ok([400, 401].includes(oldAgain.status), oldAgain.text);
    const newBody = reconsented.res.json as { grant: { id: string }; authorizationCode: string };
    const newTokens = await exchange(newBody.grant.id, newBody.authorizationCode, reconsented.verifier, 'reconsent-race-app');
    assert.equal(newTokens.status, 200, newTokens.text);
    const audit = (await db.collection('auditLogs').where('workspaceId', '==', ws).get()).docs.map(doc => doc.data() as { action?: string; entityId?: string });
    assert.ok(audit.some(row => row.action === 'AGENT_GRANT_RECONSENTED' && row.entityId === firstBody.grant.id), 're-consent is audited');
  });

  test('a recent proposal claim answers retryable 409 and a stale claim is taken over', async () => {
    await restartServer();
    const { res, verifier } = await consent('claim-app');
    assert.equal(res.status, 201, res.text);
    const body = res.json as { grant: { id: string }; authorizationCode: string };
    const exchanged = await exchange(body.grant.id, body.authorizationCode, verifier, 'claim-app');
    assert.equal(exchanged.status, 200, exchanged.text);
    const token = (exchanged.json as { access_token: string }).access_token;
    const evidence = await api(base, 'POST', '/api/v1/agent/v1/evidence', token, {
      ...evidenceBody, sourceRef: { externalId: 'inv-claim-1', version: '1' }, invoiceNumber: 'claim-1', amountCents: 5100,
    }, { 'Idempotency-Key': 'evidence-key-claim-1' });
    assert.equal(evidence.status, 201, evidence.text);
    const evidenceId = (evidence.json as { evidenceId: string }).evidenceId;
    const claim = { evidenceId, accountId: `${ws}_exp` };
    await db.collection('agentEvidence').doc(evidenceId).update({ proposalClaim: { id: 'other-request', at: new Date().toISOString() } });
    const busy = await api(base, 'POST', '/api/v1/agent/v1/proposals/bill', token, claim, { 'Idempotency-Key': 'proposal-claim-key-1' });
    assert.equal(busy.status, 409, busy.text);
    assert.equal(errorCode(busy), 'PROPOSAL_IN_PROGRESS');
    assert.equal((busy.json as { retryable?: boolean }).retryable, true);
    await db.collection('agentEvidence').doc(evidenceId).update({ proposalClaim: { id: 'old-request', at: new Date(Date.now() - 120_000).toISOString() } });
    const taken = await api(base, 'POST', '/api/v1/agent/v1/proposals/bill', token, claim, { 'Idempotency-Key': 'proposal-claim-key-2' });
    assert.equal(taken.status, 201, taken.text);
    assert.equal((taken.json as { created?: boolean }).created, true);

    // #1470 B03: after the person accepts it, the finished step still names the app that sent it.
    const { sandboxId: takenSandbox, stepId: takenStep } = taken.json as { sandboxId: string; stepId: string };
    const address = `/api/v1/workspaces/${ws}/sandboxes/${takenSandbox}`;
    const waiting = (await api(base, 'GET', address, ownerToken)).json as { revision: string };
    const accepted = await api(base, 'POST', `${address}/accept`, ownerToken, { revision: waiting.revision, stepIds: [takenStep] });
    assert.equal(accepted.status, 200, accepted.text);
    const finished = (accepted.json as { steps: Array<{ id: string; state: string; preview: { submittedApp?: string } }> }).steps.find(row => row.id === takenStep)!;
    assert.equal(finished.state, 'accepted', accepted.text);
    assert.equal(finished.preview.submittedApp, (await db.collection('agentGrants').doc(body.grant.id).get()).data()?.clientName);
  });

  test('eight concurrent proposals on different evidence records fit a five-connection pool', async () => {
    await restartServer();
    const { res, verifier } = await consent('pool-limit-app');
    assert.equal(res.status, 201, res.text);
    const body = res.json as { grant: { id: string }; authorizationCode: string };
    const exchanged = await exchange(body.grant.id, body.authorizationCode, verifier, 'pool-limit-app');
    assert.equal(exchanged.status, 200, exchanged.text);
    const token = (exchanged.json as { access_token: string }).access_token;
    const evidence = await Promise.all(Array.from({ length: 8 }, (_, index) => api(base, 'POST', '/api/v1/agent/v1/evidence', token, {
      ...evidenceBody, sourceRef: { externalId: `pool-inv-${index}`, version: '1' }, invoiceNumber: `pool-${index}`, amountCents: 1000 + index,
    }, { 'Idempotency-Key': `pool-evidence-key-${index}` })));
    assert.deepEqual(evidence.map(result => result.status), Array(8).fill(201), evidence.map(result => result.text).join(' | '));
    const evidenceIds = evidence.map(result => (result.json as { evidenceId: string }).evidenceId);
    // Four connections are busy, so a proposal that checks out a second connection has none left:
    // every request must finish on the one connection it already holds.
    const blockers = await Promise.all(Array.from({ length: 4 }, () => db.pool.connect()));
    const proposals = await Promise.all(evidenceIds.map((evidenceId, index) => api(base, 'POST', '/api/v1/agent/v1/proposals/bill', token, {
      evidenceId, accountId: `${ws}_exp`,
    }, { 'Idempotency-Key': `pool-proposal-key-${index}` }))).finally(() => {
      for (const client of blockers) client.release();
    });
    assert.deepEqual(proposals.map(result => result.status), Array(8).fill(201), proposals.map(result => result.text).join(' | '));
    assert.equal(new Set(proposals.map(result => (result.json as { stepId: string }).stepId)).size, 8, 'each evidence gets one distinct draft step');
    assert.equal(new Set(proposals.map(result => (result.json as { sandboxId: string }).sandboxId)).size, 1, 'parallel proposals share one review sandbox');
    const ownerRead = await api(base, 'GET', `/api/v1/reports/profit-and-loss?workspaceId=${ws}`, ownerToken);
    assert.equal(ownerRead.status, 200, ownerRead.text);
  });

  test('one-world limit refuses setup read and prepare over HTTP and MCP', async () => {
    await restartServer();
    const { res, verifier } = await consent('setup-boundary-app', { operations: [...ALL_OPERATIONS, 'setup.prepare'] });
    assert.equal(res.status, 201, res.text);
    const body = res.json as { grant: { id: string }; authorizationCode: string };
    const exchanged = await exchange(body.grant.id, body.authorizationCode, verifier, 'setup-boundary-app');
    assert.equal(exchanged.status, 200, exchanged.text);
    const token = (exchanged.json as { access_token: string }).access_token;
    const north = `${ws}_setup_world_north`, south = `${ws}_setup_world_south`;
    const northTx = `${ws}_setup_world_north_tx`, southTx = `${ws}_setup_world_south_tx`;
    for (const [id, name] of [[north, 'North Co'], [south, 'South Co']] as const) {
      await db.collection('dimensionNodes').doc(id).set({ id, workspaceId: ws, dimensionId: 'world', description: name, status: 'active' });
    }
    for (const [id, world] of [[northTx, north], [southTx, south]] as const) {
      await db.collection('transactions').doc(id).set({
        id, workspaceId: ws, date: '2026-03-10', status: 'completed', description: `Entry for ${world}`,
        lines: [{ accountId: `${ws}_rev`, amountCents: -1000, dimensions: { world } }, { accountId: `${ws}_cash`, amountCents: 1000, dimensions: { world } }],
      });
    }
    const plan = { business: { currency: 'USD' }, labels: [], accounts: [{ code: '1100', name: 'Customers', type: 'asset', kind: 'receivable' }], oldAccounts: [], rules: [], owners: [], whatGoesWhere: [], questions: [] };
    const mcpCall = async (name: string, args: Record<string, unknown>) => {
      const response = await api(base, 'POST', '/api/v1/agent/v1/mcp', token, { jsonrpc: '2.0', id: name, method: 'tools/call', params: { name, arguments: args } }, { Accept: 'application/json, text/event-stream' });
      assert.equal(response.status, 200, response.text);
      return ((response.json as { result?: { structuredContent?: { error?: { code?: string } } } }).result?.structuredContent?.error?.code) ?? '';
    };
    await db.collection('workspaces').doc(ws).update({ assistantWorldScope: 'world-north' });
    try {
      for (const [label, call] of [
        ['HTTP setup read', () => api(base, 'GET', '/api/v1/agent/v1/setup', token)],
        ['HTTP setup prepare', () => api(base, 'POST', '/api/v1/agent/v1/setup', token, { plan })],
      ] as const) {
        const result = await call();
        assert.equal(result.status, 403, `${label}: ${result.text}`);
        assert.equal(errorCode(result), 'ASSISTANT_WORLD_SCOPE', label);
      }
      for (const [label, name, args] of [
        ['MCP setup read', 'ledgerflow_setup_read', {}],
        ['MCP setup prepare', 'ledgerflow_setup_prepare', { plan }],
      ] as const) {
        assert.equal(await mcpCall(name, args), 'ASSISTANT_WORLD_SCOPE', label);
      }
      const caps = await api(base, 'GET', '/api/v1/agent/v1/capabilities', token);
      assert.equal(caps.status, 200, caps.text);
      assert.equal('setup' in caps.json, false, 'capabilities does not read setup under a world boundary');
    } finally {
      await db.collection('workspaces').doc(ws).update({ assistantWorldScope: null });
      await db.pool.query('delete from public."transactions" where id = any($1)', [[northTx, southTx]]).catch(() => {});
      await db.pool.query('delete from public."dimensionNodes" where id = any($1)', [[north, south]]).catch(() => {});
    }
  });

  test('one-world limit and viewer role refuse partner reads and writes', async () => {
    await restartServer();
    const { res, verifier } = await consent('boundary-app');
    assert.equal(res.status, 201, res.text);
    const body = res.json as { grant: { id: string }; authorizationCode: string };
    const exchanged = await exchange(body.grant.id, body.authorizationCode, verifier, 'boundary-app');
    assert.equal(exchanged.status, 200, exchanged.text);
    const token = (exchanged.json as { access_token: string }).access_token;
    await db.collection('workspaces').doc(ws).update({ assistantWorldScope: 'world-north' });
    try {
      const report = await api(base, 'GET', reportPath, token);
      assert.equal(report.status, 403, report.text);
      assert.equal(errorCode(report), 'ASSISTANT_WORLD_SCOPE');
    } finally {
      await db.collection('workspaces').doc(ws).update({ assistantWorldScope: null });
    }
    await db.collection('workspaces').doc(ws).update({ roles: { [owner]: 'viewer', [viewer]: 'viewer' } });
    try {
      const evidence = await api(base, 'POST', '/api/v1/agent/v1/evidence', token, {
        ...evidenceBody, sourceRef: { externalId: 'inv-viewer-1', version: '1' }, invoiceNumber: 'viewer-1',
      }, { 'Idempotency-Key': 'evidence-key-viewer-1' });
      assert.equal(evidence.status, 403, evidence.text);
      assert.equal(errorCode(evidence), 'ROLE_REQUIRED');
      const reportAfter = await api(base, 'GET', reportPath, token);
      assert.equal(reportAfter.status, 200, 'viewer can still read the permitted report');
    } finally {
      await db.collection('workspaces').doc(ws).update({ roles: { [owner]: 'owner', [viewer]: 'viewer' } });
    }
  });
});
