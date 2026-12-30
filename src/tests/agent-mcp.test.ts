/**
 * Section E (#1470): focused MCP adapter tests against the real database harness.
 * Proves MCP protocol version negotiation, tool filtering by grant scope, both formats reaching
 * C's report surface, evidence + draft proposal + status through MCP, structured tool errors,
 * wrong-credential refusal and revocation stopping the existing token. Requires LF_TEST_DATABASE_URL.
 */
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { Server } from 'node:http';
import {
  insertUser, makeAccount, makeWorkspace, mintJwt, restoreEnv, saveEnv, setTestEnv, startServer,
  type Db,
} from './helpers/secHarness';
import { consentAgentGrant, exchangeAgentGrantCode, revokeAgentGrant, type AgentConsentInput } from '../server/auth/agentGrant';
import { registerAgentRoutes } from '../server/routes/agentRoutes';
import { createMcpHandler, MCP_TOOL_NAMES, mcpToolsFor } from '../server/integrations/mcpAdapter';
import { PARTNER_API_BASE, PARTNER_OPERATION_NAMES } from '../lib/agentPartnerContract';

const hasDb = Boolean(process.env.LF_TEST_DATABASE_URL);

interface McpResult { status: number; headers: Headers; json: Record<string, unknown>; text: string }

