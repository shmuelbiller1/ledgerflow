/** AI-assisted setup over HTTP: who may ask, the one-time credit of a person, and that nothing is written to the books. */
import test, { after, before, describe } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { randomUUID } from 'node:crypto';
import { SETUP_AI_CREDITS } from '../lib/aiCredits';
import { Firestore } from '../server/db/firestore';
import type { ModelClient } from '../server/services/assistantTurn';

const url = process.env.LF_TEST_DATABASE_URL;
const plan = { business: { currency: 'USD' }, labels: [], accounts: [{ code: '1', name: 'Customers', type: 'asset', kind: 'receivable' }, { code: '2', name: 'Suppliers', type: 'liability', kind: 'payable' }], oldAccounts: [], rules: [], owners: [], whatGoesWhere: [], questions: [] };

describe('setup plan route (PostgreSQL)', { skip: !url && 'LF_TEST_DATABASE_URL not set' }, () => {
  const run = randomUUID().slice(0, 8), owner = `owner-${run}`, keeper = `keeper-${run}`, one = `ws1-${run}`, two = `ws2-${run}`;
  const before_ = { ...process.env };
  let live: Firestore, base = '', server: ReturnType<import('express').Express['listen']>;
  let reply: () => Promise<unknown> = async () => ({});
  let calls = 0;
  before(async () => {
    Object.assign(process.env, { ASSISTANT_MODEL_SETUP: 'gpt-6-luna', ASSISTANT_MODEL_SETUP_THINKING: 'low', ASSISTANT_MODEL_BASE_URL: 'https://models.example.test/v1' });
    live = new Firestore({ connectionString: url, max: 6 });
    for (const id of [one, two]) await live.collection('workspaces').doc(id).set({ id, uid: owner, name: id, currency: 'USD', members: [owner, keeper], roles: { [keeper]: 'bookkeeper' } });
    const express = (await import('express')).default;
    const { createSetupPlanRouter } = await import('../server/routes/setupPlanRoutes');
    const app = express(); app.use(express.json({ limit: '2mb' }));
    app.use('/w/:workspaceId/setup-plan', (req, _res, next) => {
      const uid = req.header('x-test-uid');
      if (uid) Object.assign(req, { user: { uid, ...(req.header('x-test-key') ? { usedApiKeyId: 'k' } : {}) } });
      next();
    }, createSetupPlanRouter(live, () => ({ models: { generateContent: async () => { calls++; return reply(); } } }) as unknown as ModelClient, (_req, _res, next) => next()));
    server = app.listen(0, '127.0.0.1');
    await new Promise<void>(done => server.once('listening', done));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/w`;
  });
  after(async () => {
    for (const id of [one, two]) {
      await live.pool.query('delete from public."billingLedgerTraces" where workspace_id = $1', [id]);
      await live.pool.query('delete from public.workspaces where id = $1', [id]);
    }
    await new Promise(done => server.close(done)); await live.pool.end();
    for (const key of ['ASSISTANT_MODEL_SETUP', 'ASSISTANT_MODEL_SETUP_THINKING', 'ASSISTANT_MODEL_BASE_URL']) { if (before_[key] === undefined) delete process.env[key]; else process.env[key] = before_[key]; }
  });
  const answer = (outputTokens: number) => async () => ({ text: JSON.stringify(plan), usageMetadata: { promptTokenCount: 1000, candidatesTokenCount: outputTokens } });
  const send = async (ws: string, uid: string, body?: unknown, headers: Record<string, string> = {}) => {
    const res = await fetch(`${base}/${ws}/setup-plan`, { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json', 'x-test-uid': uid, ...headers }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: res.status, body: await res.json() as { code?: string; plan?: unknown; creditsLeft: number; offered?: boolean } };
  };
  const rows = async () => (await live.pool.query('select data from public."billingLedgerTraces" where workspace_id = any($1)', [[one, two]])).rows.map(r => r.data);

  test('only the owner or an accountant, signed in as a person, may ask; nobody else costs anything', async () => {
    assert.equal((await send(one, keeper, { story: 'x' })).body.code, 'ROLE_REQUIRED');
    assert.equal((await send(one, `stranger-${run}`)).status, 403);
    assert.equal((await send(one, owner, { story: 'x' }, { 'x-test-key': '1' })).body.code, 'PERSON_ONLY');
    assert.equal((await send(one, owner, { story: ' ' })).body.code, 'INVALID_INPUT');
    assert.equal(calls, 0); assert.equal((await rows()).length, 0);
  });
  test('a plan comes back, its real cost is taken from the setup credit, and no account is written', async () => {
    assert.deepEqual((await send(one, owner)).body, { status: 'success', offered: true, seconds: 52, creditsLeft: SETUP_AI_CREDITS });
    reply = answer(1000);
    const got = await send(one, owner, { story: 'Two shops' });
    assert.equal(got.status, 200); assert.deepEqual((got.body.plan as { accounts: unknown }).accounts, plan.accounts);
    const [row] = await rows();
    assert.equal(row.algorithmName, 'BUSINESS_SETUP'); assert.ok(row.aiCredits > 0 && row.aiCredits < 30); assert.equal(row.assistantTurn.reserved, undefined);
    assert.equal(got.body.creditsLeft, Math.floor(SETUP_AI_CREDITS - row.aiCredits));
    assert.doesNotMatch(JSON.stringify(row), /Two shops/, 'the story is not kept');
    assert.equal((await live.pool.query('select 1 from public."chartAccounts" where workspace_id = $1', [one])).rows.length, 0);
  });
  test('no usable answer or a failed call charges nothing', async () => {
    const left = (await send(one, owner)).body.creditsLeft;
    reply = async () => ({ text: 'sorry', usageMetadata: { promptTokenCount: 1000, candidatesTokenCount: 10 } });
    assert.equal((await send(one, owner, { story: 'Two shops' })).body.code, 'SETUP_NO_PLAN');
    reply = async () => { throw new Error('down'); };
    assert.equal((await send(one, owner, { story: 'Two shops' })).body.code, 'SETUP_NO_PLAN');
    assert.equal((await send(one, owner)).body.creditsLeft, left);
  });
  test('turned off in Settings: not offered, not asked', async () => {
    await live.collection('workspaces').doc(two).update({ aiAnswers: 'off' });
    const asked = calls;
    assert.equal((await send(two, owner)).body.offered, false);
    assert.equal((await send(two, owner, { story: 'x' })).body.code, 'AI_OFF'); assert.equal(calls, asked);
    await live.collection('workspaces').doc(two).update({ aiAnswers: 'on' });
  });
  test('the credit belongs to the person: other books bring no new one, and many requests at once cannot overspend', async () => {
    await live.collection('billingLedgerTraces').doc(`spent-${run}`).set({ id: `spent-${run}`, workspaceId: one, uid: owner, algorithmName: 'BUSINESS_SETUP', timestamp: new Date().toISOString(), aiCredits: SETUP_AI_CREDITS - 45, assistantTurn: {} });
    assert.ok((await send(two, owner)).body.creditsLeft < 46);
    let release!: () => void; const wait = new Promise<void>(done => { release = done; });
    reply = async () => { await wait; return answer(10)(); };
    const asked = calls;
    const all = [1, 2, 3, 4, 5].map(() => send(two, owner, { story: 'x' }));
    const refused = await Promise.race([Promise.all(all.map(p => p.then(r => r, () => null))), new Promise(done => setTimeout(done, 1500))]);
    assert.equal(refused, undefined, 'some are still being worked on');
    assert.ok(calls - asked <= 2, `${calls - asked} calls for 45 points`);
    release();
    const done = await Promise.all(all);
    assert.ok(done.filter(r => r.body.code === 'SETUP_CREDIT_USED').length >= 3);
  });
});
