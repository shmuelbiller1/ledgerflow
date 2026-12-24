/** Durable execution claims exercised through the real person router and PostgreSQL. */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { Firestore } from '../server/db/firestore';
import { createSandboxPersonRouter } from '../server/routes/sandboxRoutes';
import { openSandbox } from '../server/commands/sandboxReview';
import type { UserRequest } from '../server/auth/requestUser';
import { sandboxFixture } from './helpers/floSandbox';

const url = process.env.LF_TEST_DATABASE_URL;
let db: Firestore;
before(() => { if (url) db = new Firestore({ connectionString: url, max: 8 }); });
after(async () => { if (db) await db.terminate(); });

test('concurrent turn retries do not invoke a second provider or create a second draft', { skip: !url && 'LF_TEST_DATABASE_URL not set', timeout: 60_000 }, async t => {
  const f = await sandboxFixture(db, t, { prefix: 'flo12dedup', workspace: { bypassBilling: true }, tables: ['billingLedgerTraces'] });
  const second = await openSandbox({ user: f.owner } as UserRequest, f.workspaceId, db);
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  let started!: () => void;
  const onStart = new Promise<void>(resolve => { started = resolve; });
  let calls = 0;
  const requests: unknown[] = [];
  const app = express(); app.use(express.json());
  app.use('/api/v1/workspaces/:workspaceId/sandboxes', (req, _res, next) => { Object.assign(req, { user: { ...f.owner, aal: 'aal2' } }); next(); },
    createSandboxPersonRouter(db, { turnRateLimit: (_req, _res, next) => next(), modelClient: () => ({ models: { generateContent: async request => {
      requests.push(request); calls++;
      if (calls === 1) { started(); await wait; return { functionCalls: [{ name: 'propose_batch', args: { steps: [
        { command: 'tasks.create', input: { task: { assignee: f.owner.uid, title: 'Review this item', due: '2026-12-31' } } },
      ] } }] }; }
      if (calls === 3) return { functionCalls: [{ name: 'propose_tasks_create', args: { task: { assignee: f.owner.uid, title: 'Second task', due: '2026-12-31' } } }] };
      return { text: 'One task is ready for review.' };
    } } }) }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/workspaces/${f.workspaceId}/sandboxes`;
  const turnId = randomUUID(), question = 'Create all tasks to review this item.';
  const call = async (sandboxId: string, path: string, body?: unknown) => {
    const res = await fetch(`${base}/${sandboxId}${path}`, { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: res.status, json: await res.json() as Record<string, unknown> };
  };
  const first = call(f.sandboxId, '/assistant/turn', { question, turnId });
  t.after(() => release());
  await onStart;
  let completed!: Awaited<typeof first>;
  try {
    const pending = await call(f.sandboxId, '/assistant/turn', { question, turnId });
    assert.equal(pending.status, 409);
    assert.equal(pending.json.code, 'TURN_IN_PROGRESS');
    assert.equal((await call(f.sandboxId, `/assistant/turn/${turnId}`)).json.code, 'TURN_IN_PROGRESS');
    assert.equal((await call(f.sandboxId, '/assistant/turn', { question: 'Different question', turnId })).json.code, 'TURN_MISMATCH');
    assert.equal((await call(second.id, '/assistant/turn', { question, turnId })).json.code, 'TURN_MISMATCH');
    assert.equal((await call(second.id, `/assistant/turn/${turnId}`)).status, 404);
    assert.equal(calls, 1);
  } finally {
    // Release the blocked provider and settle the first response before teardown, so cleanup completes
    // even if an assertion above failed (the close hook would otherwise wait on the still-pending request).
    release();
    completed = await first;
    assert.equal(completed.status, 200, JSON.stringify(completed.json));
  }
  const billingCount = await f.count('billingLedgerTraces');
  const replay = await call(f.sandboxId, '/assistant/turn', { question, turnId });
  assert.equal(replay.status, 200);
  assert.deepEqual(replay.json, completed.json);
  assert.deepEqual((await call(f.sandboxId, `/assistant/turn/${turnId}`)).json, completed.json);
  assert.equal(calls, 2, 'replay does not call the provider');
  assert.equal(await f.count('billingLedgerTraces'), billingCount, 'replay does not create billing traces');
  const review = await call(f.sandboxId, '');
  assert.equal((review.json.steps as unknown[]).length, 1, JSON.stringify({ review: review.json, requests }));
  assert.equal(await f.count('documents'), 0, 'nothing reached the live books');
  const saved = await db.pool.query<{ draft_count: number }>('select draft_count from assistant."turnExecutions" where turn_id = $1', [turnId]);
  assert.equal(saved.rows[0].draft_count, 1);
  const singleId = randomUUID(), singleQuestion = 'Create a task.';
  const single = await call(f.sandboxId, '/assistant/turn', { question: singleQuestion, turnId: singleId });
  assert.equal(single.status, 200, JSON.stringify(single.json));
  assert.deepEqual((await call(f.sandboxId, '/assistant/turn', { question: singleQuestion, turnId: singleId })).json, single.json);
  assert.equal(calls, 4, 'single-proposal replay does not call the provider');
  assert.equal(((await call(f.sandboxId, '')).json.steps as unknown[]).length, 2, JSON.stringify((requests[3] as { contents: unknown }).contents));
  await db.pool.query(`update assistant."turnExecutions" set completed_at = now() - interval '2 hours' where turn_id = $1`, [turnId]);
  assert.equal((await call(f.sandboxId, '/assistant/turn', { question, turnId })).json.code, 'TURN_EXPIRED');
  assert.equal(calls, 4, 'an expired answer does not allow re-execution');
  assert.equal((await call(f.sandboxId, '/assistant/turn', { question })).json.code, 'TURN_ID_REQUIRED');

  // A database failure after the provider must direct the person to the draft, not suggest a blind retry.
  const originalQuery = db.pool.query;
  db.pool.query = new Proxy(originalQuery, { apply(target, self, args) {
    if (typeof args[0] === 'string' && args[0].includes("set state = 'completed'")) throw new Error('injected reply storage failure');
    return Reflect.apply(target, self, args);
  } });
  t.after(() => { db.pool.query = originalQuery; });
  const failedId = randomUUID(), failedQuestion = 'Explain my work today.';
  const failure = await call(f.sandboxId, '/assistant/turn', { question: failedQuestion, turnId: failedId });
  db.pool.query = originalQuery;
  assert.equal(failure.status, 503);
  assert.equal(failure.json.code, 'TURN_UNCERTAIN');
  assert.match(String(failure.json.message), /Review the draft/);
  assert.equal((await call(f.sandboxId, '/assistant/turn', { question: failedQuestion, turnId: failedId })).json.code, 'TURN_IN_PROGRESS');
  assert.equal(calls, 5, 'a failed completion never runs the provider a second time');
});

test('draft marker commits with the overlay, and an interrupted execution is never taken over', { skip: !url && 'LF_TEST_DATABASE_URL not set', timeout: 60_000 }, async t => {
  const { claimTurn, completeTurn, readExecution } = await import('../server/services/assistantTurnExecution');
  const { reviewSandbox } = await import('../server/commands/sandboxReview');
  const f = await sandboxFixture(db, t, { prefix: 'flo12crash' });
  const req = { user: f.owner } as UserRequest;
  const binding = { workspaceId: f.workspaceId, userId: f.owner.uid, sandboxId: f.sandboxId, scope: 'sandbox' as const, turnId: randomUUID() };
  const question = 'Create all tasks for my review.';
  const claim = await claimTurn(db.pool, binding, question);
  assert.equal(claim.kind, 'claimed');
  if (claim.kind !== 'claimed') throw new Error('expected claim');
  const good = { command: 'tasks.create', input: { task: { assignee: f.owner.uid, title: 'First task', due: '2026-12-31' } } };
  const scope = { workspaceId: f.workspaceId, sandboxId: f.sandboxId };
  await assert.rejects(reviewSandbox(req, scope, { kind: 'add-batch', steps: [good, { command: 'workspace.addmember', input: {} }] }, db, claim.execution));
  let row = await db.pool.query<{ draft_count: number }>('select draft_count from assistant."turnExecutions" where turn_id = $1', [binding.turnId]);
  assert.equal(row.rows[0].draft_count, 0, 'the marker rolled back together with the invalid batch');
  assert.equal((await f.change({ kind: 'review' })).steps.length, 0);
  const draft = await reviewSandbox(req, scope, { kind: 'add', ...good }, db, claim.execution);
  assert.equal(draft.steps.length, 1);
  row = await db.pool.query('select draft_count from assistant."turnExecutions" where turn_id = $1', [binding.turnId]);
  assert.equal(row.rows[0].draft_count, 1);
  // A database refusal while saving the reply also leaves the committed draft and claim intact.
  await assert.rejects(completeTurn(db.pool, claim.execution, 200, { answer: 'x'.repeat(200_000) }));
  assert.deepEqual(await readExecution(db.pool, binding), { kind: 'pending' });
  // This simulates a process stopping after the draft transaction and before a final answer.
  assert.deepEqual(await claimTurn(db.pool, binding, question), { kind: 'pending' });
  assert.deepEqual(await readExecution(db.pool, binding), { kind: 'pending' });
  assert.equal((await f.change({ kind: 'review' })).steps.length, 1);
  await assert.rejects(reviewSandbox(req, scope, { kind: 'add', ...good }, db, { ...claim.execution, attemptId: randomUUID() }), { code: 'TURN_INTERRUPTED' });
  assert.equal((await f.change({ kind: 'review' })).steps.length, 1);
  // A different explicit turn is a different operation, even when the question is identical.
  const next = await claimTurn(db.pool, { ...binding, turnId: randomUUID() }, question);
  assert.equal(next.kind, 'claimed');
  assert.equal(await f.count('documents'), 0);
});

test('claim privacy, retention and closed-sandbox behavior', { skip: !url && 'LF_TEST_DATABASE_URL not set', timeout: 60_000 }, async t => {
  const { claimTurn, completeTurn, readExecution } = await import('../server/services/assistantTurnExecution');
  const { cleanupSandboxes } = await import('../server/db/pg/sandboxHousekeeping');
  const f = await sandboxFixture(db, t, { prefix: 'flo12ttl' });
  const binding = { workspaceId: f.workspaceId, userId: f.owner.uid, sandboxId: f.sandboxId, scope: 'sandbox' as const, turnId: randomUUID() };
  const claim = await claimTurn(db.pool, binding, 'Explain these books');
  assert.equal(claim.kind, 'claimed');
  if (claim.kind !== 'claimed') throw new Error('expected claim');
  assert.equal(await readExecution(db.pool, { ...binding, userId: f.id('another-person') }), null);
  assert.equal(await readExecution(db.pool, { ...binding, workspaceId: f.id('another-book') }), null);
  await completeTurn(db.pool, claim.execution, 200, { status: 'success', answer: 'private answer' });
  await db.pool.query(`update assistant."turnExecutions" set completed_at = now() - interval '2 hours' where turn_id = $1`, [binding.turnId]);
  await cleanupSandboxes(db);
  const row = await db.pool.query<{ reply: unknown }>('select reply from assistant."turnExecutions" where turn_id = $1', [binding.turnId]);
  assert.equal(row.rows[0].reply, null, 'expired answer content is scrubbed while the marker remains');
  assert.deepEqual(await claimTurn(db.pool, binding, 'Explain these books'), { kind: 'expired' });
  await db.pool.query("update sandbox.sandboxes set status = 'closed' where id = $1", [f.sandboxId]);
  await assert.rejects(claimTurn(db.pool, binding, 'Explain these books'), { code: 'SANDBOX_NOT_FOUND' });
});

test('execution claims are server-only and participate in person and workspace erasure', { skip: !url && 'LF_TEST_DATABASE_URL not set' }, async t => {
  const { claimTurn, completeTurn } = await import('../server/services/assistantTurnExecution');
  const { forgetPerson, forgetWorkspace } = await import('../server/services/conversationStore');
  const f = await sandboxFixture(db, t, { prefix: 'flo12erase' });
  const binding = { workspaceId: f.workspaceId, userId: f.owner.uid, sandboxId: f.sandboxId, scope: 'sandbox' as const, turnId: randomUUID() };
  const claim = await claimTurn(db.pool, binding, 'Please check this');
  assert.equal(claim.kind, 'claimed');
  if (claim.kind !== 'claimed') throw new Error('expected claim');
  for (const role of ['anon', 'authenticated', 'service_role', 'lf_sandbox']) {
    const result = await db.pool.query<{ allowed: boolean }>(`select has_table_privilege($1, 'assistant."turnExecutions"', 'SELECT,INSERT,UPDATE,DELETE') as allowed`, [role]);
    assert.equal(result.rows[0].allowed, false, role);
  }
  await forgetPerson(db.pool, f.owner.uid);
  await assert.rejects(completeTurn(db.pool, claim.execution, 200, { answer: 'cannot restore erased answer' }), { code: 'TURN_INTERRUPTED' });
  assert.equal((await db.pool.query('select 1 from assistant."turnExecutions" where turn_id = $1', [binding.turnId])).rowCount, 0);
  const again = await claimTurn(db.pool, { ...binding, turnId: randomUUID() }, 'Please check this');
  assert.equal(again.kind, 'claimed');
  await forgetWorkspace(db.pool, f.workspaceId);
  assert.equal((await db.pool.query('select 1 from assistant."turnExecutions" where sandbox_id = $1', [f.sandboxId])).rowCount, 0);
});

test('the same person cannot reuse a turn ID in another workspace', { skip: !url && 'LF_TEST_DATABASE_URL not set' }, async t => {
  const { claimTurn, readExecution } = await import('../server/services/assistantTurnExecution');
  const f = await sandboxFixture(db, t, { prefix: 'flo12twobooks' });
  const otherWorkspace = f.id('other-workspace');
  await db.doc(`workspaces/${otherWorkspace}`).create({ uid: f.owner.uid, members: [f.owner.uid], name: 'Other books', currency: 'USD' });
  const other = await openSandbox({ user: f.owner } as UserRequest, otherWorkspace, db);
  t.after(async () => {
    await db.pool.query('delete from sandbox.sandboxes where workspace_id = $1', [otherWorkspace]);
    await db.doc(`workspaces/${otherWorkspace}`).delete();
  });
  const turnId = randomUUID();
  const first = { workspaceId: f.workspaceId, userId: f.owner.uid, sandboxId: f.sandboxId, scope: 'sandbox' as const, turnId };
  const second = { workspaceId: otherWorkspace, userId: f.owner.uid, sandboxId: other.id, scope: 'sandbox' as const, turnId };
  assert.equal((await claimTurn(db.pool, first, 'Check these books')).kind, 'claimed');
  assert.deepEqual(await claimTurn(db.pool, second, 'Check these books'), { kind: 'mismatch' });
  assert.equal(await readExecution(db.pool, second), null, 'another workspace cannot read the first workspace answer or status');
  const racedId = randomUUID();
  const raced = await Promise.all([
    claimTurn(db.pool, { ...first, turnId: racedId }, 'Check these books'),
    claimTurn(db.pool, { ...second, turnId: racedId }, 'Check these books'),
  ]);
  assert.deepEqual(raced.map(result => result.kind).sort(), ['claimed', 'mismatch']);
  assert.equal((await db.pool.query('select 1 from assistant."turnExecutions" where user_id = $1 and turn_id = $2', [f.owner.uid, racedId])).rowCount, 1);
});

test('live-read turns claim in the live scope: deduplicated, replayable, and privacy-bound', { skip: !url && 'LF_TEST_DATABASE_URL not set', timeout: 60_000 }, async t => {
  // #1298-2: a live-read turn (no sandbox) must take the same durable claim as a draft turn, so a
  // duplicated request replays the stored reply instead of running the model a second time.
  const f = await sandboxFixture(db, t, { prefix: 'flo12live', workspace: { bypassBilling: true }, tables: ['billingLedgerTraces'] });
  const otherWorkspace = f.id('other-live');
  await db.doc(`workspaces/${otherWorkspace}`).create({ uid: f.owner.uid, members: [f.owner.uid], name: 'Other books', currency: 'USD' });
  t.after(async () => { await db.doc(`workspaces/${otherWorkspace}`).delete(); });
  let calls = 0;
  const app = express(); app.use(express.json());
  app.use('/api/v1/workspaces/:workspaceId/sandboxes', (req, _res, next) => { Object.assign(req, { user: { ...f.owner, aal: 'aal2' } }); next(); },
    createSandboxPersonRouter(db, { turnRateLimit: (_req, _res, next) => next(), modelClient: () => ({ models: { generateContent: async () => { calls++; return { text: 'Here is the balance from your books.' }; } } }) }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/workspaces/${f.workspaceId}/sandboxes`;
  const turn = async (workspaceId: string, body: Record<string, unknown>) => {
    const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/workspaces/${workspaceId}/sandboxes/assistant/turn`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return { status: res.status, json: await res.json() as Record<string, unknown> };
  };
  const turnId = randomUUID(), question = 'What is my cash balance?';
  const first = await turn(f.workspaceId, { question, turnId });
  assert.equal(first.status, 200, JSON.stringify(first.json));
  assert.equal(calls, 1);
  // The claim is scoped 'live' with no sandbox: the person and workspace key it.
  const row = await db.pool.query<{ scope: string; sandbox_id: string | null; state: string }>(
    'select scope, sandbox_id, state from assistant."turnExecutions" where user_id = $1 and turn_id = $2', [f.owner.uid, turnId]);
  assert.deepEqual(row.rows[0], { scope: 'live', sandbox_id: null, state: 'completed' });
  // A replay of the same question and turn id returns the stored reply without a second model call.
  const replay = await turn(f.workspaceId, { question, turnId });
  assert.equal(replay.status, 200);
  assert.deepEqual(replay.json, first.json);
  assert.equal(calls, 1, 'replay does not call the provider');
  // The reply is readable after a dropped connection, in the live scope.
  const stored = await fetch(`${base}/assistant/turn/${turnId}`, { method: 'GET' });
  assert.equal(stored.status, 200);
  assert.deepEqual(await stored.json(), first.json);
  // A different question with the same turn id is a mismatch, not a re-run.
  assert.equal((await turn(f.workspaceId, { question: 'Different question', turnId })).json.code, 'TURN_MISMATCH');
  assert.equal(calls, 1, 'a mismatch does not call the provider');
  // The same turn id cannot be reused in another workspace by the same person.
  assert.equal((await turn(otherWorkspace, { question, turnId })).json.code, 'TURN_MISMATCH');
  // A turn without a turn id is a direct answer, unclaimed, as before.
  const plain = await turn(f.workspaceId, { question });
  assert.equal(plain.status, 200);
  assert.equal(calls, 2, 'an unclaimed direct answer still runs');
  assert.equal((await db.pool.query('select 1 from assistant."turnExecutions" where user_id = $1 and turn_id = $2 and scope = $3',
    [f.owner.uid, turnId, 'live'])).rowCount, 1);
});

test('a concurrent identical live claim reports in-progress, not a terminal mismatch', { skip: !url && 'LF_TEST_DATABASE_URL not set', timeout: 60_000 }, async t => {
  // A live-read claim takes no sandbox lock, so two concurrent identical requests can both read no claim
  // before one wins the insert. The loser must re-read the winner and report in-progress (recoverable),
  // never a terminal TURN_MISMATCH for a request that actually matches.
  const { claimTurn } = await import('../server/services/assistantTurnExecution');
  const f = await sandboxFixture(db, t, { prefix: 'flo12race' });
  const binding = { workspaceId: f.workspaceId, userId: f.owner.uid, sandboxId: null, scope: 'live' as const, turnId: randomUUID() };
  const question = 'What is my balance?';
  const [a, b] = await Promise.all([claimTurn(db.pool, binding, question), claimTurn(db.pool, binding, question)]);
  const kinds = [a.kind, b.kind].sort();
  assert.deepEqual(kinds, ['claimed', 'pending'], `unexpected: ${kinds.join(', ')}`);
  assert.ok(!kinds.includes('mismatch'), 'a matching concurrent retry is never a mismatch');
});

test('the live-turn limit is renewable: only claims in the window count', { skip: !url && 'LF_TEST_DATABASE_URL not set', timeout: 60_000 }, async t => {
  // Live claims have no sandbox to cascade from, so the limit must be renewable: only recent claims count,
  // while older tombstones stay for deduplication. Otherwise a long-lived viewer locks out permanently.
  const { claimTurn } = await import('../server/services/assistantTurnExecution');
  const f = await sandboxFixture(db, t, { prefix: 'flo12limit' });
  t.after(async () => { await db.pool.query(`delete from assistant."turnExecutions" where workspace_id = $1 and scope = 'live'`, [f.workspaceId]).catch(() => undefined); });
  const binding = (turnId: string) => ({ workspaceId: f.workspaceId, userId: f.owner.uid, sandboxId: null, scope: 'live' as const, turnId });
  // Fill the renewable window with 1,000 recent live claims.
  await db.pool.query(`insert into assistant."turnExecutions" (workspace_id, user_id, turn_id, sandbox_id, scope, request_hash, attempt_id)
    select $1, $2, gen_random_uuid(), null, 'live', $3, gen_random_uuid() from generate_series(1, 1000)`,
  [f.workspaceId, f.owner.uid, 'a'.repeat(64)]);
  // The next recent claim is refused at the limit.
  await assert.rejects(claimTurn(db.pool, binding(randomUUID()), 'q'), { code: 'TURN_LIMIT' });
  // Age every claim past the renewable window: the limit resets and a fresh claim is allowed again.
  await db.pool.query(`update assistant."turnExecutions" set created_at = now() - interval '2 hours' where workspace_id = $1 and user_id = $2 and scope = 'live'`,
    [f.workspaceId, f.owner.uid]);
  assert.equal((await claimTurn(db.pool, binding(randomUUID()), 'q')).kind, 'claimed', 'the renewable limit resets');
});

test('concurrent live claims with different turn IDs respect the limit (serialized)', { skip: !url && 'LF_TEST_DATABASE_URL not set', timeout: 60_000 }, async t => {
  // Without serialization, two concurrent requests with different turn IDs could both read 999 and both
  // insert (the unique index does not conflict for different IDs), admitting 1001. The advisory lock
  // serializes the check+insert, so at most one is admitted and the total stays bounded.
  const { claimTurn } = await import('../server/services/assistantTurnExecution');
  const f = await sandboxFixture(db, t, { prefix: 'flo12lock' });
  t.after(async () => { await db.pool.query(`delete from assistant."turnExecutions" where workspace_id = $1 and scope = 'live'`, [f.workspaceId]).catch(() => undefined); });
  const binding = (turnId: string) => ({ workspaceId: f.workspaceId, userId: f.owner.uid, sandboxId: null, scope: 'live' as const, turnId });
  await db.pool.query(`insert into assistant."turnExecutions" (workspace_id, user_id, turn_id, sandbox_id, scope, request_hash, attempt_id)
    select $1, $2, gen_random_uuid(), null, 'live', $3, gen_random_uuid() from generate_series(1, 999)`,
  [f.workspaceId, f.owner.uid, 'a'.repeat(64)]);
  const results = await Promise.allSettled([
    claimTurn(db.pool, binding(randomUUID()), 'q1'),
    claimTurn(db.pool, binding(randomUUID()), 'q2'),
  ]);
  const accepted = results.filter(r => r.status === 'fulfilled' && r.value.kind === 'claimed').length;
  const rejected = results.filter(r => r.status === 'rejected').length;
  assert.equal(accepted + rejected, 2);
  assert.ok(accepted <= 1, `at most one admitted, got ${accepted}`);
  const { rows } = await db.pool.query<{ n: number }>('select count(*)::int as n from assistant."turnExecutions" where workspace_id = $1 and scope = $2', [f.workspaceId, 'live']);
  assert.ok(rows[0].n <= 1000, `total bounded at 1000, got ${rows[0].n}`);
});

test('a reply larger than the reply column still completes the claim and delivers the full answer', { skip: !url && 'LF_TEST_DATABASE_URL not set', timeout: 60_000 }, async t => {
  // A huge provider answer would exceed the 65536-byte reply column and fail completeTurn (TURN_UNCERTAIN).
  // The persisted reply is bounded; the caller still receives the full answer and the claim completes.
  const f = await sandboxFixture(db, t, { prefix: 'flo12size', workspace: { bypassBilling: true } });
  const huge = 'x'.repeat(80_000);
  const app = express(); app.use(express.json());
  app.use('/api/v1/workspaces/:workspaceId/sandboxes', (req, _res, next) => { Object.assign(req, { user: { ...f.owner, aal: 'aal2' } }); next(); },
    createSandboxPersonRouter(db, { turnRateLimit: (_req, _res, next) => next(), modelClient: () => ({ models: { generateContent: async () => ({ text: huge }) } }) }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/workspaces/${f.workspaceId}/sandboxes`;
  const turnId = randomUUID();
  const res = await fetch(`${base}/assistant/turn`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ question: 'Give me a long answer.', turnId }) });
  const body = await res.json() as Record<string, unknown>;
  assert.equal(res.status, 200, JSON.stringify(body).slice(0, 200));
  assert.equal(body.answer, huge, 'the caller still receives the full answer');
  const row = await db.pool.query<{ state: string; reply: unknown }>('select state, reply from assistant."turnExecutions" where user_id = $1 and turn_id = $2 and scope = $3', [f.owner.uid, turnId, 'live']);
  assert.equal(row.rows[0].state, 'completed', 'the claim completes instead of failing TURN_UNCERTAIN');
  // Prove against the column's actual JSONB constraint (check pg_column_size(reply) <= 65536), not the
  // JSON text length: jsonb on-disk size is what the constraint measures.
  const { rows: [size] } = await db.pool.query<{ n: number }>('select pg_column_size(reply) as n from assistant."turnExecutions" where user_id = $1 and turn_id = $2 and scope = $3', [f.owner.uid, turnId, 'live']);
  assert.ok(size.n <= 65536, `the stored reply fits the JSONB column cap (pg_column_size=${size.n})`);
});

