/**
 * An outside assistant connects the way real ones do: with the official MCP client library, knowing only the
 * address of the assistant endpoint. It must find the sign-in page by itself, register, get a code from the
 * consent step, swap it for tokens and call a tool. Before this test each side was only checked against our own
 * idea of the protocol, and a real client stopped at the first step.
 */
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { Server } from 'node:http';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { UnauthorizedError, type OAuthClientProvider } from '@modelcontextprotocol/sdk/client/auth.js';
import type { OAuthClientInformationMixed, OAuthTokens } from '@modelcontextprotocol/sdk/shared/auth.js';
import { insertUser, makeAccount, makeWorkspace, mintJwt, restoreEnv, saveEnv, setTestEnv, startServer, type CreateApp, type Db } from './helpers/secHarness';

const hasDb = Boolean(process.env.LF_TEST_DATABASE_URL);
const REDIRECT = 'http://127.0.0.1:49152/callback';

/** What a desktop or web assistant keeps between steps. */
class Assistant implements OAuthClientProvider {
  info?: OAuthClientInformationMixed; saved?: OAuthTokens; verifier = ''; signInPage?: URL;
  readonly redirectUrl = REDIRECT;
  get clientMetadata() {
    return {
      client_name: 'Test Assistant', redirect_uris: [REDIRECT], grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'],
      token_endpoint_auth_method: 'none', client_uri: 'https://assistant.example', scope: 'offline_access capabilities.read reports.read status.read',
      software_id: 'test-assistant', policy_uri: 'https://assistant.example/privacy',
    };
  }
  clientInformation() { return this.info; }
  saveClientInformation(info: OAuthClientInformationMixed) { this.info = info; }
  tokens() { return this.saved; }
  saveTokens(tokens: OAuthTokens) { this.saved = tokens; }
  redirectToAuthorization(url: URL) { this.signInPage = url; }
  saveCodeVerifier(verifier: string) { this.verifier = verifier; }
  codeVerifier() { return this.verifier; }
}

