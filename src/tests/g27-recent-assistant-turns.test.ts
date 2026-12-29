/**
 * G-27 (#1205): the usage screen reads this workspace's latest assistant turns: path, model, steps and
 * charged credits (never provider cost or estimated cost). Never the question, the answer, tokens or
 * who asked. Only settled ASSISTANT_TURN rows: other AI traces and reservations still running are left
 * out. Owners and accountants only; another workspace's member is refused.
 */
import test, { after, before, describe } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';

describe('G-27: recent assistant turns', { skip: !process.env.LF_TEST_DATABASE_URL && 'LF_TEST_DATABASE_URL not set' }, () => {
  const ws = `ws_g27_${crypto.randomBytes(4).toString('hex')}`;
  const other = `${ws}_other`;
  let server: Server;
  let base = '';
  let db: import('../server/db/pgFirestore').Firestore;
  const get = async (uid: string, query = '') => {
    const res = await fetch(`${base}/api/v1/workspaces/${ws}/usage/assistant-turns${query}`, { headers: { 'x-test-uid': uid } });
    return { status: res.status, body: await res.json() as { turns?: Array<Record<string, unknown>> } };
  };
  const getUsage = async (uid: string) => {
    const res = await fetch(`${base}/api/v1/workspaces/${ws}/usage`, { headers: { 'x-test-uid': uid } });
    return { status: res.status, body: await res.json() as { usage?: { assistant?: Record<string, unknown> } } };
  };
  const hasCost = (value: unknown) => /"(?:providerCostCents|costCents|markup)"/.test(JSON.stringify(value));
  const trace = (id: string, workspaceId: string, timestamp: string, extra: Record<string, unknown>) =>
    db.collection('billingLedgerTraces').doc(id).set({ id, workspaceId, uid: 'owner-1', timestamp, calls: [], ...extra });

  before(async () => {
    process.env.DATABASE_URL = process.env.LF_TEST_DATABASE_URL;
    const express = (await import('express')).default;
    const { workspaceRouter } = await import('../server/routes/workspaceRoutes');
    const { getDb } = await import('../server/db/firestore');
    db = getDb();
    await db.collection('workspaces').doc(ws).set({ currency: 'USD', uid: 'owner-1', name: 'G27', members: ['owner-1', 'acct-1', 'book-1', 'view-1'], roles: { 'acct-1': 'accountant', 'book-1': 'bookkeeper', 'view-1': 'viewer' } });
    await db.collection('workspaces').doc(other).set({ currency: 'USD', uid: 'stranger', name: 'Other', members: ['stranger'], roles: {} });
    const turn = (m: Record<string, unknown>) => ({ algorithmName: 'ASSISTANT_TURN', assistantTurn: { inputTokens: 900, outputTokens: 80, toolsCalled: ['get_balance'], ...m } });
    await trace(`${ws}-t1`, ws, '2026-12-06T10:00:00.000Z', { ...turn({ path: 'model', model: 'model-a', modelCalls: 2, costCents: 3, providerCostCents: 7, ok: true }), aiCredits: 84 });
    await trace(`${ws}-t2`, ws, '2026-12-06T11:00:00.000Z', turn({ path: 'model', model: 'model-b', modelCalls: 1, costCents: null, providerCostCents: 0.5, ok: true }));
    await trace(`${ws}-t3`, ws, '2026-12-06T12:00:00.000Z', { ...turn({ path: 'rule', modelCalls: 0, costCents: 0, ok: false }), aiCredits: 0 });
    // a failed call the provider charged for: the customer sees 0 credits charged, never provider cost
    await trace(`${ws}-t4`, ws, '2026-12-06T13:30:00.000Z', { ...turn({ path: 'model', model: 'model-a', modelCalls: 1, costCents: null, providerCostCents: 21, ok: false }), aiCredits: 0 });
    // a reservation still running, another AI trace, and another workspace's turn: none of them shown
    await trace(`${ws}-held`, ws, '2026-12-06T13:00:00.000Z', turn({ reserved: true, path: 'model', modelCalls: 1, costCents: 0, ok: false }));
    await trace(`${ws}-audit`, ws, '2026-12-06T14:00:00.000Z', { algorithmName: 'DEEP_AUDIT' });
    await trace(`${other}-t1`, other, '2026-12-06T15:00:00.000Z', turn({ path: 'model', model: 'model-x', modelCalls: 5, costCents: 99, ok: true }));
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => { (req as unknown as { user: { uid: string; email: string } }).user = { uid: String(req.header('x-test-uid')), email: `${req.header('x-test-uid')}@example.test` }; next(); });
    app.use('/api/v1/workspaces', workspaceRouter);
    server = app.listen(0);
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  after(async () => {
    server?.close();
    await db.pool.query(`delete from public."billingLedgerTraces" where workspace_id = any($1)`, [[ws, other]]);
    await db.pool.query(`delete from public."workspaces" where id = any($1)`, [[ws, other]]);
    await db.terminate();
  });

  test('an owner sees settled turns newest first, with only path, model, steps, charged credits and outcome', async () => {
    const res = await get('owner-1');
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.deepEqual(res.body.turns, [
      { at: '2026-12-06T13:30:00.000Z', path: 'model', model: 'model-a', steps: 1, chargedCredits: 0, ok: false },
      { at: '2026-12-06T12:00:00.000Z', path: 'rule', model: null, steps: 0, chargedCredits: 0, ok: false },
      { at: '2026-12-06T11:00:00.000Z', path: 'model', model: 'model-b', steps: 1, chargedCredits: null, ok: true },
      { at: '2026-12-06T10:00:00.000Z', path: 'model', model: 'model-a', steps: 2, chargedCredits: 84, ok: true },
    ], 'no reservation, no other AI trace, no other workspace; no provider cost or estimated cost; a failed call shows 0 credits');
    for (const turn of res.body.turns!) {
      for (const field of ['uid', 'inputTokens', 'outputTokens', 'toolsCalled', 'question', 'answer', 'costCents', 'providerCostCents', 'markup']) assert.equal(field in turn, false, field);
    }
  });

  test('an owner and a member see credits only in the usage answer; another workspace is refused', async () => {
    for (const uid of ['owner-1', 'view-1']) {
      const res = await getUsage(uid);
      assert.equal(res.status, 200, `${uid}: ${JSON.stringify(res.body)}`);
      assert.ok(res.body.usage?.assistant);
      const assistant = res.body.usage.assistant;
      assert.equal(typeof assistant.modelTurns, 'number');
      assert.equal(typeof (assistant.credits as Record<string, unknown>)?.used, 'number');
      assert.equal(typeof (assistant.credits as Record<string, unknown>)?.left, 'number');
      assert.equal(hasCost(assistant), false, `${uid} gets no provider cost, estimated cost or markup`);
      assert.equal('costCents' in (assistant.limits as Record<string, unknown>), false, `${uid} gets no cost limit`);
    }
    assert.equal((await getUsage('stranger')).status, 403);
  });

  test('an accountant may read it; the list is bounded and carries no cost fields', async () => {
    const res = await get('acct-1', '?limit=1');
    assert.equal(res.status, 200);
    assert.equal(res.body.turns!.length, 1);
    assert.equal(hasCost(res.body.turns), false);
    assert.equal((await get('acct-1', '?limit=5000')).body.turns!.length, 4, 'a large limit is capped, never an error');
  });

  test('a bookkeeper, a viewer and another workspace\'s member are refused', async () => {
    for (const uid of ['book-1', 'view-1', 'stranger']) assert.equal((await get(uid)).status, 403, uid);
  });
});
