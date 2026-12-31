/**
 * #1470 E13 (docs/PLAN.md §21): "Who did what" on the real database and the real route. Who made each change comes from what
 * the server wrote; a connected app is never shown as the person who said yes; other books stay hidden; undo is the
 * record's own command and shows as undone afterwards.
 */
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { insertUser, makeAccount, makeWorkspace, mintJwt, request, restoreEnv, saveEnv, setTestEnv, startServer, type CreateApp, type Db } from './helpers/secHarness';
import { consentAgentGrant, exchangeAgentGrantCode } from '../server/auth/agentGrant';
import { reviewSandbox } from '../server/commands/sandboxReview';
import { whoDidWhatRouter } from '../server/routes/whoDidWhatRoutes';
import { PARTNER_OPERATION_NAMES } from '../lib/agentPartnerContract';
import type { WhoDidWhat } from '../lib/whoDidWhat';

const hasDb = Boolean(process.env.LF_TEST_DATABASE_URL);

describe('Who did what (PostgreSQL)', { skip: !hasDb && 'needs LF_TEST_DATABASE_URL' }, () => {
  const tag = crypto.randomBytes(4).toString('hex');
  const ws = `ws_wd_${tag}`; const otherWs = `ws_wx_${tag}`;
  const [owner, keeper, viewer, stranger] = [0, 1, 2, 3].map(() => crypto.randomUUID());
  const mail = (name: string) => `${name}_${tag}@whodidwhat.test`;
  let db: Db; let server: Server | undefined; let base = '';
  let savedEnv: Record<string, string | undefined> = {};
  const tokens: Record<string, string> = {};
  const apps: Array<{ id: string; token: string }> = [];
  let draftId = '';

  const raw = (as: string, query = '', books = ws) => request(base, 'GET', `/api/v1/workspaces/${books}/who-did-what${query}`, tokens[as]);
  const read = async (query = '', as = 'owner') => {
    const answer = await raw(as, query);
    assert.equal(answer.status, 200, answer.text);
    return (answer.json as { data: WhoDidWhat }).data;
  };
  const run = (as: string, command: string, input: unknown) => request(base, 'POST', `/api/v1/commands/${command}`, tokens[as], { workspaceId: ws, input });
  const entry = (amountCents: number, description: string) => ({
    transaction: { workspaceId: ws, date: '2026-03-20', description, lines: [{ accountId: `${ws}_exp`, amountCents }, { accountId: `${ws}_cash`, amountCents: -amountCents }] },
  });
  const connect = async (clientId: string, clientName: string) => {
    const made = await consentAgentGrant(db, ws, { uid: owner, email: mail('owner') }, { clientId, clientName, purpose: 'Keeping the books', operations: PARTNER_OPERATION_NAMES } as unknown as Parameters<typeof consentAgentGrant>[3]);
    apps.push({ id: made.grant.id, token: (await exchangeAgentGrantCode(db, { grantId: made.grant.id, code: made.authorizationCode })).access_token });
  };
  const prepare = async (app: number, inputs: unknown[]) => {
    const response = await fetch(`${base}/api/v1/agent/v1/drafts`, {
      method: 'POST', body: JSON.stringify({ steps: inputs.map(input => ({ action: 'journal.create', input })) }),
      headers: { Authorization: `Bearer ${apps[app].token}`, 'Content-Type': 'application/json', 'X-LedgerFlow-Request': '1', 'Idempotency-Key': `who-${app}-${tag}` },
    });
    const text = await response.text();
    assert.equal(response.status, 201, text);
    return JSON.parse(text) as { sandboxId: string; steps: Array<{ stepId: string }> };
  };

  before(async () => {
    savedEnv = { ...saveEnv(), APP_URL: process.env.APP_URL };
    setTestEnv('whodidwhat');
    process.env.SESSION_SECRET = 'test-who-did-what-session-secret-000000000000000001';
    const { getDb } = await import('../server/db/firestore');
    const { createApp } = await import('../../server') as { createApp: CreateApp };
    db = getDb();
    for (const [name, uid] of Object.entries({ owner, keeper, viewer, stranger })) {
      await insertUser(db, uid, mail(name));
      tokens[name] = await mintJwt(uid, mail(name));
    }
    await makeWorkspace(db, ws, 'Harbor Bakery', owner, { [owner]: 'owner', [keeper]: 'bookkeeper', [viewer]: 'viewer' });
    await makeWorkspace(db, otherWs, 'Other Books', stranger, { [stranger]: 'owner' });
    for (const id of [ws, otherWs]) {
      await makeAccount(db, `${id}_exp`, id, '6000', 'Office Supplies', 'expense', 'Expense');
      await makeAccount(db, `${id}_cash`, id, '1000', 'Cash', 'asset', 'Cash');
    }
    ({ server } = await startServer(createApp));
    base = `http://127.0.0.1:${(server!.address() as { port: number }).port}`;
    process.env.APP_URL = base;
    // two connections may carry one name: they stay two
    await connect('helper-one', 'Claude');
    await connect('helper-two', 'Claude');

    const made = await run('keeper', 'journal.create', entry(1100, 'Typed by a person'));
    assert.ok(made.status < 300, made.text);
    const draft = await prepare(0, [entry(1200, 'Prepared one'), entry(1300, 'Prepared two'), entry(1400, 'Left waiting')]);
    draftId = draft.sandboxId;
    const scope = { workspaceId: ws, sandboxId: draftId };
    const asOwner = { user: { uid: owner, email: mail('owner'), admin: false }, headers: {} } as never;
    const { revision } = await reviewSandbox(asOwner, scope, { kind: 'review' }, db);
    const done = await reviewSandbox(asOwner, scope, { kind: 'accept', stepIds: draft.steps.slice(0, 2).map(step => step.stepId), revision }, db);
    assert.equal(done.outcome, 'accepted');
  });

  after(async () => {
    if (server) await new Promise<void>(resolve => server!.close(() => resolve()));
    restoreEnv(savedEnv);
    if (!db) return;
    await db.pool.query('delete from sandbox.sandboxes where workspace_id = any($1)', [[ws, otherWs]]).catch(() => {});
    for (const table of ['agentGrants', 'agentClients', 'chartAccounts', 'transactions', 'journalEntries', 'notifications', 'auditLogs', 'workspaces']) {
      await db.pool.query(`delete from public."${table}" where workspace_id = any($1) or id = any($1)`, [[ws, otherWs]]).catch(() => {});
    }
    await db.terminate().catch(() => {});
  });

  test('an entry an app prepared is the app\'s, with the person who said yes; a typed one is the person\'s', async () => {
    const { rows, who } = await read('?what=entries');
    const typed = rows.find(row => row.text.includes('Typed by a person') || (row.who === `person:${keeper}` && row.action === 'TRANSACTION_CREATED'));
    assert.ok(typed);
    assert.equal(typed.yes, undefined);
    assert.equal(typed.undo?.command, 'journal.reverse');
    const prepared = rows.filter(row => row.who === `app:${apps[0].id}`);
    assert.equal(prepared.length, 2, JSON.stringify(rows));
    for (const row of prepared) {
      assert.equal(row.yes, mail('owner'));
      assert.deepEqual(row.draft, { id: draftId, changes: 2 });
      assert.equal(row.record?.type, 'transaction');
    }
    const [first, second] = apps.map(app => who.find(actor => actor.key === `app:${app.id}`)!);
    assert.deepEqual([first.name, first.count, first.waiting, first.accepted, first.corrected], ['Claude', 2, 1, 2, 0]);
    assert.deepEqual([second.name, second.count], ['Claude', 0]);
    assert.ok(first.colour && second.colour && first.colour !== second.colour, 'two connections with one name are told apart');
    const person = who.find(actor => actor.key === `person:${keeper}`)!;
    assert.deepEqual([person.name, person.role, person.colour], [mail('keeper'), 'bookkeeper', undefined]);
  });

  test('the filters: one actor, a role, a kind, words, one draft; pages follow without a gap or a repeat', async () => {
    assert.ok((await read(`?who=app:${apps[0].id}`)).rows.every(row => row.who === `app:${apps[0].id}`));
    const keepers = (await read('?who=role:bookkeeper')).rows;
    assert.ok(keepers.length > 0 && keepers.every(row => row.who === `person:${keeper}`));
    assert.equal((await read('?who=role:accountant')).rows.length, 0);
    assert.equal((await read('?what=payments')).rows.length, 0);
    assert.equal((await read(`?draft=${draftId}`)).rows.length, 2);
    assert.equal((await read('?q=%25')).rows.length, 0, 'a % is a letter to look for, not "anything"');
    const all = (await read('?limit=200')).rows.map(row => row.id);
    const paged: string[] = [];
    for (let next: string | undefined = ''; next !== undefined;) {
      const page: WhoDidWhat = await read(`?limit=1${next ? `&after=${encodeURIComponent(next)}` : ''}`);
      paged.push(...page.rows.map(row => row.id));
      next = page.next;
      assert.ok(paged.length <= all.length, 'the pages end');
    }
    assert.deepEqual(paged, all);
  });

  test('what was recorded alone is marked, and can be asked for by day; what a person said yes to is not', async () => {
    const log = (id: string, at: string, entryOrigin: unknown) => db.collection('auditLogs').doc(`${id}_${tag}`).set({
      workspaceId: ws, uid: owner, email: mail('owner'), action: 'BANK_LINE_SPLIT', entityType: 'bank_line', entityId: id, timestamp: at,
      details: { description: `Line ${id}`, transactionId: `gone_${id}`, entryDate: '2026-02-01', entryOrigin },
    });
    const rule = { via: 'auto_rule', from: { kind: 'bankLine', id: 'l1' }, switchedOnBy: owner };
    await log('alone_a', '2026-02-03T04:59:59.999Z', rule);
    await log('alone_b', '2026-02-03T05:00:00.000Z', rule);
    await log('alone_c', '2026-02-04T04:59:59.999Z', { via: 'flo_record', switchedOnBy: owner });
    await log('alone_d', '2026-02-04T05:00:00.000Z', rule);
    const day = 'from=2026-02-03T05:00:00.000Z&until=2026-02-04T05:00:00.000Z';
    const texts = async (query: string) => (await read(query)).rows.map(row => row.text);
    assert.deepEqual(await texts(`?alone=1&${day}`), ['Line alone_c', 'Line alone_b'], 'a day starts with its first moment and ends before the next one');
    assert.deepEqual(await texts(`?alone=1&who=self&${day}`), ['Line alone_b']);
    const { rows } = await read('?limit=200');
    assert.equal(rows.filter(row => row.alone).length, 4);
    assert.ok(rows.filter(row => row.draft).every(row => !row.alone), 'a draft a person accepted');
    assert.equal((await raw('owner', '?alone=yes')).status, 400);
    assert.equal((await raw('owner', '?from=yesterday')).status, 400);
  });

  test('every member may read it, nobody else, and never another set of books', async () => {
    assert.ok((await read('', 'viewer')).rows.length > 0);
    assert.equal((await raw('stranger')).status, 403);
    assert.equal((await raw('stranger', `?workspaceId=${otherWs}`)).status, 400);
    const other = await raw('stranger', '', otherWs);
    assert.equal(other.status, 200, other.text);
    assert.doesNotMatch(other.text, new RegExp(`${ws}|${apps[0].id}`));
    assert.equal((await raw('owner', '?what=nothing')).status, 400);
    assert.equal((await raw('owner', '?surprise=1')).status, 400);
  });

  test('undo is the person\'s own command: a viewer is refused, then the row says undone', async () => {
    const row = (await read(`?draft=${draftId}`)).rows[0];
    assert.ok(row.undo);
    const refused = await run('viewer', row.undo.command, row.undo.input);
    assert.equal(refused.status, 403, refused.text);
    const undone = await run('keeper', row.undo.command, row.undo.input);
    assert.ok(undone.status < 300, undone.text);
    const { rows } = await read(`?draft=${draftId}`);
    const now = rows.find(other => other.id === row.id)!;
    assert.equal(now.undone, true);
    assert.equal(now.undo, undefined);
    assert.ok(rows.some(other => other.undo), 'the other one can still be undone');
    const newest = (await read('?what=entries&limit=1')).rows[0];
    assert.equal(newest.who, `person:${keeper}`, 'the undo is the person\'s, not the app\'s');
  });
});

test('the route refuses filters it does not know before it reads anything', async () => {
  const app = express();
  app.use('/w/:workspaceId', whoDidWhatRouter);
  const server = app.listen(0, '127.0.0.1');
  try {
    await new Promise(resolve => server.once('listening', resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/w/books`;
    for (const query of ['?surprise=1', '?limit=many']) {
      const answer = await fetch(base + query);
      assert.equal(answer.status, 400, query);
      assert.deepEqual(await answer.json(), { status: 'error', message: 'Those filters are not in the expected form' });
    }
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
});
