/** The daily round partner door: it needs books.read over HTTP and MCP and leaks no bank line without it. */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { Server } from 'node:http';
import { after, before, describe, test } from 'node:test';
import {
  insertUser, makeAccount, makeWorkspace, mintJwt, restoreEnv, saveEnv, setTestEnv, startServer,
  type CreateApp, type Db,
} from './helpers/secHarness';
import { partnerApi as api, partnerErrorCode as errorCode, partnerPkce as pkce } from './helpers/partnerApi';

const hasDb = Boolean(process.env.LF_TEST_DATABASE_URL);

describe('Daily round partner scope', { skip: !hasDb && 'needs LF_TEST_DATABASE_URL' }, () => {
  const tag = crypto.randomBytes(4).toString('hex');
  const ws = `ws_dr_${tag}`;
  const owner = crypto.randomUUID();
  let server: Server | undefined;
  let createApp: CreateApp | undefined;
  let savedEnv: Record<string, string | undefined> = {};
  let db: Db;
  let base = '';
  let ownerToken = '';

  before(async () => {
    savedEnv = saveEnv();
    const savedRate = process.env.LF_AGENT_RATE_LIMIT_PER_MIN;
    const savedPoolMax = process.env.PG_POOL_MAX;
    setTestEnv('dailyroundscope');
    process.env.PG_POOL_MAX = '5';
    process.env.SESSION_SECRET = 'test-daily-round-scope-session-secret-00000001';
    process.env.LF_AGENT_RATE_LIMIT_PER_MIN = '1000';
    savedEnv = { ...savedEnv, LF_AGENT_RATE_LIMIT_PER_MIN: savedRate };
    if (savedPoolMax !== undefined) savedEnv.PG_POOL_MAX = savedPoolMax;
    const { getDb } = await import('../server/db/firestore');
    const appModule = await import('../../server');
    db = getDb();
    await insertUser(db, owner, `owner_${tag}@dailyroundscope.test`);
    await makeWorkspace(db, ws, 'Daily round scope books', owner, { [owner]: 'owner' });
    await makeAccount(db, `${ws}_cash`, ws, '1000', 'Cash', 'asset', 'Cash');
    ownerToken = await mintJwt(owner, `owner_${tag}@dailyroundscope.test`);
    createApp = appModule.createApp;
    ({ server } = await startServer(createApp));
    base = `http://127.0.0.1:${(server!.address() as { port: number }).port}`;
  });

  after(async () => {
    if (server) await new Promise<void>(resolve => server!.close(() => resolve()));
    if (savedEnv.PG_POOL_MAX === undefined) delete process.env.PG_POOL_MAX;
    restoreEnv(savedEnv);
    if (!db) return;
    for (const table of ['agentEvidence', 'agentGrants', 'agentClients', 'chartAccounts', 'transactions', 'auditLogs', 'workspaces']) {
      await db.pool.query(`delete from public."${table}" where workspace_id = $1 or id = $1`, [ws]).catch(() => {});
    }
    await db.terminate().catch(() => {});
  });

  async function connect(clientId: string, operations: string[]): Promise<string> {
    const { verifier, challenge } = pkce();
    const consent = await api(base, 'POST', `/api/v1/workspaces/${ws}/connected-apps`, ownerToken, {
      clientId, clientName: `${clientId} app`, clientVersion: '1.0.0',
      purpose: 'Accounts payable assistant', fields: ['totals'], sources: ['partner-upload'],
      expiresInDays: 30, codeChallenge: challenge, codeChallengeMethod: 'S256', operations,
    });
    assert.equal(consent.status, 201, consent.text);
    const body = consent.json as { grant: { id: string }; authorizationCode: string };
    const tokenResponse = await fetch(`${base}/api/v1/agent/v1/oauth/token`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        grant_type: 'authorization_code', grant_id: body.grant.id, client_id: clientId,
        code: body.authorizationCode, code_verifier: verifier,
      }),
    });
    const tokenText = await tokenResponse.text();
    assert.equal(tokenResponse.status, 200, tokenText);
    return (JSON.parse(tokenText) as { access_token: string }).access_token;
  }

  test('the daily round needs books.read over HTTP and MCP and leaks no bank line without it', async () => {
    const token = await connect('round-read-app', ['drafts.prepare']);
    const lineId = `${ws}_round_line`;
    await db.collection('bankLines').doc(lineId).set({
      id: lineId, workspaceId: ws, date: '2026-12-28', description: 'SECRET BANK LINE', status: 'pending',
      amountCents: -1234, currency: 'USD', accountId: `${ws}_cash`,
    });
    try {
      const round = await api(base, 'POST', '/api/v1/agent/v1/daily-round', token);
      assert.equal(round.status, 403, round.text);
      assert.equal(errorCode(round), 'OPERATION_NOT_GRANTED');
      assert.doesNotMatch(round.text, /SECRET BANK LINE/);
      const response = await api(base, 'POST', '/api/v1/agent/v1/mcp', token, { jsonrpc: '2.0', id: 'round', method: 'tools/call', params: { name: 'ledgerflow_daily_round', arguments: {} } }, { Accept: 'application/json, text/event-stream' });
      assert.equal(response.status, 200, response.text);
      assert.equal((response.json as { result?: { structuredContent?: { error?: { code?: string } } } }).result?.structuredContent?.error?.code, 'OPERATION_NOT_GRANTED');
      assert.doesNotMatch(response.text, /SECRET BANK LINE/);
      const state = (await db.collection('workspaces').doc(ws).get()).data()?.scheduledWorkflows as { dailyRoundState?: { current?: unknown } } | undefined;
      assert.equal(state?.dailyRoundState?.current, undefined, 'no round started without the read permission');
    } finally {
      await db.collection('bankLines').doc(lineId).delete();
    }
  });

  test('a partner with permission cannot read the round of a company outside its scope', async () => {
    const token = await connect('round-company-app', ['drafts.prepare', 'books.read']);
    await db.collection('workspaces').doc(ws).update({
      assistantWorldScope: 'world-north', dimensions: [{ id: 'world', name: 'Company', isWorld: true }],
    });
    const northId = `${ws}_round_north`;
    const southId = `${ws}_round_south`;
    const baseLine = (id: string, description: string, world: string, amountCents: number) => ({
      id, workspaceId: ws, date: '2026-12-28', description, status: 'pending',
      amountCents, currency: 'USD', accountId: `${ws}_cash`, dimensions: { world },
    });
    await db.collection('bankLines').doc(northId).set(baseLine(northId, 'NORTH CO PRIVATE PAYMENT', 'world-north', -1000));
    await db.collection('bankLines').doc(southId).set(baseLine(southId, 'SOUTH CO SECRET PAYMENT', 'world-south', -2000));
    try {
      const round = await api(base, 'POST', '/api/v1/agent/v1/daily-round', token);
      assert.equal(round.status, 200, round.text);
      assert.match(round.text, /NORTH CO PRIVATE PAYMENT/);
      assert.doesNotMatch(round.text, /SOUTH CO SECRET PAYMENT/);
      const response = await api(base, 'POST', '/api/v1/agent/v1/mcp', token, { jsonrpc: '2.0', id: 'round-company', method: 'tools/call', params: { name: 'ledgerflow_daily_round', arguments: {} } }, { Accept: 'application/json, text/event-stream' });
      assert.equal(response.status, 200, response.text);
      assert.match(response.text, /NORTH CO PRIVATE PAYMENT/);
      assert.doesNotMatch(response.text, /SOUTH CO SECRET PAYMENT/);
    } finally {
      await db.collection('bankLines').doc(northId).delete();
      await db.collection('bankLines').doc(southId).delete();
    }
  });
});