async function mcp(base: string, token: string | undefined, body: unknown, headers: Record<string, string> = {}): Promise<McpResult> {
  const response = await fetch(`${base}${PARTNER_API_BASE}/mcp`, {
    method: 'POST',
    headers: {
      Accept: 'application/json, text/event-stream',
      'Content-Type': 'application/json',
      'X-LedgerFlow-Request': '1',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    body: JSON.stringify(body),
  });
  const text = await response.text();
  let json: unknown = {};
  try { json = text ? JSON.parse(text) : {}; } catch {
    const line = text.split('\n').filter(entry => entry.startsWith('data:')).map(entry => entry.slice(5).trim()).filter(Boolean).at(-1);
    if (line) { try { json = JSON.parse(line); } catch { /* keep the refusal */ } }
  }
  return { status: response.status, headers: response.headers, json: (json && typeof json === 'object' ? json : {}) as Record<string, unknown>, text };
}

function rpcResult(result: McpResult): Record<string, unknown> {
  const rpc = result.json as { result?: Record<string, unknown>; error?: Record<string, unknown> };
  assert.ok(rpc.result, result.text);
  return rpc.result;
}

function toolPayload(result: McpResult): Record<string, unknown> {
  const resultBody = rpcResult(result);
  const structured = resultBody.structuredContent as Record<string, unknown> | undefined;
  if (structured) return structured;
  const content = resultBody.content as Array<{ type: string; text?: string }> | undefined;
  return JSON.parse(content?.[0]?.text || '{}') as Record<string, unknown>;
}

describe('Section E: MCP translation layer', { skip: !hasDb && 'needs LF_TEST_DATABASE_URL' }, () => {
  const tag = crypto.randomBytes(4).toString('hex');
  const ws = `ws_sm_${tag}`;
  const owner = crypto.randomUUID();
  let db: Db;
  let server: Server | undefined;
  let base = '';
  let ownerToken = '';
  let token = '';
  let grantId = '';
  let evidenceId = '';
  let refreshToken = '';
  let serverModule: typeof import('../../server');

  before(async () => {
    savedEnv = saveEnv();
    const savedRate = process.env.LF_AGENT_RATE_LIMIT_PER_MIN;
    setTestEnv('sectionemcp');
    process.env.SESSION_SECRET = 'test-section-e-mcp-session-secret-00000000000001';
    process.env.LF_AGENT_RATE_LIMIT_PER_MIN = '1000';
    savedEnv = { ...savedEnv, LF_AGENT_RATE_LIMIT_PER_MIN: savedRate };
    const { getDb } = await import('../server/db/firestore');
    db = getDb();
    await insertUser(db, owner, `owner_${tag}@sectionemcp.test`);
    await makeWorkspace(db, ws, 'Section E MCP Books', owner, { [owner]: 'owner' });
    await makeAccount(db, `${ws}_rev`, ws, '4000', 'Services Income', 'revenue', 'Income');
    await makeAccount(db, `${ws}_exp`, ws, '6000', 'Operating Expense', 'expense', 'Expense');
    await makeAccount(db, `${ws}_cash`, ws, '1000', 'Cash', 'asset', 'Cash');
    await makeAccount(db, `${ws}_ap`, ws, '2000', 'Accounts Payable', 'liability', 'Payables');
    await db.collection('transactions').doc(`${ws}_tx_income`).set({
      id: `${ws}_tx_income`, workspaceId: ws, date: '2026-03-10', status: 'completed',
      lines: [{ accountId: `${ws}_rev`, amountCents: -100000 }, { accountId: `${ws}_cash`, amountCents: 100000 }],
    });
    await db.collection('transactions').doc(`${ws}_tx_expense`).set({
      id: `${ws}_tx_expense`, workspaceId: ws, date: '2026-03-12', status: 'completed',
      lines: [{ accountId: `${ws}_exp`, amountCents: 40000 }, { accountId: `${ws}_cash`, amountCents: -40000 }],
    });
    ownerToken = await mintJwt(owner, `owner_${tag}@sectionemcp.test`);
    serverModule = await import('../../server');
    ({ server } = await startServer(serverModule.createApp));
    base = `http://127.0.0.1:${(server!.address() as { port: number }).port}`;

    const verifier = crypto.randomBytes(48).toString('base64url');
    const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
    const input: AgentConsentInput = {
      clientId: 'mcp-partner', clientName: 'MCP Partner', clientVersion: '1.0.0', purpose: 'MCP test assistant',
      operations: ['capabilities.read', 'reports.read', 'evidence.submit', 'bills.propose', 'work.request', 'status.read'],
      fields: ['totals'], sources: ['partner-upload'], expiresInDays: 30, codeChallenge: challenge, codeChallengeMethod: 'S256',
    };
    const consented = await consentAgentGrant(db, ws, { uid: owner, email: `owner_${tag}@sectionemcp.test` }, input);
    grantId = consented.grant.id;
    const tokens = await exchangeAgentGrantCode(db, { grantId, clientId: 'mcp-partner', code: consented.authorizationCode, codeVerifier: verifier });
    token = tokens.access_token;
    refreshToken = tokens.refresh_token;
  });

  let savedEnv: Record<string, string | undefined> = {};

  after(async () => {
    if (server) await new Promise<void>(resolve => server!.close(() => resolve()));
    restoreEnv(savedEnv);
    if (!db) return;
    for (const table of ['agentEvidence', 'agentGrants', 'agentClients', 'chartAccounts', 'transactions', 'workspaces']) {
      await db.pool.query(`delete from public."${table}" where workspace_id = $1 or id = $1`, [ws]).catch(() => {});
    }
    await db.terminate().catch(() => {});
  });

  test('a read says it is safe to repeat and destroys nothing, so a careful app does not ask before each one', () => {
    const tools = mcpToolsFor({ operations: [...PARTNER_OPERATION_NAMES], workspace: {} } as never);
    const reads = tools.filter(tool => tool.annotations?.readOnlyHint);
    assert.ok(reads.length >= 10);
    for (const tool of reads) assert.deepEqual([tool.name, tool.annotations?.destructiveHint, tool.annotations?.idempotentHint], [tool.name, false, true]);
    assert.ok(tools.filter(tool => !tool.annotations?.readOnlyHint).every(tool => tool.annotations?.readOnlyHint === false));
  });

  test('MCP initialize negotiates a supported protocol version and refuses an unknown header version', async () => {
    assert.equal(typeof registerAgentRoutes, 'function');
    assert.equal(typeof createMcpHandler, 'function');
    assert.equal(typeof mcpToolsFor, 'function');
    const init = await mcp(base, token, {
      jsonrpc: '2.0', id: 1, method: 'initialize',
      params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'section-e-test', version: '1.0.0' } },
    }, { 'X-Correlation-Id': 'corr-mcp-1' });
    assert.equal(init.status, 200, init.text);
    assert.equal(init.headers.get('x-correlation-id'), 'corr-mcp-1');
    const result = rpcResult(init);
    assert.equal(result.protocolVersion, '2025-06-18');
    assert.equal((result.serverInfo as { name: string }).name, 'ledgerflow-partner');
    assert.ok((result.capabilities as { tools?: unknown }).tools);

    const latest = await mcp(base, token, {
      jsonrpc: '2.0', id: 2, method: 'initialize',
      params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'section-e-test', version: '1.0.0' } },
    });
    assert.equal(latest.status, 200, latest.text);
    assert.equal(rpcResult(latest).protocolVersion, '2025-11-25');

    const badHeader = await mcp(base, token, { jsonrpc: '2.0', id: 3, method: 'tools/list' }, { 'mcp-protocol-version': '1999-01-01' });
    assert.equal(badHeader.status, 400, badHeader.text);
    const rpcError = badHeader.json as { error?: { data?: { code?: string; correlationId?: string; supported?: string[] } } };
    assert.equal(rpcError.error?.data?.code, 'MCP_UNSUPPORTED_VERSION');
    assert.ok(rpcError.error?.data?.correlationId);
    assert.ok(Array.isArray(rpcError.error?.data?.supported));

    const getMcp = await fetch(`${base}${PARTNER_API_BASE}/mcp`, { headers: { Authorization: `Bearer ${token}` } });
    assert.equal(getMcp.status, 405, 'stateless MCP refuses GET');
    assert.equal(getMcp.headers.get('allow'), 'POST');
    assert.equal(((await getMcp.json()) as { error?: { data?: { code?: string } } }).error?.data?.code, 'METHOD_NOT_ALLOWED');
    const deleteMcp = await fetch(`${base}${PARTNER_API_BASE}/mcp`, {
      method: 'DELETE', headers: { Authorization: `Bearer ${token}`, 'X-LedgerFlow-Request': '1' },
    });
    assert.equal(deleteMcp.status, 405, 'stateless MCP refuses DELETE');
    assert.equal(deleteMcp.headers.get('allow'), 'POST');
  });

  test('MCP tools/list reflects the grant scope and wrong credentials are refused', async () => {
    const listed = await mcp(base, token, { jsonrpc: '2.0', id: 10, method: 'tools/list' }, { 'mcp-protocol-version': '2025-06-18' });
    assert.equal(listed.status, 200, listed.text);
    const tools = (rpcResult(listed).tools as Array<{ name: string; annotations?: { readOnlyHint?: boolean } }>);
    // This connection was not given the books or the prepare list, so it is not told about those tools either.
    const notGiven = ['ledgerflow_list_records', 'ledgerflow_get_record', 'ledgerflow_search_records', 'ledgerflow_read_report', 'ledgerflow_explain_figure', 'ledgerflow_compare_periods', 'ledgerflow_trace_document', 'ledgerflow_check_the_books', 'ledgerflow_cash_forecast', 'ledgerflow_bank_line_suggestions', 'ledgerflow_find_action', 'ledgerflow_prepare', 'ledgerflow_daily_round', 'ledgerflow_ask', 'ledgerflow_record', 'ledgerflow_report_problem', 'ledgerflow_file_upload_place', 'ledgerflow_import_bank_statement'];
    assert.deepEqual(tools.map(tool => tool.name), MCP_TOOL_NAMES.filter(name => !notGiven.includes(name)));
    assert.equal(tools.some(tool => /accept|approve|post|pay/i.test(tool.name)), false);

    const personAuth = await mcp(base, ownerToken, { jsonrpc: '2.0', id: 11, method: 'tools/list' });
    assert.equal(personAuth.status, 401, personAuth.text);
    assert.equal((personAuth.json as { code?: string }).code, 'AGENT_CREDENTIAL_REQUIRED');
    const anonymous = await mcp(base, undefined, { jsonrpc: '2.0', id: 12, method: 'tools/list' });
    assert.equal(anonymous.status, 401, anonymous.text);
  });

  test('MCP report, evidence, proposal and status route through the same service as HTTP', async () => {
    const report = await mcp(base, token, {
      jsonrpc: '2.0', id: 20, method: 'tools/call',
      params: { name: 'ledgerflow_report_profit_and_loss', arguments: { startDate: '2026-01-01', endDate: '2026-12-31' } },
    });
    assert.equal(report.status, 200, report.text);
    const reportMeta = report.headers;
    assert.ok(reportMeta.get('x-correlation-id'));
    const reportPayload = toolPayload(report) as { report: { totals: { netIncome: number; income: number; expense: number }; cached: boolean } };
    assert.equal(reportPayload.report.totals.income, 100000);
    assert.equal(reportPayload.report.totals.expense, 40000);
    assert.equal(reportPayload.report.totals.netIncome, 60000);
    assert.equal(typeof reportPayload.report.cached, 'boolean');

    // Unsupported filters and repeated/non-string values are refused, not silently dropped.
    const badFilter = await mcp(base, token, {
      jsonrpc: '2.0', id: 201, method: 'tools/call',
      params: { name: 'ledgerflow_report_profit_and_loss', arguments: { labels: 'region:north' } },
    });
    const badFilterBody = rpcResult(badFilter);
    assert.equal(badFilterBody.isError, true, badFilter.text);
    assert.equal((badFilterBody.structuredContent as { error: { code: string } }).error.code, 'INVALID_INPUT');
    const repeatedDate = await mcp(base, token, {
      jsonrpc: '2.0', id: 202, method: 'tools/call',
      params: { name: 'ledgerflow_report_profit_and_loss', arguments: { startDate: ['2026-01-01', '2026-01-02'] } },
    });
    const repeatedBody = rpcResult(repeatedDate);
    assert.equal(repeatedBody.isError, true, repeatedDate.text);
    assert.equal((repeatedBody.structuredContent as { error: { code: string } }).error.code, 'INVALID_INPUT');

    const evidence = await mcp(base, token, {
      jsonrpc: '2.0', id: 21, method: 'tools/call',
      params: {
        name: 'ledgerflow_submit_evidence',
        arguments: {
          source: 'partner-upload', sourceRef: { externalId: 'mcp-inv-1', version: '1' }, vendorName: 'Northwind Supplies',
          date: '2026-03-15', dueDate: '2026-04-15', amountCents: 12500, currency: 'USD', idempotencyKey: 'mcp-evidence-0001',
        },
      },
    });
    assert.equal(evidence.status, 200, evidence.text);
    const evidencePayload = toolPayload(evidence);
    assert.ok((rpcResult(evidence).isError as boolean | undefined) !== true, evidence.text);
    evidenceId = String(evidencePayload.evidenceId);
    assert.match(evidenceId, /^ev_/);
    assert.equal(evidencePayload.duplicateStatus, 'new');
    assert.match(String(evidencePayload.statusUrl), /\/api\/v1\/agent\/v1\/status\//);

    const proposal = await mcp(base, token, {
      jsonrpc: '2.0', id: 22, method: 'tools/call',
      params: { name: 'ledgerflow_propose_bill', arguments: { evidenceId, accountId: `${ws}_exp`, idempotencyKey: 'mcp-proposal-0001' } },
    });
    assert.equal(proposal.status, 200, proposal.text);
    const proposalPayload = toolPayload(proposal);
    assert.equal(proposalPayload.status, 'success');
    assert.equal(proposalPayload.proposalStatus, 'awaiting_person_review');
    assert.match(String(proposalPayload.reviewUrl), /#sandbox-review/);
    assert.equal(String(proposalPayload.reviewUrl).includes('accept'), false);
    assert.equal((await db.collection('bills').where('workspaceId', '==', ws).get()).docs.length, 0, 'MCP never creates a live bill');
    assert.equal((await db.collection('journalEntries').where('workspaceId', '==', ws).get()).docs.length, 0);

    const statusList = await mcp(base, token, { jsonrpc: '2.0', id: 23, method: 'tools/call', params: { name: 'ledgerflow_list_status', arguments: { limit: 1 } } });
    const listPayload = toolPayload(statusList) as { items: Array<{ id: string }>; nextCursor: string | null };
    assert.equal(listPayload.items.length, 1);
    const statusGet = await mcp(base, token, { jsonrpc: '2.0', id: 24, method: 'tools/call', params: { name: 'ledgerflow_get_status', arguments: { id: evidenceId } } });
    const statusPayload = toolPayload(statusGet) as { reviewUrl?: string; kind: string };
    assert.equal(statusPayload.kind, 'proposal');
    assert.match(String(statusPayload.reviewUrl), /#sandbox-review/);

    const unknown = await mcp(base, token, { jsonrpc: '2.0', id: 25, method: 'tools/call', params: { name: 'ledgerflow_accept_bill', arguments: {} } });
    const unknownBody = rpcResult(unknown);
    assert.equal(unknownBody.isError, true);
    const unknownError = (unknownBody.structuredContent as { error: { code: string; correlationId: string } }).error;
    assert.equal(unknownError.code, 'NOT_FOUND');
    assert.ok(unknownError.correlationId);
  });

  test("TB-18: a proposal is a draft, so the books' own allowance stops it — with words, not an internal message", async () => {
    // the day's drafts are spent as far as these books are concerned, written as the counter row the service keeps
    const today = new Date().toISOString().slice(0, 10);
    await db.collection('agentDraftUsage').doc(ws).set({
      workspaceId: ws, day: today, dayCount: 500, minute: String(Math.floor(Date.now() / 60_000)), minuteCount: 0,
      firstImportDay: '2026-01-01',
    }, { merge: true });
    const evidence = await mcp(base, token, {
      jsonrpc: '2.0', id: 31, method: 'tools/call',
      params: { name: 'ledgerflow_submit_evidence', arguments: {
        source: 'partner-upload', sourceRef: { externalId: 'mcp-inv-limit', version: '1' }, vendorName: 'Northwind Supplies',
        date: '2026-03-15', dueDate: '2026-04-15', amountCents: 4200, currency: 'USD', idempotencyKey: 'mcp-evidence-limit',
      } },
    });
    assert.equal(evidence.status, 200, evidence.text);
    const limited = await mcp(base, token, {
      jsonrpc: '2.0', id: 32, method: 'tools/call',
      params: { name: 'ledgerflow_propose_bill', arguments: { evidenceId: String(toolPayload(evidence).evidenceId), accountId: `${ws}_exp`, idempotencyKey: 'mcp-proposal-limit' } },
    });
    const body = rpcResult(limited);
    assert.equal(body.isError, true, limited.text);
    const error = (body.structuredContent as { error: { code: string; message: string } }).error;
    assert.equal(error.code, 'DRAFT_DAILY_LIMIT');
    assert.match(error.message, /drafts/i);
    assert.doesNotMatch(error.message, /undefined|null|\[object/, 'no internal words reach the person');
    // nothing was proposed and nothing was written into the books
    assert.equal((await db.collection('bills').where('workspaceId', '==', ws).get()).docs.length, 0);
  });

  test('a minimal-read grant lists only read tools and refuses evidence through MCP', async () => {
    const consented = await consentAgentGrant(db, ws, { uid: owner }, {
      clientId: 'mcp-read-only', clientName: 'MCP Read Only', purpose: 'Read only MCP client',
      fields: ['totals'], sources: ['partner-upload'], expiresInDays: 30,
    });
    const tokens = await exchangeAgentGrantCode(db, { grantId: consented.grant.id, clientId: 'mcp-read-only', code: consented.authorizationCode });
    const listed = await mcp(base, tokens.access_token, { jsonrpc: '2.0', id: 30, method: 'tools/list' }, { 'mcp-protocol-version': '2025-06-18' });
    const names = (rpcResult(listed).tools as Array<{ name: string }>).map(tool => tool.name);
    assert.deepEqual(names, ['ledgerflow_capabilities', 'ledgerflow_report_profit_and_loss', 'ledgerflow_report_balance_sheet', 'ledgerflow_report_trial_balance', 'ledgerflow_report_cash_flow', 'ledgerflow_list_status', 'ledgerflow_get_status', 'ledgerflow_save_progress']);
    const evidence = await mcp(base, tokens.access_token, {
      jsonrpc: '2.0', id: 31, method: 'tools/call',
      params: { name: 'ledgerflow_submit_evidence', arguments: { source: 'partner-upload', sourceRef: { externalId: 'x' }, vendorName: 'X', date: '2026-03-15', amountCents: 1, currency: 'USD' } },
    });
    const errorBody = rpcResult(evidence);
    assert.equal(errorBody.isError, true);
    assert.equal((errorBody.structuredContent as { error: { code: string } }).error.code, 'OPERATION_NOT_GRANTED');
  });

  test('owner revocation stops the existing MCP token and refresh token; the existing client stays up', async () => {
    const revoked = await revokeAgentGrant(db, ws, grantId, { uid: owner });
    assert.equal(revoked.status, 'revoked');
    const afterRevoke = await mcp(base, token, {
      jsonrpc: '2.0', id: 40, method: 'tools/call', params: { name: 'ledgerflow_report_profit_and_loss', arguments: {} },
    });
    assert.equal(afterRevoke.status, 401, afterRevoke.text);
    assert.equal((afterRevoke.json as { code?: string }).code, 'AGENT_GRANT_REVOKED');
    const refresh = await fetch(`${base}${PARTNER_API_BASE}/oauth/token`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
        grant_type: 'refresh_token', grant_id: grantId, client_id: 'mcp-partner', refresh_token: refreshToken,
      }),
    });
    assert.equal(refresh.status, 401, await refresh.clone().text());
    assert.equal(((await refresh.json()) as { code?: string }).code, 'AGENT_GRANT_REVOKED');

    const personReport = await fetch(`${base}/api/v1/reports/profit-and-loss?workspaceId=${ws}`, { headers: { Authorization: `Bearer ${ownerToken}`, 'X-LedgerFlow-Request': '1' } });
    assert.equal(personReport.status, 200);
    assert.equal(((await personReport.json()) as { netIncome: number }).netIncome, 60000);
  });
});
