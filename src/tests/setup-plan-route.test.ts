/** AI-assisted setup over HTTP: who may ask, the one-time credit of a person, and that nothing is written to the books. */
import test, { after, before, describe } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { randomUUID } from 'node:crypto';
import { SETUP_AI_CREDITS } from '../lib/aiCredits';
import { Firestore } from '../server/db/firestore';
import type { ModelClient } from '../server/services/assistantTurn';
import { applyLabelRepairs } from '../areas/setup/server/setupLabelRepairs';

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
  test('failed plans: at most five a day for one person, and then the model is not called; other people and tomorrow are free', async () => {
    const { reserveSetupCredit } = await import('../server/services/setupCredit');
    const person = `failing-${run}`;
    const failed = (i: number, assistantTurn: object, timestamp = new Date().toISOString()) => live.collection('billingLedgerTraces').doc(`f${i}-${run}`).set({ id: `f${i}-${run}`, workspaceId: two, uid: person, algorithmName: 'BUSINESS_SETUP', timestamp, aiCredits: 0, assistantTurn });
    await live.collection('workspaces').doc(two).update({ members: [owner, keeper, person], roles: { [keeper]: 'bookkeeper', [person]: 'accountant' } });
    const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
    await failed(1, { ok: false }, ago(25 * 60)); await failed(2, { ok: true }); await failed(3, { ok: false, reserved: true });
    for (const i of [4, 5, 6]) await failed(i, { ok: false });
    await failed(7, { ok: false, reserved: true }, ago(30));
    reply = async () => { throw new Error('down'); };
    const asked = calls;
    assert.equal((await send(two, person, { story: 'x' })).body.code, 'SETUP_NO_PLAN', 'four failed so far: yesterday, a good one and one being worked on do not count');
    assert.ok(calls > asked);
    const now = calls, refused = await send(two, person, { story: 'x' });
    assert.deepEqual([refused.status, refused.body.code, calls], [429, 'SETUP_FAILED_TOO_OFTEN', now]);
    assert.equal(typeof await reserveSetupCredit(live, two, person, new Date(Date.now() + 25 * 60 * 60_000)), 'object', 'tomorrow');
    reply = answer(1000);
    assert.equal((await send(two, owner, { story: 'x' })).status, 200, 'another person');
  });
  test('accounts are replaced only while there is no entry', async () => {
    const { applyAccountTemplate } = await import('../server/services/templateService');
    const own = `own-${run}`, entry = `entry-${run}`;
    const save = () => applyAccountTemplate(live, { workspaceId: two, uid: owner, accounts: plan.accounts.map(a => ({ ...a, isSystem: false })) });
    const mine = async () => (await live.collection('chartAccounts').doc(own).get()).data()?.name;
    const add = () => live.collection('chartAccounts').doc(own).set({ id: own, workspaceId: two, uid: owner, name: 'My own account', code: '7777', type: 'expense' });
    try {
      await add(); await save(); assert.equal(await mine(), undefined, 'empty books: the plan takes its place');
      await add(); await live.collection('transactions').doc(entry).set({ id: entry, workspaceId: two, uid: owner, date: '2026-12-01', status: 'draft', entries: [] });
      assert.equal((await save()).removed, 0); assert.equal(await mine(), 'My own account');
    } finally { for (const table of ['transactions', 'chartAccounts']) await live.pool.query(`delete from public."${table}" where workspace_id = $1`, [two]); }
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

describe('setup label repairs (PostgreSQL)', { skip: !url && 'LF_TEST_DATABASE_URL not set' }, () => {
  const run = randomUUID().slice(0, 8), owner = `repair-owner-${run}`;
  const workspaces: string[] = [];
  let live: Firestore;
  before(() => { live = new Firestore({ connectionString: url, max: 4 }); });
  after(async () => {
    for (const id of workspaces) {
      for (const table of ['transactions', 'dimensionNodes', 'auditLogs']) {
        await live.pool.query(`delete from public."${table}" where workspace_id = $1`, [id]);
      }
      await live.pool.query('delete from public.workspaces where id = $1', [id]);
    }
    await live.pool.end();
  });
  const makeWorkspace = async (tag: string) => {
    const id = `ws-${tag}-${run}`;
    await live.collection('workspaces').doc(id).set({ id, uid: owner, name: id, currency: 'USD', members: [owner], roles: { [owner]: 'owner' } });
    workspaces.push(id);
    return id;
  };
  const seedNode = (ws: string, label: string, code: string, description = '') =>
    live.collection('dimensionNodes').doc(`${ws}_${label}_${code}`).set({
      id: `${ws}_${label}_${code}`, workspaceId: ws, dimensionId: label, description, status: 'active', aliases: [],
    });
  const seedEntry = (ws: string, id: string, dimensions: Record<string, unknown>, more: Record<string, unknown> = {}) =>
    live.collection('transactions').doc(id).set({
      id, workspaceId: ws, uid: owner, date: '2026-12-01', status: 'posted', type: 'actual', currency: 'USD',
      description: 'Original', totalAmountCents: 100,
      lines: [
        { id: 'l1', accountId: 'acc1', amountCents: 100, dimensions },
        { id: 'l2', accountId: 'acc2', amountCents: -100 },
      ],
      ...more,
    });
  const readEntry = async (id: string) => (await live.collection('transactions').doc(id).get()).data() as Record<string, unknown>;

  test('a label merge reads the target before queuing the source update', async () => {
    const ws = await makeWorkspace('merge');
    await seedNode(ws, 'branch', 'N', 'North branch');
    await seedNode(ws, 'branch', 'S', 'South branch');
    const result = await applyLabelRepairs(live, {
      workspaceId: ws, uid: owner,
      repairs: [{ label: 'branch', action: 'merge', from: 'N', into: 'S', reason: 'one branch' }],
    });
    assert.equal(result.repairs[0].entriesChange, 0);
    const source = (await live.collection('dimensionNodes').doc(`${ws}_branch_N`).get()).data();
    const target = (await live.collection('dimensionNodes').doc(`${ws}_branch_S`).get()).data();
    assert.equal(source?.status, 'archived');
    assert.deepEqual(target?.aliases, ['North branch']);
  });

  test('two repairs on one entry both stay', async () => {
    const ws = await makeWorkspace('twice');
    await seedNode(ws, 'branch', 'N');
    await seedNode(ws, 'branch', 'S');
    await seedNode(ws, 'department', 'A');
    await seedNode(ws, 'department', 'B');
    const entryId = `${ws}_t1`;
    await seedEntry(ws, entryId, { branch: 'N', department: 'A' });
    await applyLabelRepairs(live, {
      workspaceId: ws, uid: owner,
      repairs: [
        { label: 'branch', action: 'merge', from: 'N', into: 'S', reason: 'merge branches' },
        { label: 'department', action: 'merge', from: 'A', into: 'B', reason: 'merge departments' },
      ],
    });
    const entry = await readEntry(entryId);
    const lines = entry.lines as Array<{ dimensions?: Record<string, string> }>;
    assert.deepEqual(lines[0].dimensions, { branch: 'S', department: 'B' });
  });

  test('a concurrent edit, reconcile or void is kept when only the label changes', async () => {
    const ws = await makeWorkspace('concurrent');
    await seedNode(ws, 'branch', 'N');
    await seedNode(ws, 'branch', 'S');
    const entryId = `${ws}_t1`;
    await seedEntry(ws, entryId, { branch: 'N' });
    let transactions = 0;
    const racing = new Proxy(live, {
      get(target, prop) {
        if (prop === 'runTransaction') return async (handler: unknown, options?: unknown) => {
          transactions++;
          if (transactions === 2) {
            await target.collection('transactions').doc(entryId).update({
              description: 'Edited meanwhile', status: 'void', voidedReason: 'duplicate', isReconciled: true,
            });
          }
          return (target.runTransaction as unknown as (h: unknown, o?: unknown) => Promise<unknown>)(handler, options);
        };
        const value = Reflect.get(target, prop, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    }) as Firestore;
    await applyLabelRepairs(racing, {
      workspaceId: ws, uid: owner,
      repairs: [{ label: 'branch', action: 'merge', from: 'N', into: 'S', reason: 'merge branches' }],
    });
    const entry = await readEntry(entryId);
    assert.equal(entry.description, 'Edited meanwhile');
    assert.equal(entry.isReconciled, true);
    assert.equal(entry.status, 'void');
    assert.equal(entry.voidedReason, 'duplicate');
    const lines = entry.lines as Array<{ dimensions?: Record<string, string> }>;
    assert.equal(lines[0].dimensions?.branch, 'S');
  });
});