describe('an outside assistant connects with the official MCP client (PostgreSQL)', { skip: !hasDb && 'needs LF_TEST_DATABASE_URL' }, () => {
  const tag = crypto.randomBytes(4).toString('hex');
  const ws = `ws_sdk_${tag}`;
  const owner = crypto.randomUUID();
  let db: Db; let server: Server | undefined; let base = ''; let ownerToken = '';
  let savedEnv: Record<string, string | undefined> = {};
  const assistant = new Assistant();

  before(async () => {
    savedEnv = { ...saveEnv(), APP_URL: process.env.APP_URL };
    setTestEnv('assistantsdk');
    process.env.SESSION_SECRET = 'test-assistant-sdk-session-secret-000000000000000001';
    const { getDb } = await import('../server/db/firestore');
    const { createApp } = await import('../../server') as { createApp: CreateApp };
    db = getDb();
    await insertUser(db, owner, `owner_${tag}@assistantsdk.test`);
    await makeWorkspace(db, ws, 'Assistant Books', owner, { [owner]: 'owner' });
    await makeAccount(db, `${ws}_rev`, ws, '4000', 'Services Income', 'revenue', 'Income');
    ownerToken = await mintJwt(owner, `owner_${tag}@assistantsdk.test`);
    ({ server } = await startServer(createApp));
    base = `http://127.0.0.1:${(server!.address() as { port: number }).port}`;
    process.env.APP_URL = base;
  });
  after(async () => {
    if (server) await new Promise<void>(resolve => server!.close(() => resolve()));
    restoreEnv(savedEnv);
    if (!db) return;
    for (const table of ['agentGrants', 'agentClients', 'chartAccounts', 'auditLogs', 'workspaces']) {
      await db.pool.query(`delete from public."${table}" where workspace_id = $1 or id = $1`, [ws]).catch(() => {});
    }
    await db.pool.query(`delete from public."agentClients" where data->>'clientId' = $1`, [assistant.info?.client_id ?? '']).catch(() => {});
    await db.terminate().catch(() => {});
  });
  const transport = () => new StreamableHTTPClientTransport(new URL(`${base}/api/v1/agent/v1/mcp`), { authProvider: assistant });
  const consent = async (page: URL, extra: Record<string, unknown> = {}) => {
    const response = await fetch(`${base}/api/v1/agent/v1/oauth/authorize`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ownerToken}`, 'X-LedgerFlow-Request': '1' },
      body: JSON.stringify({ workspaceId: ws, clientId: page.searchParams.get('client_id'), redirectUri: page.searchParams.get('redirect_uri'),
        codeChallenge: page.searchParams.get('code_challenge'), codeChallengeMethod: 'S256', scope: page.searchParams.get('scope') ?? '', ...extra }),
    });
    const body = await response.json() as { redirectUrl?: string };
    assert.equal(response.status, 200, JSON.stringify(body));
    return new URL(body.redirectUrl!);
  };

  test('the first call without a credential says where to sign in', async () => {
    const response = await fetch(`${base}/api/v1/agent/v1/mcp`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Origin: 'https://assistant.example' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
    });
    assert.equal(response.status, 401);
    assert.match(response.headers.get('www-authenticate') ?? '', /^Bearer resource_metadata="http.+\/\.well-known\/oauth-protected-resource\/api\/v1\/agent\/v1\/mcp"$/);
  });

  test('the address the owner copies in Settings is letter by letter the one the sign-in page names', async () => {
    process.env.APP_URL = 'https://books.example/';
    try {
      const listed = await (await fetch(`${base}/api/v1/workspaces/${ws}/connected-apps`, { headers: { Authorization: `Bearer ${ownerToken}` } })).json() as { assistantAddress: string };
      const named = await (await fetch(`${base}/.well-known/oauth-protected-resource/api/v1/agent/v1/mcp`)).json() as { resource: string };
      assert.equal(listed.assistantAddress, 'https://books.example/api/v1/agent/v1/mcp');
      assert.equal(named.resource, listed.assistantAddress);
    } finally { process.env.APP_URL = base; }
  });

  test('it finds the sign-in page, registers, signs in and reads a report', async () => {
    const waiting = new Client({ name: 'test-assistant', version: '1.0.0' });
    const first = transport();
    await assert.rejects(waiting.connect(first), UnauthorizedError);
    const page = assistant.signInPage!;
    assert.equal(page.origin + page.pathname, `${base}/oauth/authorize`);
    assert.equal(page.searchParams.get('client_id'), assistant.info!.client_id);

    const back = await consent(page);
    assert.equal(back.origin + back.pathname, REDIRECT);
    await first.finishAuth(back.searchParams.get('code')!);
    assert.equal(assistant.saved?.token_type, 'Bearer');
    assert.equal(assistant.saved?.scope, assistant.signInPage!.searchParams.get('scope'), 'one text, as OAuth writes it');

    const client = new Client({ name: 'test-assistant', version: '1.0.0' });
    await client.connect(transport());
    const tools = (await client.listTools()).tools.map(tool => tool.name);
    assert.ok(tools.includes('ledgerflow_report_profit_and_loss'));
    const answer = await client.callTool({ name: 'ledgerflow_report_profit_and_loss', arguments: { startDate: '2026-01-01', endDate: '2026-12-31' } });
    assert.ok(!answer.isError, JSON.stringify(answer));
    await client.close();
  });

  test('an expired pass is renewed by itself; a spent renewal answers invalid_grant', async () => {
    const spent = assistant.saved!.refresh_token!;
    assistant.saved = { ...assistant.saved!, access_token: 'lfp_broken' };
    const client = new Client({ name: 'test-assistant', version: '1.0.0' });
    await client.connect(transport());
    assert.notEqual(assistant.saved!.refresh_token, spent);
    await client.close();
    const again = await fetch(`${base}/api/v1/agent/v1/oauth/token`, {
      method: 'POST', body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: spent, client_id: assistant.info!.client_id }),
    });
    assert.equal(again.status, 400);
    assert.equal((await again.json() as { error?: string }).error, 'invalid_grant');
  });

  test('a code only works for the address it was approved for, and an unregistered address is refused', async () => {
    const verifier = crypto.randomBytes(48).toString('base64url');
    const page = new URL(assistant.signInPage!);
    page.searchParams.set('code_challenge', crypto.createHash('sha256').update(verifier).digest('base64url'));
    const code = (await consent(page)).searchParams.get('code')!;
    const swap = (redirect: string) => fetch(`${base}/api/v1/agent/v1/oauth/token`, {
      method: 'POST', body: new URLSearchParams({ grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: redirect, client_id: assistant.info!.client_id }),
    });
    assert.equal((await swap('https://other.example/callback')).status, 400);
    assert.equal((await swap(REDIRECT)).status, 200);
    const info = (redirect: string) => fetch(`${base}/api/v1/agent/v1/oauth/client?${new URLSearchParams({ client_id: assistant.info!.client_id, redirect_uri: redirect })}`);
    assert.equal((await info('http://127.0.0.1:50999/callback')).status, 200, 'another port of the same computer');
    assert.equal((await info('http://127.0.0.1:50999/other')).status, 400);
    assert.equal((await info('https://127.0.0.1.example/callback')).status, 400);
  });

  test('a registration nobody approved goes after thirty days; the approved one stays', async () => {
    const { registerOAuthClient, removeUnusedOAuthClients, getOAuthClient } = await import('../server/auth/agentOAuth');
    const later = Date.now() + 31 * 86_400_000;
    const unused = await registerOAuthClient(db, { client_name: 'Never used', redirect_uris: ['https://assistant.example/callback'] });
    await removeUnusedOAuthClients(db);
    assert.ok(await getOAuthClient(db, unused.clientId), 'a fresh registration stays');
    assert.ok(await removeUnusedOAuthClients(db, later) >= 1);
    await assert.rejects(getOAuthClient(db, unused.clientId));
    assert.ok(await getOAuthClient(db, assistant.info!.client_id));
  });

  test('the long text an app sends along comes back exactly (Gemini, live on 25 Dec 2026: "Allow" answered 400)', async () => {
    for (const state of ['A1-_.~'.repeat(240), `${'x+/= %&#?é'.repeat(790)}end`]) {
      const back = await consent(assistant.signInPage!, { state });
      assert.equal(back.searchParams.get('state'), state);
      assert.ok(back.searchParams.get('code'));
    }
    const endless = await fetch(`${base}/api/v1/agent/v1/oauth/authorize`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ownerToken}`, 'X-LedgerFlow-Request': '1' },
      body: JSON.stringify({ workspaceId: ws, clientId: assistant.info!.client_id, redirectUri: REDIRECT, codeChallenge: 'a'.repeat(43), state: 'x'.repeat(8001) }),
    });
    assert.equal(endless.status, 400);
  });
});
