/**
 * Owner, 25 Dec 2026: what a connected app may do is changed in Settings without connecting it again, and a new ability
 * reaches it by how risky it is: a safe one by itself where the owner chose so, any other only when the owner allows it.
 */
import { after, before, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { Server } from 'node:http';
import { insertUser, makeApiKey, makeWorkspace, mintJwt, restoreEnv, saveEnv, setTestEnv, startServer, type CreateApp, type Db } from './helpers/secHarness';
import { partnerApi as api, partnerErrorCode as errorCode } from './helpers/partnerApi';
import { consentAgentGrant, exchangeAgentGrantCode, refreshAgentGrantToken, type AgentGrantRecord } from '../server/auth/agentGrant';
import { bringNewAbilities } from '../server/services/agentPermissions';
import { newOperationsFor, PARTNER_OPERATION_NAMES, PARTNER_OPERATION_RISK, PARTNER_WORK_KINDS, type PartnerGrantPublic, type PartnerOperation } from '../lib/agentPartnerContract';

const NOT_SALES = PARTNER_WORK_KINDS.filter(kind => kind !== 'sales');
const BEFORE: PartnerOperation[] = ['capabilities.read', 'reports.read', 'status.read'];

test('only what changes nothing in the books and shows nothing of them is called safe', () => {
  assert.deepEqual(PARTNER_OPERATION_NAMES.filter(name => PARTNER_OPERATION_RISK[name] === 'safe'), ['capabilities.read', 'support.report', 'status.read']);
  assert.deepEqual(newOperationsFor({ operations: BEFORE, oauthFlow: 'authorization_code_pkce' }), ['setup.prepare', 'support.report', 'files.upload', 'bank.import'], 'connected before these existed: offered, off until asked');
  assert.deepEqual(newOperationsFor({ operations: BEFORE, seenOperations: [...PARTNER_OPERATION_NAMES], oauthFlow: 'authorization_code_pkce' }), [], 'left out on purpose');
  assert.equal(newOperationsFor({ operations: [], seenOperations: [], oauthFlow: 'connection_key' }).includes('drafts.record'), false);
});

describe('what a connected app may do', { skip: !process.env.LF_TEST_DATABASE_URL && 'needs LF_TEST_DATABASE_URL' }, () => {
  const tag = crypto.randomBytes(4).toString('hex');
  const ws = `ws_ap_${tag}`, other = `ws_apo_${tag}`;
  const owner = crypto.randomUUID(), second = crypto.randomUUID(), keeper = crypto.randomUUID();
  let server: Server | undefined, db: Db, base = '', ownerToken = '', secondToken = '', keeperToken = '';
  let grantId = '', refresh = '', access = '';
  let savedEnv: Record<string, string | undefined> = {};
  const row = async () => (await db.collection('agentGrants').doc(grantId).get()).data() as unknown as AgentGrantRecord;
  const change = (permissions: Record<string, unknown>, token = ownerToken, id = ws) => api(base, 'POST', `/api/v1/workspaces/${id}/connected-apps`, token, { permissions: { grantId, ...permissions } });
  const grantOf = (answer: { json: unknown }) => (answer.json as { grant: PartnerGrantPublic }).grant;
  const books = (token: string) => api(base, 'POST', '/api/v1/agent/v1/books/list', token, { collection: 'transactions' });
  const renew = async () => { const next = await refreshAgentGrantToken(db, { refreshToken: refresh, clientId: 'perm-app' }); refresh = next.refresh_token; access = next.access_token; };
  const notices = async () => (await db.pool.query(`select data->>'title' as title, data->>'linkTab' as tab from public."notifications" where workspace_id = $1 order by data->>'createdAt'`, [ws])).rows as Array<{ title: string; tab: string }>;

  before(async () => {
    savedEnv = { ...saveEnv(), LF_AGENT_RATE_LIMIT_PER_MIN: process.env.LF_AGENT_RATE_LIMIT_PER_MIN };
    setTestEnv('appperm');
    process.env.SESSION_SECRET = 'test-app-permissions-session-secret-00000000001';
    process.env.LF_AGENT_RATE_LIMIT_PER_MIN = '1000';
    const { getDb } = await import('../server/db/firestore');
    const { createApp } = await import('../../server') as { createApp: CreateApp };
    db = getDb();
    for (const [uid, who] of [[owner, 'owner'], [second, 'second'], [keeper, 'keeper']] as const) await insertUser(db, uid, `${who}_${tag}@appperm.test`);
    for (const id of [ws, other]) await makeWorkspace(db, id, 'App Books', owner, { [owner]: 'owner', [second]: 'owner', [keeper]: 'bookkeeper' });
    [ownerToken, secondToken, keeperToken] = await Promise.all([mintJwt(owner, `owner_${tag}@appperm.test`), mintJwt(second, `second_${tag}@appperm.test`), mintJwt(keeper, `keeper_${tag}@appperm.test`)]);
    ({ server } = await startServer(createApp));
    base = `http://127.0.0.1:${(server!.address() as { port: number }).port}`;
  });
  beforeEach(async () => {
    const made = await consentAgentGrant(db, ws, { uid: owner, email: `owner_${tag}@appperm.test` }, { clientId: 'perm-app', clientName: 'Perm App', purpose: 'Keeping the books', operations: BEFORE, expiresInDays: 30 } as Parameters<typeof consentAgentGrant>[3]);
    grantId = made.grant.id;
    const tokens = await exchangeAgentGrantCode(db, { grantId, clientId: 'perm-app', code: made.authorizationCode });
    access = tokens.access_token; refresh = tokens.refresh_token;
    await db.pool.query(`delete from public."notifications" where workspace_id = $1`, [ws]);
  });
  after(async () => {
    if (server) await new Promise<void>(resolve => server!.close(() => resolve()));
    restoreEnv(savedEnv);
    if (!db) return;
    for (const table of ['agentGrants', 'agentClients', 'apiKeys', 'notifications', 'auditLogs', 'workspaces']) {
      await db.pool.query(`delete from public."${table}" where workspace_id = any($1) or id = any($1)`, [[ws, other]]).catch(() => {});
    }
    await db.terminate().catch(() => {});
  });

  test('the owner adds and takes away, and the app stays connected', async () => {
    assert.equal((await books(access)).status, 403);
    const more = await change({ add: ['books.read', 'bills.propose'] });
    assert.equal(more.status, 200, more.text);
    assert.deepEqual(grantOf(more).operations, ['capabilities.read', 'reports.read', 'books.read', 'evidence.submit', 'bills.propose', 'status.read'], 'and what it cannot work without');
    await renew();
    assert.equal((await books(access)).status, 200, 'the same connection, after its pass was renewed');
    const less = await change({ remove: ['books.read', 'evidence.submit', 'status.read'] });
    assert.deepEqual(grantOf(less).operations, BEFORE, 'a bill needs its details; the two basic ones stay');
    assert.equal((await books(access)).status, 403, 'taken away at the next request, with the old pass');
    const { rows } = await db.pool.query(`select count(*)::int as n from public."auditLogs" where workspace_id = $1 and data->>'action' = 'AGENT_PERMISSIONS_CHANGED'`, [ws]);
    assert.equal(rows[0].n, 2);
  });

  test('the MCP tool list shows an ability the owner just added without waiting for a new pass', async () => {
    const mcp = async (method: string) => {
      const response = await fetch(`${base}/api/v1/agent/v1/mcp`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${access}`, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', 'X-LedgerFlow-Request': '1', 'MCP-Protocol-Version': '2025-06-18' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: {} }),
      });
      return { status: response.status, text: await response.text() };
    };
    const listed = async () => {
      const answer = await mcp('tools/list');
      assert.equal(answer.status, 200, answer.text);
      return (JSON.parse(answer.text) as { result: { tools: Array<{ name: string }> } }).result.tools.map(tool => tool.name);
    };
    assert.equal((await listed()).includes('ledgerflow_list_records'), false);
    const added = await change({ add: ['books.read'] });
    assert.equal(added.status, 200, added.text);
    assert.equal((await listed()).includes('ledgerflow_list_records'), true, 'tools/list follows the owner change with the same pass');
    const booksAfter = await books(access);
    assert.equal(booksAfter.status, 200, 'the added read works without renewing the pass');
  });

  test('an old page never gives back what was taken away meanwhile', async () => {
    await change({ add: ['books.read'] });
    await change({ remove: ['books.read'] });
    const stale = await change({ add: ['work.request'] });
    assert.equal(grantOf(stale).operations.includes('books.read'), false);
  });

  test('taking away recording or work requests also stops what hangs on it', async () => {
    await change({ add: ['drafts.prepare', 'drafts.record', 'work.request'], removeWork: NOT_SALES });
    const at = new Date().toISOString();
    await db.collection('agentGrants').doc(grantId).update({ recordAlone: { enabled: true, byUid: owner, at, askAboveCents: 5000, currency: 'USD' },
      schedules: [{ id: 's1', workRequestId: 'w1', kind: 'draft_bill', frequency: 'daily', timeUtc: '08:00', enabled: true, createdAt: at, updatedAt: at, lastRunAt: null, nextRunAt: at }] });
    assert.deepEqual((await row()).work, ['sales']);
    assert.equal((await change({ remove: ['drafts.record', 'work.request'] })).status, 200);
    const after = await row();
    assert.equal(after.recordAlone, undefined);
    assert.equal(after.schedules[0].enabled, false);
    await change({ add: ['drafts.record'] });
    assert.equal((await row()).recordAlone, undefined, 'allowed again, it still asks until an amount is set');
  });

  test('who may: not a bookkeeper, not an API key, not the app; another owner only takes away; other books do not count', async () => {
    const apiKey = await makeApiKey(db, `key_${tag}`, ws, owner, ['write:workspaces']);
    for (const token of [keeperToken, access, apiKey]) assert.ok((await change({ add: ['books.read'] }, token)).status >= 401);
    assert.equal((await change({ add: ['books.read'] }, ownerToken, other)).status, 404);
    const theirs = await change({ add: ['books.read'] }, secondToken);
    assert.equal(theirs.status, 403, theirs.text);
    assert.equal(errorCode(theirs), 'PERSON_ONLY');
    assert.equal((await change({ remove: ['reports.read'] }, secondToken)).status, 200);
    assert.deepEqual((await row()).operations, ['capabilities.read', 'status.read']);
    await api(base, 'DELETE', `/api/v1/workspaces/${ws}/connected-apps/${grantId}`, ownerToken);
    assert.equal((await change({ add: ['books.read'] })).status, 409, 'an ended connection does not come back this way');
  });

  test('kinds of work: another owner cannot add them, an old page does not, and allowing to prepare again keeps them', async () => {
    await change({ add: ['drafts.prepare'], removeWork: NOT_SALES });
    assert.equal((await change({ addWork: ['bank'] }, secondToken)).status, 403);
    await change({ removeWork: ['bank'] });
    assert.deepEqual((await row()).work, ['sales'], 'a page from before unticked one kind: the others stay away');
    await change({ remove: ['drafts.prepare'] });
    await change({ add: ['drafts.prepare'] });
    assert.deepEqual((await row()).work, ['sales']);
    assert.equal((await change({ addWork: ['bank'] })).status, 200);
    assert.deepEqual((await row()).work, ['sales', 'bank']);
    assert.equal((await change({ removeWork: ['sales', 'bank'] })).status, 400);
    const { rows } = await db.pool.query(`select data->'details'->>'description' as d from public."auditLogs" where workspace_id = $1 and data::text like '%kinds of work%'`, [ws]);
    assert.ok(rows.length >= 1, 'the history says which kinds');
  });

  test('a draft schedule stops when bills may not be proposed any more', async () => {
    await change({ add: ['bills.propose', 'work.request'] });
    const at = new Date().toISOString();
    await db.collection('agentGrants').doc(grantId).update({ schedules: [{ id: 's1', workRequestId: 'w1', kind: 'draft_bill', frequency: 'daily', timeUtc: '08:00', enabled: true, createdAt: at, updatedAt: at, lastRunAt: null, nextRunAt: at }] });
    await change({ remove: ['bills.propose'] });
    assert.equal((await row()).schedules[0].enabled, false);
  });

  test('a key gets more only from someone who signed in lately, and never records by itself', async () => {
    const made = await api(base, 'POST', `/api/v1/workspaces/${ws}/connected-apps`, ownerToken, { connectionKey: { name: 'Key app' } });
    const { key, grant } = made.json as { key: string; grant: { id: string } };
    const oldSignIn = await mintJwt(owner, `owner_${tag}@appperm.test`, 7200);
    const late = await change({ grantId: grant.id, add: ['books.read'] }, oldSignIn);
    assert.equal(late.status, 403, late.text);
    assert.equal(errorCode(late), 'RECENT_SIGN_IN_REQUIRED');
    assert.equal((await change({ grantId: grant.id, remove: ['reports.read'] }, oldSignIn)).status, 200, 'taking away needs no new sign-in');
    assert.equal((await change({ grantId: grant.id, add: ['drafts.record'] })).status, 403);
    assert.equal((await change({ grantId: grant.id, add: ['books.read'] })).status, 200);
    assert.equal((await books(key)).status, 200, 'the same key, at once');
  });

  const connectedBefore = async (more: Partial<AgentGrantRecord> = {}) => {
    const { seenOperations: _seen, ...rest } = await row();
    await db.collection('agentGrants').doc(grantId).set({ ...rest, ...more } as never);
  };

  test('new since it was connected: told once, off until allowed; "not now" ends it', async () => {
    await connectedBefore();
    await db.collection('workspaces').doc(ws).update({ concurrentUserLimit: 0 });
    assert.deepEqual(await bringNewAbilities(db, Date.now(), ws), { added: 0, told: 0 }, 'suspended books: nothing moves');
    assert.equal((await change({ add: ['books.read'] })).status, 403);
    await db.collection('workspaces').doc(ws).update({ concurrentUserLimit: 5 });
    assert.deepEqual(await bringNewAbilities(db, Date.now(), ws), { added: 0, told: 1 });
    assert.deepEqual(await bringNewAbilities(db, Date.now() + 86_400_000, ws), { added: 0, told: 0 }, 'once, not each day');
    assert.deepEqual(await notices(), [{ title: 'Perm App can do something new, if you allow it', tab: 'settings' }]);
    assert.deepEqual((await row()).operations, BEFORE);
    await change({ seen: ['support.report'] }, secondToken);
    assert.deepEqual(newOperationsFor(await row()), ['setup.prepare', 'support.report', 'files.upload', 'bank.import'], 'another owner does not answer for the person who connected it');
    const declined = await change({ seen: ['setup.prepare', 'support.report', 'files.upload', 'bank.import'] });
    assert.deepEqual(grantOf(declined).newOperations, []);
    assert.deepEqual((await row()).operations, BEFORE);
  });

  test('a safe one switches on by itself where the owner chose so, and one that asks never does', async () => {
    await connectedBefore({ addSafe: true, seenOperations: ['capabilities.read', 'reports.read', 'status.read'] });
    const result = await bringNewAbilities(db, Date.now(), ws);
    assert.equal(result.added, 1);
    const after = await row();
    assert.deepEqual(after.operations, ['capabilities.read', 'reports.read', 'support.report', 'status.read'], 'reading the books and preparing work still wait for the owner');
    assert.equal((await bringNewAbilities(db, Date.now(), ws)).added, 0);
    const { rows } = await db.pool.query(`select data->>'details' as d from public."auditLogs" where workspace_id = $1 and data->>'action' = 'AGENT_ABILITY_ADDED'`, [ws]);
    assert.equal(rows.length, 1);
    await change({ remove: ['support.report'] });
    assert.equal((await bringNewAbilities(db, Date.now(), ws)).added, 0, 'taken away by the owner, it does not come back');
  });
});