test('a multibyte reply larger than the reply column still completes and is truncated by byte size', { skip: !url && 'LF_TEST_DATABASE_URL not set', timeout: 60_000 }, async t => {
  // Hebrew answers are 2 bytes per character in UTF-8 but 1 UTF-16 code unit, so truncating by code
  // units would overflow the 65536-byte reply column. The persisted reply must be bounded by encoded
  // bytes; the caller still receives the full answer and the claim completes (no TURN_UNCERTAIN).
  const f = await sandboxFixture(db, t, { prefix: 'flo12mb', workspace: { bypassBilling: true } });
  const huge = 'חיבור ארוךมาก'.repeat(3_000);
  assert.ok(Buffer.byteLength(huge) > 65_536, 'precondition: the answer itself exceeds the byte cap');
  const app = express(); app.use(express.json());
  app.use('/api/v1/workspaces/:workspaceId/sandboxes', (req, _res, next) => { Object.assign(req, { user: { ...f.owner, aal: 'aal2' } }); next(); },
    createSandboxPersonRouter(db, { turnRateLimit: (_req, _res, next) => next(), modelClient: () => ({ models: { generateContent: async () => ({ text: huge }) } }) }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/workspaces/${f.workspaceId}/sandboxes`;
  const turnId = randomUUID();
  const res = await fetch(`${base}/assistant/turn`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ question: 'Give me a long Hebrew answer.', turnId }) });
  const body = await res.json() as Record<string, unknown>;
  assert.equal(res.status, 200, JSON.stringify(body).slice(0, 200));
  assert.equal(body.answer, huge, 'the caller still receives the full answer');
  const row = await db.pool.query<{ state: string; reply: unknown }>('select state, reply from assistant."turnExecutions" where user_id = $1 and turn_id = $2 and scope = $3', [f.owner.uid, turnId, 'live']);
  assert.equal(row.rows[0].state, 'completed', 'the claim completes instead of failing TURN_UNCERTAIN');
  // Prove against the actual JSONB constraint (pg_column_size), which for multibyte text can differ from
  // the JSON text length.
  const { rows: [size] } = await db.pool.query<{ n: number }>('select pg_column_size(reply) as n from assistant."turnExecutions" where user_id = $1 and turn_id = $2 and scope = $3', [f.owner.uid, turnId, 'live']);
  assert.ok(size.n <= 65536, `the stored reply fits the JSONB column cap (pg_column_size=${size.n})`);
  assert.ok(typeof row.rows[0].reply === 'object' && typeof (row.rows[0].reply as { answer?: string }).answer === 'string', 'the stored reply keeps the answer field');
});

test('a reply with large metadata, links and a multibyte answer is proven against the JSONB column cap', { skip: !url && 'LF_TEST_DATABASE_URL not set', timeout: 60_000 }, async t => {
  // The reply column constraint is check (pg_column_size(reply) <= 65536) on the jsonb value, not the JSON
  // text length. A body carrying large usage/memory metadata, many links and a multibyte answer must be
  // bounded so completeTurn succeeds and the stored jsonb fits the actual constraint — proven via pg_column_size.
  const { claimTurn, completeTurn } = await import('../server/services/assistantTurnExecution');
  const { fitReplyBody } = await import('../server/services/assistantTurnHandler');
  const f = await sandboxFixture(db, t, { prefix: 'flo12jsonb' });
  t.after(async () => { await db.pool.query(`delete from assistant."turnExecutions" where workspace_id = $1 and scope = 'live'`, [f.workspaceId]).catch(() => undefined); });
  const turnId = randomUUID();
  const claim = await claimTurn(db.pool, { workspaceId: f.workspaceId, userId: f.owner.uid, sandboxId: null, scope: 'live', turnId }, 'Give me a full answer with links.');
  assert.equal(claim.kind, 'claimed', 'the live claim is taken');
  const execution = claim.execution;
  const hugeAnswer = 'חיבור ארוך עם הסודות'.repeat(4_000);
  const links = Array.from({ length: 500 }, (_, i) => ({ collection: 'transactions', id: `txn-${i}`, title: `A very long link title number ${i} `.repeat(5) }));
  const body = {
    status: 'success',
    answer: hugeAnswer,
    links,
    memory: { messages: 200, compressed: false, historyTokens: 4096, summary: 'a long summary '.repeat(200) },
    usage: { turns: 1, modelTurns: 1, inputTokens: 999999, outputTokens: 999999, costCents: 12345, credits: { used: 99999 } },
    path: 'model',
  };
  // Precondition: the raw body is far over the byte cap, so it must be bounded before persisting.
  assert.ok(Buffer.byteLength(JSON.stringify(body)) > 65_536, 'precondition: the raw body exceeds the cap');
  await completeTurn(db.pool, execution, 200, fitReplyBody(body));
  const { rows: [row] } = await db.pool.query<{ state: string; reply: unknown }>('select state, reply from assistant."turnExecutions" where user_id = $1 and turn_id = $2 and scope = $3', [f.owner.uid, turnId, 'live']);
  assert.equal(row.state, 'completed', 'completeTurn succeeds with the bounded body (no constraint violation)');
  const { rows: [size] } = await db.pool.query<{ n: number }>('select pg_column_size(reply) as n from assistant."turnExecutions" where user_id = $1 and turn_id = $2 and scope = $3', [f.owner.uid, turnId, 'live']);
  assert.ok(size.n <= 65536, `the stored jsonb fits the actual column constraint (pg_column_size=${size.n})`);
  const stored = row.reply as { status?: string; answer?: string; path?: string };
  assert.equal(stored.status, 'success', 'the stored reply keeps the status');
  assert.equal(stored.path, 'model', 'the stored reply keeps the path');
  assert.equal(typeof stored.answer, 'string', 'the stored reply keeps a (bounded) answer');
});

test('tombstone cleanup compacts an aged live claim but never frees its turn ID for re-execution', { skip: !url && 'LF_TEST_DATABASE_URL not set', timeout: 60_000 }, async t => {
  // #1/#2: completing a live claim and later compacting its tombstone (past retention) must bound the row's
  // data WITHOUT deleting it. Deleting would free the (workspace_id, user_id, turn_id) key, letting the
  // same turn ID claim again and run the model a second time. The retained tombstone must keep the key
  // occupied so a late retry is refused as expired, never re-executed.
  const { claimTurn, completeTurn, LIVE_TOMBSTONE_RETENTION } = await import('../server/services/assistantTurnExecution');
  const { cleanupSandboxes } = await import('../server/db/pg/sandboxHousekeeping');
  const f = await sandboxFixture(db, t, { prefix: 'flo12tomb' });
  t.after(async () => { await db.pool.query(`delete from assistant."turnExecutions" where workspace_id = $1 and scope = 'live'`, [f.workspaceId]).catch(() => undefined); });
  const turnId = randomUUID();
  const claim = await claimTurn(db.pool, { workspaceId: f.workspaceId, userId: f.owner.uid, sandboxId: null, scope: 'live', turnId }, 'What is my balance?');
  assert.equal(claim.kind, 'claimed');
  await completeTurn(db.pool, claim.execution, 200, { status: 'success', answer: 'The balance is 1,000.', path: 'books' });
  // Age the completed claim past the retention window, then run the daily housekeeping at the current
  // time. The claim's timestamp is in the past, so the retention compaction fires for it; other tests'
  // fresh sandboxes (expires_at in the future) are untouched, keeping this test isolated in a shared DB.
  await db.pool.query(`update assistant."turnExecutions" set completed_at = now() - interval '10 days' where workspace_id = $1 and turn_id = $2 and scope = 'live'`, [f.workspaceId, turnId]);
  await cleanupSandboxes(db, new Date());
  // The row is retained (not deleted) and compacted: reply nulled, tiny.
  const { rows: [tomb] } = await db.pool.query<{ state: string; reply: unknown; scope: string }>('select state, reply, scope from assistant."turnExecutions" where workspace_id = $1 and turn_id = $2 and scope = $3', [f.workspaceId, turnId, 'live']);
  assert.equal(tomb.state, 'completed', 'the tombstone row is retained, not deleted');
  assert.equal(tomb.reply, null, 'the tombstone is compacted: its heavy reply is gone');
  // A late retry with the same turn ID is refused as expired — the model never runs again.
  const retry = await claimTurn(db.pool, { workspaceId: f.workspaceId, userId: f.owner.uid, sandboxId: null, scope: 'live', turnId }, 'What is my balance?');
  assert.equal(retry.kind, 'expired', 'an aged tombstone refuses the turn ID as expired, not re-executed');
  // The unique key still holds exactly one row for this turn ID (no duplicate execution record).
  const { rows: [count] } = await db.pool.query<{ n: number }>('select count(*)::int as n from assistant."turnExecutions" where user_id = $1 and turn_id = $2', [f.owner.uid, turnId]);
  assert.equal(count.n, 1, 'exactly one row holds the turn ID after compaction');
  assert.ok(LIVE_TOMBSTONE_RETENTION, 'retention window is exported for the housekeeping bound');
});

test('an interrupted live claim is abandoned past the window, bounded and never re-run', { skip: !url && 'LF_TEST_DATABASE_URL not set', timeout: 60_000 }, async t => {
  // An interrupted live claim (claimed, request dropped, never completed) stays 'running' forever unless
  // bounded. Housekeeping abandons it past the window so it does not linger as a live 'running' record,
  // but RETAINS the row so its turn ID key still blocks a late retry from re-running the model.
  const { claimTurn, LIVE_INTERRUPTED_WINDOW } = await import('../server/services/assistantTurnExecution');
  const { cleanupSandboxes } = await import('../server/db/pg/sandboxHousekeeping');
  const f = await sandboxFixture(db, t, { prefix: 'flo12abandon' });
  t.after(async () => { await db.pool.query(`delete from assistant."turnExecutions" where workspace_id = $1 and scope = 'live'`, [f.workspaceId]).catch(() => undefined); });
  const turnId = randomUUID();
  // Claim a live execution and leave it 'running' (the request is interrupted before completion).
  const claim = await claimTurn(db.pool, { workspaceId: f.workspaceId, userId: f.owner.uid, sandboxId: null, scope: 'live', turnId }, 'What is my balance?');
  assert.equal(claim.kind, 'claimed');
  // Before the window: the claim is still running, a retry reports in-progress (not re-run).
  const before = await claimTurn(db.pool, { workspaceId: f.workspaceId, userId: f.owner.uid, sandboxId: null, scope: 'live', turnId }, 'What is my balance?');
  assert.equal(before.kind, 'pending', 'an in-window interrupted claim reports in-progress, not re-run');
  // Age the claim past the abandonment window and run housekeeping at the current time. The claim's
  // created_at is in the past, so the abandonment fires for it; other tests' fresh sandboxes are untouched.
  await db.pool.query(`update assistant."turnExecutions" set created_at = now() - interval '3 hours' where workspace_id = $1 and turn_id = $2 and scope = 'live'`, [f.workspaceId, turnId]);
  await cleanupSandboxes(db, new Date());
  // The claim is now an abandoned tombstone: bounded, retained, not 'running'.
  const { rows: [abandoned] } = await db.pool.query<{ state: string; abandoned_at: Date | null; reply: unknown }>('select state, abandoned_at, reply from assistant."turnExecutions" where workspace_id = $1 and turn_id = $2 and scope = $3', [f.workspaceId, turnId, 'live']);
  assert.equal(abandoned.state, 'abandoned', 'the interrupted claim is abandoned, not left running');
  assert.ok(abandoned.abandoned_at, 'the abandoned claim is stamped');
  assert.equal(abandoned.reply, null, 'the abandoned tombstone is bounded');
  // A late retry is refused as expired — the model never runs again, and the row is retained.
  const retry = await claimTurn(db.pool, { workspaceId: f.workspaceId, userId: f.owner.uid, sandboxId: null, scope: 'live', turnId }, 'What is my balance?');
  assert.equal(retry.kind, 'expired', 'an abandoned claim refuses the turn ID as expired, not re-executed');
  const { rows: [count] } = await db.pool.query<{ n: number }>('select count(*)::int as n from assistant."turnExecutions" where user_id = $1 and turn_id = $2', [f.owner.uid, turnId]);
  assert.equal(count.n, 1, 'exactly one row holds the turn ID after abandonment');
  assert.ok(LIVE_INTERRUPTED_WINDOW, 'abandonment window is exported for the housekeeping bound');
});

test('a live-read TURN_UNCERTAIN failure is scope-aware (no draft to review)', { skip: !url && 'LF_TEST_DATABASE_URL not set', timeout: 60_000 }, async t => {
  // A live-read turn has no draft. If completion fails after the claim, the TURN_UNCERTAIN recovery must
  // not tell the viewer to review a draft; it must point at a new question.
  const f = await sandboxFixture(db, t, { prefix: 'flo12uncertain', workspace: { bypassBilling: true } });
  let calls = 0;
  const app = express(); app.use(express.json());
  app.use('/api/v1/workspaces/:workspaceId/sandboxes', (req, _res, next) => { Object.assign(req, { user: { ...f.owner, aal: 'aal2' } }); next(); },
    createSandboxPersonRouter(db, { turnRateLimit: (_req, _res, next) => next(), modelClient: () => ({ models: { generateContent: async () => { calls++; return { text: 'Here is the balance.' }; } } }) }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/workspaces/${f.workspaceId}/sandboxes`;
  const turnId = randomUUID();
  // Inject a reply-storage failure so completeTurn fails after the provider ran.
  const originalQuery = db.pool.query;
  db.pool.query = new Proxy(originalQuery, { apply(target, self, args) {
    if (typeof args[0] === 'string' && args[0].includes("set state = 'completed'")) throw new Error('injected reply storage failure');
    return Reflect.apply(target, self, args);
  } });
  t.after(() => { db.pool.query = originalQuery; });
  const res = await fetch(`${base}/assistant/turn`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ question: 'What is my balance?', turnId }) });
  db.pool.query = originalQuery;
  const body = await res.json() as Record<string, unknown>;
  assert.equal(res.status, 503, JSON.stringify(body));
  assert.equal(body.code, 'TURN_UNCERTAIN');
  assert.doesNotMatch(String(body.message), /Review the draft/, 'a live-read turn has no draft to review');
  assert.match(String(body.message), /new question|fresh answer/i, 'the live-read recovery points at a new question');
  assert.equal(calls, 1, 'the provider ran once and a failed completion never reruns it');
});

