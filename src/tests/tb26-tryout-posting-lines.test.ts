/**
 * TB-26: a test run (tryOut) must show the posting lines it would make, and must not treat a draft that still waits
 * for review as posted. A waiting stock revaluation changes the item's cost only in the draft overlay; a new try-out
 * reads the saved books, so its old cost is the live cost, not the waiting draft's cost.
 */
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { Server } from 'node:http';
import { insertUser, makeAccount, makeWorkspace, restoreEnv, saveEnv, setTestEnv, startServer, type CreateApp, type Db } from './helpers/secHarness';
import { consentAgentGrant, exchangeAgentGrantCode } from '../server/auth/agentGrant';
import { PARTNER_OPERATION_NAMES } from '../lib/agentPartnerContract';

const hasDb = Boolean(process.env.LF_TEST_DATABASE_URL);

describe('TB-26: tryOut posting lines and waiting stock revaluation', { skip: !hasDb && 'needs LF_TEST_DATABASE_URL' }, () => {
  const tag = crypto.randomBytes(4).toString('hex');
  const ws = `ws_tb26_${tag}`;
  const owner = crypto.randomUUID();
  let db: Db; let server: Server | undefined; let base = ''; let token = '';
  let savedEnv: Record<string, string | undefined> = {};
  const post = async (path: string, body: unknown, headers: Record<string, string> = {}) => {
    const response = await fetch(`${base}/api/v1/agent/v1${path}`, {
      method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'X-LedgerFlow-Request': '1', ...headers }, body: JSON.stringify(body),
    });
    const text = await response.text();
    return { status: response.status, text, json: JSON.parse(text) as {
      steps?: Array<{ title?: string; lines?: string[]; status?: string }>;
      recorded?: boolean; recordedCount?: number;
    } };
  };
  const revalue = (newUnitCostCents: number, requestId: string) => ({
    action: 'inventory.revalue',
    input: { itemId: `${ws}_item`, newUnitCostCents, inventoryAccountId: `${ws}_inv`, offsetAccountId: `${ws}_reval`, reason: 'Supplier price rise', requestId, date: '2026-03-20' },
  });
  const linesOf = (step: { lines?: string[] }) => step.lines ?? [];
  const liveCost = async () => ((await db.collection('inventory').doc(`${ws}_item`).get()).data() as { unitCostCents?: number } | undefined)?.unitCostCents;
  const postedRevaluations = async () => (await db.collection('transactions').where('workspaceId', '==', ws).get()).docs
    .filter(doc => (doc.data() as { metadata?: { type?: string } }).metadata?.type === 'stock-revaluation').length;

  before(async () => {
    savedEnv = { ...saveEnv(), LF_AGENT_RATE_LIMIT_PER_MIN: process.env.LF_AGENT_RATE_LIMIT_PER_MIN, APP_URL: process.env.APP_URL };
    setTestEnv('outsidebooks');
    process.env.SESSION_SECRET = 'test-outside-books-session-secret-00000000000000001';
    process.env.LF_AGENT_RATE_LIMIT_PER_MIN = '1000';
    const { getDb } = await import('../server/db/firestore');
    const { createApp } = await import('../../server') as { createApp: CreateApp };
    db = getDb();
    await insertUser(db, owner, `owner_${tag}@outsidebooks.test`);
    await makeWorkspace(db, ws, `Books ${ws}`, owner, { [owner]: 'owner' });
    await makeAccount(db, `${ws}_exp`, ws, '6000', 'Office Supplies', 'expense', 'Expense');
    await makeAccount(db, `${ws}_cash`, ws, '1000', 'Cash', 'asset', 'Cash');
    await makeAccount(db, `${ws}_inv`, ws, '1300', 'Inventory', 'asset', 'Inventory');
    await makeAccount(db, `${ws}_reval`, ws, '5050', 'Stock revaluation', 'expense', 'Expense');
    await db.collection('inventory').doc(`${ws}_item`).set({
      id: `${ws}_item`, workspaceId: ws, name: 'Widgets', quantityAtHand: 10, unitCostCents: 1000, unitPriceCents: 2000, itemType: 'stock',
    });
    ({ server } = await startServer(createApp));
    base = `http://127.0.0.1:${(server!.address() as { port: number }).port}`;
    process.env.APP_URL = base;
    const made = await consentAgentGrant(db, ws, { uid: owner, email: `owner_${tag}@outsidebooks.test` }, {
      clientId: 'books-app', clientName: 'App books-app', purpose: 'Keeping the books', operations: PARTNER_OPERATION_NAMES,
    } as never);
    token = (await exchangeAgentGrantCode(db, { grantId: made.grant.id, code: made.authorizationCode })).access_token;
  });

  after(async () => {
    if (server) await new Promise<void>(resolve => server!.close(() => resolve()));
    restoreEnv(savedEnv);
    if (!db) return;
    await db.pool.query('delete from sandbox.sandboxes where workspace_id = $1', [ws]).catch(() => {});
    for (const table of ['agentGrants', 'agentClients', 'chartAccounts', 'transactions', 'journalEntries', 'inventory', 'stockMoves', 'auditLogs', 'workspaces']) {
      await db.pool.query(`delete from public."${table}" where workspace_id = $1 or id = $1`, [ws]).catch(() => {});
    }
    await db.terminate().catch(() => {});
  });

  test('a test run shows the posting lines a real stock revaluation would write and writes nothing', async () => {
    const tried = await post('/drafts', { steps: [revalue(1200, 'reval-tb26-01')], tryOut: true });
    assert.equal(tried.status, 200, tried.text);
    const first = tried.json.steps![0];
    const shown = linesOf(first).join(' | ');
    assert.match(shown, /Inventory.*\$20\.00/, 'the test run shows the debit line it would post');
    assert.match(shown, /Stock revaluation.*-\$20\.00/, 'the test run shows the credit line it would post');
    assert.equal(await liveCost(), 1000, 'the test run writes nothing');
    assert.equal(await postedRevaluations(), 0, 'the test run posts nothing');
  });

  test('a waiting stock revaluation draft does not count as posted in a later test run', async () => {
    // A real revaluation now waits for review: it changes nothing in the books yet.
    const made = await post('/drafts', { steps: [revalue(1200, 'reval-tb26-02')] }, { 'Idempotency-Key': 'tb26-waiting-draft-01' });
    assert.equal(made.status, 201, made.text);
    assert.equal(made.json.recorded, false);
    assert.equal(made.json.recordedCount, 0);
    assert.equal(made.json.steps?.[0].status, 'awaiting_person_review');
    assert.equal(await liveCost(), 1000, 'a waiting draft is not posted');
    assert.equal(await postedRevaluations(), 0, 'a waiting draft posts no entry');

    // A new test run reads the live cost (10.00), not the waiting draft's cost (12.00).
    const later = await post('/drafts', { steps: [revalue(1300, 'reval-tb26-03')], tryOut: true });
    assert.equal(later.status, 200, later.text);
    const next = later.json.steps![0];
    const laterShown = linesOf(next).join(' | ');
    assert.match(String(next.title), /10\.00 → 13\.00/, 'a waiting draft is not posted work: the change starts at the live cost');
    assert.match(laterShown, /Inventory.*\$30\.00/, 'the debit is the whole change from the live cost');
    assert.match(laterShown, /Stock revaluation.*-\$30\.00/, 'the credit is the whole change from the live cost');

    // A try-out with the same request id as the waiting draft is not a replay: it is still a fresh test from live books.
    const sameRequest = await post('/drafts', { steps: [revalue(1400, 'reval-tb26-02')], tryOut: true });
    assert.equal(sameRequest.status, 200, sameRequest.text);
    assert.match(linesOf(sameRequest.json.steps![0]).join(' | '), /Inventory.*\$40\.00/, 'the waiting draft did not count as already posted');
    assert.equal(await liveCost(), 1000, 'the waiting draft is still only a draft');
  });
});
