/**
 * A connection key (owner, 25 Dec 2026): an app that cannot open our sign-in page, only take a key. Live, Freebuff got 401 and
 * the owner could never press Allow. The key reads what was ticked, and Revoke, its end, or its person leaving stop it at once.
 */
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { Server } from 'node:http';
import { SignJWT } from 'jose';
import { insertUser, makeAccount, makeApiKey, makeWorkspace, mintJwt, restoreEnv, saveEnv, setTestEnv, startServer, type CreateApp, type Db } from './helpers/secHarness';
import { partnerApi as api, partnerErrorCode as errorCode } from './helpers/partnerApi';

describe('a connection key', { skip: !process.env.LF_TEST_DATABASE_URL && 'needs LF_TEST_DATABASE_URL' }, () => {
  const tag = crypto.randomBytes(4).toString('hex');
  const ws = `ws_ck_${tag}`, other = `ws_cko_${tag}`;
  const owner = crypto.randomUUID(), keeper = crypto.randomUUID(), partner = crypto.randomUUID();
  let server: Server | undefined, db: Db, base = '', ownerToken = '', keeperToken = '', partnerToken = '';
  let savedEnv: Record<string, string | undefined> = {};
  before(async () => {
    savedEnv = { ...saveEnv(), LF_AGENT_RATE_LIMIT_PER_MIN: process.env.LF_AGENT_RATE_LIMIT_PER_MIN };
    setTestEnv('connkey');
    process.env.SESSION_SECRET = 'test-connection-key-session-secret-000000000001';
    process.env.LF_AGENT_RATE_LIMIT_PER_MIN = '1000';
    const { getDb } = await import('../server/db/firestore');
    const { createApp } = await import('../../server') as { createApp: CreateApp };
    db = getDb();
    for (const [uid, who] of [[owner, 'owner'], [keeper, 'keeper'], [partner, 'partner']] as const) await insertUser(db, uid, `${who}_${tag}@connkey.test`);
    for (const id of [ws, other]) {
      await makeWorkspace(db, id, 'Key Books', owner, { [owner]: 'owner', [keeper]: 'bookkeeper', [partner]: 'owner' });
      await makeAccount(db, `${id}_rev`, id, '4000', 'Services Income', 'revenue', 'Income');
      await makeAccount(db, `${id}_cash`, id, '1000', 'Cash', 'asset', 'Cash');
      await db.collection('transactions').doc(`${id}_t`).set({ id: `${id}_t`, workspaceId: id, date: '2026-03-10', status: 'completed', description: 'March',
        lines: [{ accountId: `${id}_rev`, amountCents: -70000 }, { accountId: `${id}_cash`, amountCents: 70000 }] });
    }
    [ownerToken, keeperToken, partnerToken] = await Promise.all([mintJwt(owner, `owner_${tag}@connkey.test`), mintJwt(keeper, `keeper_${tag}@connkey.test`), mintJwt(partner, `partner_${tag}@connkey.test`)]);
    ({ server } = await startServer(createApp));
    base = `http://127.0.0.1:${(server!.address() as { port: number }).port}`;
  });
  after(async () => {
    if (server) await new Promise<void>(resolve => server!.close(() => resolve()));
    restoreEnv(savedEnv);
    if (!db) return;
    for (const table of ['agentGrants', 'agentClients', 'apiKeys', 'notifications', 'chartAccounts', 'transactions', 'auditLogs', 'workspaces']) {
      await db.pool.query(`delete from public."${table}" where workspace_id = any($1) or id = any($1)`, [[ws, other]]).catch(() => {});
    }
    await db.terminate().catch(() => {});
  });

  const keys = (id = ws) => `/api/v1/workspaces/${id}/connected-apps`;
  const ask = (body: Record<string, unknown>, token = ownerToken, id = ws) => api(base, 'POST', keys(id), token, { connectionKey: body });
  const make = async (body: Record<string, unknown> = {}, token = ownerToken) => {
    const answer = await ask({ name: 'Reader app', ...body }, token);
    assert.equal(answer.status, 201, answer.text);
    return answer.json as { key: string; grant: { id: string; clientId: string; operations: string[]; expiresAt: string; oauthFlow: string } };
  };
  /** As an app does: the key as bearer token at the assistant address. */
  const mcp = async (key: string, method = 'tools/call', params: unknown = { name: 'ledgerflow_report_profit_and_loss', arguments: { startDate: '2026-01-01', endDate: '2026-12-31' } }) => {
    const response = await fetch(`${base}/api/v1/agent/v1/mcp`, { method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', 'MCP-Protocol-Version': '2025-06-18' } });
    return { status: response.status, text: await response.text() };
  };

  test('an app that only takes a key connects, sees its tools and reads a report', { timeout: 60_000 }, async () => {
    const { key, grant } = await make();
    assert.match(key, /^lfk_grant_[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}$/);
    assert.deepEqual(grant.operations, ['capabilities.read', 'reports.read', 'status.read'], 'reading only unless more is ticked');
    assert.ok(Math.abs(Date.parse(grant.expiresAt) - Date.now() - 30 * 86_400_000) < 60_000);
    const hello = await mcp(key, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'key-app', version: '1' } });
    assert.equal(hello.status, 200, hello.text);
    assert.match((await mcp(key, 'tools/list', {})).text, /ledgerflow_report_profit_and_loss/);
    const report = await mcp(key);
    assert.equal(report.status, 200, report.text);
    assert.match(report.text, /70000/);
    assert.equal((await api(base, 'POST', '/api/v1/agent/v1/books/list', key, { collection: 'transactions' })).status, 403, 'what was not ticked is refused');
  });

  test('the key is shown once: not in the list, the history or the database', async () => {
    const { key, grant } = await make({ name: 'Once' });
    const secret = key.split('.')[1];
    const list = await api(base, 'GET', `/api/v1/workspaces/${ws}/connected-apps`, ownerToken);
    assert.match(list.text, new RegExp(grant.id));
    const saved = await db.pool.query(`select (select string_agg(data::text, '') from public."agentGrants" where workspace_id = $1) as grants,
      (select string_agg(data::text, '') from public."agentClients" where workspace_id = $1) as clients, (select string_agg(data::text, '') from public."auditLogs" where workspace_id = $1) as history`, [ws]);
    for (const text of [list.text, ...Object.values(saved.rows[0] as Record<string, string>)]) assert.ok(text.length > 10 && !text.includes(secret));
    assert.doesNotMatch(list.text, /keyHash/);
    assert.match((saved.rows[0] as { history: string }).history, /AGENT_KEY_CREATED/);
  });

  test('Revoke stops it at the next request; so do its end and its person leaving the books', { timeout: 60_000 }, async () => {
    const first = await make({ name: 'Revoked' });
    assert.equal((await mcp(first.key)).status, 200);
    assert.equal((await api(base, 'DELETE', `/api/v1/workspaces/${ws}/connected-apps/${first.grant.id}`, ownerToken)).status, 200);
    assert.equal((await mcp(first.key)).status, 401);

    const ended = await make({ name: 'Ended', expiresInDays: 1 });
    await db.collection('agentGrants').doc(ended.grant.id).update({ expiresAt: new Date(Date.now() - 1000).toISOString() });
    assert.equal((await mcp(ended.key)).status, 401);

    const theirs = await make({ name: 'Theirs' }, partnerToken);
    assert.equal((await mcp(theirs.key)).status, 200);
    const books = db.collection('workspaces').doc(ws);
    const { members, roles } = (await books.get()).data() as { members: string[]; roles: Record<string, string> };
    await books.update({ members: members.filter(uid => uid !== partner), roles: { ...roles, [partner]: 'none' } });
    const left = await mcp(theirs.key);
    await books.update({ members, roles });
    assert.ok([401, 403].includes(left.status), left.text);
  });

  test('it follows its person: a former owner who may only look reads totals and no more; suspended books and a disabled app are closed', { timeout: 60_000 }, async () => {
    const books = db.collection('workspaces').doc(ws);
    const { roles } = (await books.get()).data() as { roles: Record<string, string> };
    const { key, grant } = await make({ name: 'Lower', operations: ['reports.read', 'books.read'] }, partnerToken);
    const list = () => api(base, 'POST', '/api/v1/agent/v1/books/list', key, { collection: 'transactions' });
    assert.equal((await list()).status, 200);
    await books.update({ roles: { ...roles, [partner]: 'viewer' } });
    const asViewer = [(await mcp(key)).status, (await list()).status];
    await books.update({ roles });
    assert.deepEqual(asViewer, [200, 403]);

    await books.update({ concurrentUserLimit: 0 });
    const frozen = [(await mcp(key)).status, (await ask({ name: 'x' }, ownerToken)).status];
    await books.update({ concurrentUserLimit: null, status: 'pending_deletion' });
    const leaving = (await ask({ name: 'x' }, ownerToken)).status;
    await books.update({ status: 'active' });
    assert.deepEqual([...frozen, leaving], [403, 403, 409]);
    assert.equal((await mcp(key)).status, 200);

    const again = await api(base, 'POST', `/api/v1/workspaces/${ws}/connected-apps`, partnerToken, { clientId: grant.clientId, clientName: 'Lower', purpose: 'Consent by code', operations: ['drafts.record'] });
    assert.equal(again.status, 201, again.text);
    assert.equal((await mcp(key)).status, 401, 'consent by code for the same app ends the key; it never widens it');
    const disabled = await make({ name: 'Off' });
    await db.pool.query(`update public."agentClients" set data = data || '{"status":"disabled"}' where workspace_id = $1 and client_id = $2`, [ws, disabled.grant.clientId]);
    assert.equal((await mcp(disabled.key)).status, 401);
  });

  test('the owners are told of a new key, and the word before it may be in small letters', async () => {
    const { key } = await make({ name: 'Told to owners' });
    const told = await db.pool.query(`select data::text as t from public."notifications" where workspace_id = $1`, [ws]);
    const text = told.rows.map(row => (row as { t: string }).t).join('\n');
    assert.match(text, /connection key/);
    assert.ok(!text.includes(key.split('.')[1]));
    const small = await fetch(`${base}/api/v1/agent/v1/capabilities`, { headers: { Authorization: `bearer ${key}` } });
    assert.equal(small.status, 200);
  });

  test('at most twenty at once, also when asked for together; a revoked one makes room', { timeout: 60_000 }, async () => {
    const live = async () => (await db.pool.query(`select id from public."agentGrants" where workspace_id = $1 and status = 'active' and data->>'oauthFlow' = 'connection_key'`, [other])).rows as Array<{ id: string }>;
    const answers = [];
    for (let i = 0; i < 5; i += 1) answers.push(...await Promise.all(Array.from({ length: 5 }, (_, k) => ask({ name: `K${i}${k}` }, ownerToken, other))));
    assert.equal((await live()).length, 20, answers.map(row => row.status).join());
    assert.ok(answers.every(row => row.status === 201 || errorCode(row) === 'KEY_LIMIT'), answers.map(row => row.text.slice(0, 80)).join('\n'));
    await api(base, 'DELETE', `/api/v1/workspaces/${other}/connected-apps/${(await live())[0].id}`, ownerToken);
    assert.equal((await ask({ name: 'Again' }, ownerToken, other)).status, 201);
  });

  test('a changed, cut or made-up key is refused, and no key opens anything but the assistant address', async () => {
    const { key, grant } = await make({ name: 'Exact' });
    const wrong = `${key.slice(0, -1)}${key.endsWith('A') ? 'B' : 'A'}`;
    for (const bad of [wrong, key.slice(0, -5), `${key}x`, `lfk_${grant.id}.${'A'.repeat(43)}`, 'lfk_', key.replace('lfk_', 'lfp_')]) assert.equal((await mcp(bad)).status, 401, bad);
    for (const path of [`/api/v1/workspaces/${ws}/connected-apps`, `/api/v1/transactions?workspaceId=${ws}`]) {
      assert.ok([401, 403].includes((await api(base, 'GET', path, key)).status), path);
    }
    const token = await fetch(`${base}/api/v1/agent/v1/oauth/token`, { method: 'POST', body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: key }) });
    assert.ok(token.status >= 400, 'it cannot be changed into another credential');
  });

  test('a key that somebody pastes in a chat or that reaches a log is taken out', async () => {
    const { redactSecrets } = await import('../server/services/conversationMemory');
    const { redactForLogs } = await import('../lib/logRedaction');
    const { key } = await make({ name: 'Pasted' });
    for (const clean of [redactSecrets, redactForLogs]) {
      const text = clean(`why does ${key} not work?`);
      assert.ok(!text.includes(key.split('.')[1]) && !text.includes('lfk_grant'), text);
      assert.match(text, /^why does .+ not work\?$/);
    }
  });

  test('only an owner who signed in lately makes one, and never one that records by itself', async () => {
    assert.equal((await ask({ name: 'x' }, keeperToken)).status, 403);
    const apiKey = await makeApiKey(db, `lf_id_${ws}_key`, ws, owner, ['read:transactions', 'write:workspaces']);
    assert.equal((await api(base, 'GET', `/api/v1/transactions?workspaceId=${ws}`, apiKey)).status, 200, 'the API key itself works');
    assert.ok([401, 403].includes((await ask({ name: 'x' }, apiKey)).status));
    const hourAgo = Math.floor(Date.now() / 1000) - 3600;
    const old = await new SignJWT({ email: `owner_${tag}@connkey.test`, email_verified: true, aal: 'aal2', role: 'authenticated', user_metadata: { email_verified: true }, auth_time: hourAgo, amr: [{ method: 'password', timestamp: hourAgo }] })
      .setProtectedHeader({ alg: 'HS256' }).setSubject(owner).setIssuedAt().setExpirationTime('1h').setAudience('authenticated').setIssuer(`${process.env.SUPABASE_URL}/auth/v1`)
      .sign(new TextEncoder().encode(process.env.SUPABASE_JWT_SECRET!));
    const late = await ask({ name: 'x' }, old);
    assert.equal(errorCode(late), 'RECENT_SIGN_IN_REQUIRED', late.text);
    for (const body of [{ name: 'x', operations: ['drafts.record'] }, { name: ' ' }, { name: 'x', expiresInDays: 91 }, { name: 'x', keyHash: 'a' }]) {
      assert.equal((await ask(body)).status, 400, JSON.stringify(body));
    }
    const { grant } = await make({ name: 'Prepares', operations: ['drafts.prepare'] });
    const alone = await api(base, 'PATCH', `/api/v1/workspaces/${ws}/connected-apps/${grant.id}/recording`, ownerToken, { mode: 'record_alone', enabled: true, askAboveCents: 1000 });
    assert.equal(alone.status, 409, alone.text);
  });
});