test('a journal entry in a group of drafts gets the books\' own id, which the model is told to leave out', { skip: !url && 'LF_TEST_DATABASE_URL not set', timeout: 60_000 }, async t => {
  const f = await sandboxFixture(db, t, { prefix: 'flobatchid', workspace: { bypassBilling: true }, tables: ['billingLedgerTraces'] });
  const entry = { transaction: { date: '2026-06-30', description: 'June rent', lines: [{ accountId: f.id('rent'), amountCents: 10000 }, { accountId: f.id('bank'), amountCents: -10000 }] } };
  let calls = 0;
  const seen: string[] = [];
  const app = express(); app.use(express.json());
  app.use('/api/v1/workspaces/:workspaceId/sandboxes', (req, _res, next) => { Object.assign(req, { user: { ...f.owner, aal: 'aal2' } }); next(); },
    createSandboxPersonRouter(db, { turnRateLimit: (_req, _res, next) => next(), modelClient: () => ({ models: { generateContent: async request => {
      seen.push(JSON.stringify((request as unknown as { contents: unknown }).contents));
      return ++calls === 1 ? { functionCalls: [{ name: 'propose_batch', args: { steps: [{ command: 'journal.create', input: entry }] } }] } : { text: 'The entry is ready for review.' };
    } } }) }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/workspaces/${f.workspaceId}/sandboxes/${f.sandboxId}`;
  await fetch(`${base}/assistant/turn`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ question: 'Create all the journal entries for this.', turnId: randomUUID() }) });
  const review = await (await fetch(base)).json() as { steps: Array<{ command: string; input: { transaction: { workspaceId?: string } } }> };
  assert.deepEqual(review.steps.map(step => [step.command, step.input.transaction.workspaceId]), [['journal.create', f.workspaceId]], seen.at(-1));
});
