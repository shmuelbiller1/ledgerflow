/**
 * #1470 E17 (docs/PLAN.md §22): a connected app asks what it cannot know together and once, a person answers in the app, and
 * a person hears about waiting work at most once a day. On the real database and the real routes.
 */
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { Server } from 'node:http';
import { insertUser, makeAccount, makeWorkspace, restoreEnv, saveEnv, setTestEnv, startServer, type CreateApp, type Db } from './helpers/secHarness';
import { consentAgentGrant, exchangeAgentGrantCode, resolveAgentGrantContext, revokeAgentGrant, type AgentGrantRecord } from '../server/auth/agentGrant';
import { answerQuestions, partnerAskQuestions, waitingQuestions } from '../server/services/agentQuestions';
import { partnerGetStatus } from '../server/services/agentWorkRequests';
import { partnerPrepareDrafts } from '../server/services/agentPrepare';
import { tellUntoldWork } from '../server/services/agentWaiting';
import type { PartnerQuestion } from '../lib/agentPartnerContract';

const hasDb = Boolean(process.env.LF_TEST_DATABASE_URL);
const DAY = 86_400_000;

describe('Questions of a connected app (PostgreSQL)', { skip: !hasDb && 'needs LF_TEST_DATABASE_URL' }, () => {
  const tag = crypto.randomBytes(4).toString('hex');
  const ws = `ws_aq_${tag}`; const otherWs = `ws_ax_${tag}`;
  const owner = crypto.randomUUID(); const keeper = crypto.randomUUID(); const viewer = crypto.randomUUID();
  let db: Db; let server: Server | undefined; let base = ''; let token = ''; let grantId = '';
  let savedEnv: Record<string, string | undefined> = {};

  const call = async (method: string, path: string, body?: unknown, use = token) => {
    const response = await fetch(`${base}/api/v1/agent/v1${path}`, { method, headers: { Authorization: `Bearer ${use}`, 'Content-Type': 'application/json', 'X-LedgerFlow-Request': '1' }, ...(body ? { body: JSON.stringify(body) } : {}) });
    const text = await response.text();
    return { status: response.status, text, json: JSON.parse(text) as { code?: string; status?: string; kind?: string; reviewUrl: string; questions: PartnerQuestion[]; items: Array<{ id: string; kind: string }> } };
  };
  const connect = async (clientId: string, operations: string[], workspaceId = ws) => {
    const made = await consentAgentGrant(db, workspaceId, { uid: owner, email: `owner_${tag}@questions.test` }, { clientId, clientName: `App ${clientId}`, purpose: 'Keeping the books', operations } as unknown as Parameters<typeof consentAgentGrant>[3]);
    return { id: made.grant.id, token: (await exchangeAgentGrantCode(db, { grantId: made.grant.id, code: made.authorizationCode })).access_token };
  };
  const kept = async (id = grantId) => (await db.collection('agentGrants').doc(id).get()).data() as AgentGrantRecord;
  const context = async (now: number, id = grantId) => {
    const grant = await kept(id);
    return resolveAgentGrantContext(db, { grantId: grant.id, clientId: grant.clientId, personId: grant.personId, workspaceId: grant.workspaceId, tokenVersion: grant.tokenVersion, scope: grant.operations, aud: 'ledgerflow-agent-api', iss: 'ledgerflow', iat: 0, exp: Math.floor(now / 1000) + 60 }, now);
  };
  const workspace = async (id = ws) => (await db.collection('workspaces').doc(id).get()).data() as Record<string, unknown>;
  const waiting = async (uid = owner) => (await waitingQuestions(db, await workspace(), ws, uid)).flatMap(app => app.questions);
  const answer = async (uid: string, answers: unknown[], id = ws) => answerQuestions(db, await workspace(id), id, { uid }, { answers });
  const askTwoAnswerOne = async () => {
    const { json } = await call('POST', '/questions', { questions: [{ question: 'Who is Willow Studio?' }, { question: 'Which month is it for?' }] });
    await answer(owner, [{ grantId, id: json.questions[0].id, answer: 'A customer' }]);
  };
  const notices = async () => (await db.collection('notifications').where('workspaceId', '==', ws).get()).docs.map(doc => doc.data()!);
  const line = (id: string, more: object = {}) => db.collection('bankLines').doc(`${ws}_${id}`).set({
    id: `${ws}_${id}`, workspaceId: ws, accountId: `${ws}_cash`, date: '2026-03-11', amountCents: -2500, currency: 'JPY', status: 'pending', description: `HARBOR PRINT ${id}`, ...more,
  });

  before(async () => {
    savedEnv = { ...saveEnv(), LF_AGENT_RATE_LIMIT_PER_MIN: process.env.LF_AGENT_RATE_LIMIT_PER_MIN, APP_URL: process.env.APP_URL };
    setTestEnv('agentquestions');
    process.env.SESSION_SECRET = 'test-agent-questions-session-secret-000000000000001';
    process.env.LF_AGENT_RATE_LIMIT_PER_MIN = '1000';
    const { getDb } = await import('../server/db/firestore');
    const { createApp } = await import('../../server') as { createApp: CreateApp };
    db = getDb();
    for (const [uid, name] of [[owner, 'owner'], [keeper, 'keeper'], [viewer, 'viewer']]) await insertUser(db, uid, `${name}_${tag}@questions.test`);
    for (const id of [ws, otherWs]) {
      await makeWorkspace(db, id, `Books ${id}`, owner, { [owner]: 'owner', [keeper]: 'bookkeeper', [viewer]: 'viewer' });
      await makeAccount(db, `${id}_exp`, id, '6000', 'Office Supplies', 'expense', 'Expense');
      await makeAccount(db, `${id}_cash`, id, '1000', 'Cash', 'asset', 'Cash');
    }
    for (const id of ['a', 'b']) await line(id);
    ({ server } = await startServer(createApp));
    base = `http://127.0.0.1:${(server!.address() as { port: number }).port}`;
    process.env.APP_URL = base;
    ({ id: grantId, token } = await connect('asks', ['drafts.prepare']));
  });

  after(async () => {
    if (server) await new Promise<void>(resolve => server!.close(() => resolve()));
    restoreEnv(savedEnv);
    if (!db) return;
    await db.pool.query('delete from sandbox.sandboxes where workspace_id = any($1)', [[ws, otherWs]]).catch(() => {});
    for (const table of ['agentGrants', 'agentClients', 'chartAccounts', 'bankLines', 'notifications', 'auditLogs', 'workspaces']) {
      await db.pool.query(`delete from public."${table}" where workspace_id = any($1) or id = any($1)`, [[ws, otherWs]]).catch(() => {});
    }
    await db.terminate().catch(() => {});
  });

  test('questions are asked together, once, also by two copies of a call at the same moment', async () => {
    const questions = [
      { question: 'What was the payment to Harbor Print for?', bankLineId: `${ws}_a`, choices: [{ label: 'Office supplies', accountId: `${ws}_exp` }, { label: 'A private purchase' }] },
      { question: 'Is card 4111 1111 1111 1111 still used?' },
    ];
    const [first, second] = await Promise.all([call('POST', '/questions', { questions }), call('POST', '/questions', { questions })]);
    assert.deepEqual([first.status, second.status], [200, 200], first.text + second.text);
    const again = await call('POST', '/questions', { questions: [{ ...questions[0], question: ' what was  the payment to HARBOR print for?' }] });
    assert.equal(again.json.questions[0].id, first.json.questions[0].id);
    assert.equal((await kept()).questions?.length, 2);
    assert.match(first.json.reviewUrl, /sandboxId=questions&workspaceId=.*&draft=questions#sandbox-review$/);
    assert.doesNotMatch(first.text, /4111 1111/);
    const told = await notices();
    assert.deepEqual(told.map(row => [row.uid, row.title]), [[owner, 'App asks has 2 questions for you']]);
  });

  test('the person sees the bank line in its own currency; a viewer and a bookkeeper see nothing', async () => {
    const shown = await waiting();
    assert.equal(shown.length, 2);
    assert.deepEqual(shown[0].line, { date: '2026-03-11', description: 'HARBOR PRINT a', amountCents: -2500, currency: 'JPY' });
    assert.deepEqual([await waiting(keeper), await waiting(viewer)], [[], []]);
    await assert.rejects(answer(keeper, [{ grantId, id: shown[0].id, answer: 'Paper' }]), { status: 404 });
  });

  test('answers are saved together, given to the app without the person\'s name, and the first one stays', async () => {
    const [paper, card] = await waiting();
    const entriesBefore = (await db.collection('transactions').where('workspaceId', '==', ws).get()).docs.length;
    assert.deepEqual((await answer(owner, [{ grantId, id: paper.id, answer: 'Office supplies', accountId: `${ws}_exp` }, { grantId, id: card.id, skip: true }])).saved, [paper.id, card.id]);
    assert.deepEqual((await answer(owner, [{ grantId, id: paper.id, answer: 'Something else' }])).saved, []);
    const status = await call('GET', '/status/questions');
    assert.deepEqual([status.json.kind, status.json.status], ['questions', 'answered'], status.text);
    const row = status.json.questions.find(question => question.id === paper.id)!;
    assert.deepEqual([row.status, row.answer, row.accountId], ['answered', 'Office supplies', `${ws}_exp`]);
    assert.equal(status.json.questions.find(question => question.id === card.id)!.status, 'skipped');
    assert.equal(status.text.includes(owner), false);
    assert.equal((await call('GET', '/status')).json.items[0].id, 'questions');
    assert.equal((await db.collection('transactions').where('workspaceId', '==', ws).get()).docs.length, entriesBefore, 'an answer records nothing');
    const audit = await db.pool.query(`select count(*)::int as n from public."auditLogs" where workspace_id = $1 and data->>'action' = 'AGENT_QUESTIONS_ANSWERED'`, [ws]);
    assert.equal(audit.rows[0].n, 1);
    const asked = await call('POST', '/questions', { questions: [{ question: 'What was the payment to Harbor Print for?', bankLineId: `${ws}_a` }] });
    assert.equal(asked.json.questions[0].answer, 'Office supplies', 'the same question gets its answer, not a new wait');
  });

  test('a question about a line that was dealt with meanwhile goes away by itself', async () => {
    await call('POST', '/questions', { questions: [{ question: 'And what was this one?', bankLineId: `${ws}_b` }] });
    assert.equal((await waiting()).length, 1);
    await line('b', { status: 'matched', matchedTransactionId: 'tx' });
    assert.equal((await waiting()).length, 0);
    const { json } = await call('GET', '/status/questions');
    assert.deepEqual(json.questions.map(row => row.status).sort(), ['answered', 'not_needed', 'skipped']);
  });

  test('nothing of other books, no more than fits, and not without the permission to prepare', async () => {
    const ask = (question: object, use = token) => call('POST', '/questions', { questions: [{ question: 'Which account is right?', ...question }] }, use);
    assert.equal((await ask({ choices: [{ label: 'That one', accountId: `${otherWs}_exp` }] })).status, 404);
    assert.equal((await ask({ bankLineId: `${otherWs}_line` })).status, 404);
    await assert.rejects(answer(owner, [{ grantId, id: 'q_x', answer: 'Yes' }], otherWs), { status: 404 });
    assert.equal((await ask({}, (await connect('reads', ['reports.read'])).token)).status, 403);
    const many = (from: number) => call('POST', '/questions', { questions: Array.from({ length: 20 }, (_, i) => ({ question: `Question number ${from + i}?` })) });
    assert.deepEqual([(await many(0)).status, (await many(20)).status, (await many(40)).status], [200, 200, 409]);
    assert.equal((await waiting()).length, 40);
  });

  test('one notice a day in a set of books; what came later is told the next day, only while it waits', async () => {
    const { id } = await connect('second', ['drafts.prepare']);
    const now = Date.now();
    const steps = [{ action: 'journal.create', input: { transaction: { date: '2026-03-20', description: 'Paper', lines: [{ accountId: `${ws}_exp`, amountCents: 100 }, { accountId: `${ws}_cash`, amountCents: -100 }] } } }];
    await partnerPrepareDrafts(db, await context(now, id), { steps }, 'first-key-0001', now);
    assert.equal((await notices()).length, 1, 'the person was told today already');
    assert.ok((await kept(id)).untoldSince);
    assert.equal(await tellUntoldWork(db, now, ws), 0, 'not on the same day');
    await db.collection('agentGrants').doc(grantId).update({ questions: [], untoldSince: null });
    assert.equal(await tellUntoldWork(db, now + DAY, ws), 1);
    assert.deepEqual((await notices()).map(row => row.title).sort(), ['App asks has 2 questions for you', 'Work from App second still waits for you']);
    assert.equal(await tellUntoldWork(db, now + 2 * DAY, ws), 0, 'told once, not every day');

    // asked and answered before the next day: nobody is told
    await partnerAskQuestions(db, await context(now + DAY), { questions: [{ question: 'Is this still open?' }] }, now + DAY);
    const [open] = await waiting();
    await answer(owner, [{ grantId, id: open.id, answer: 'Yes' }]);
    assert.equal(await tellUntoldWork(db, now + 2 * DAY, ws), 0);
    assert.equal((await kept()).untoldSince, null);
  });

  test('a document to look at waits too, and a notice that did not go out is tried again the next day', async () => {
    const now = Date.now();
    const ref = db.collection('agentGrants').doc(grantId);
    const today = new Date(now).toISOString().slice(0, 10);
    const request = { id: 'wr', kind: 'review_evidence', evidenceId: 'ev', status: 'requested', createdAt: today, updatedAt: today };
    await ref.update({ questions: [], openSandboxId: null, workRequests: [request], untoldSince: today });
    // the notice of that day exists already, as when another app told it or the first try failed half way
    const { notificationId } = await import('../server/services/notificationService');
    const inThree = new Date(now + 3 * DAY).toISOString().slice(0, 10);
    await db.collection('notifications').doc(notificationId(ws, `waiting:${inThree}`, owner)).set({ workspaceId: ws, uid: owner, title: 'Told by another app' });
    assert.equal(await tellUntoldWork(db, now + 3 * DAY, ws), 0);
    assert.equal((await kept()).untoldSince, today, 'still to be told');
    assert.equal(await tellUntoldWork(db, now + 4 * DAY, ws), 1);
    assert.equal((await notices()).find(row => row.title === 'Work from App asks still waits for you')?.linkTab, 'settings');
    assert.equal((await kept()).untoldSince, null);
    await ref.update({ workRequests: [] });
  });

  test('allowing the app again keeps its questions and their answers', async () => {
    await askTwoAnswerOne();
    const before = (await kept()).questions;
    assert.ok(before?.some(row => row.status === 'answered') && before.some(row => row.status === 'open'));
    ({ token } = await connect('asks', ['drafts.prepare']));
    assert.deepEqual((await kept()).questions, before);
    const asked = await call('POST', '/questions', { questions: [{ question: 'Who is Willow Studio?' }] });
    assert.equal(asked.json.questions[0].answer, 'A customer', asked.text);
    await answer(owner, (await waiting()).map(row => ({ grantId, id: row.id, skip: true })));
  });

  test('a disconnected app has no questions any more', async () => {
    await call('POST', '/questions', { questions: [{ question: 'One last question?' }] });
    assert.equal((await waiting()).length, 1);
    const before = await context(Date.now());
    await revokeAgentGrant(db, ws, grantId, { uid: owner });
    await assert.rejects(partnerGetStatus(db, before, 'questions'), { status: 401 }, 'also when the call had begun before');
    assert.equal((await waiting()).length, 0);
    await assert.rejects(answer(owner, [{ grantId, id: 'q_x', answer: 'Yes' }]), { status: 404 });
  });

  test('a draft that differs from a rule carries the suggestion only with books.read, still waits, and other books see nothing (SF-15)', async () => {
    await makeAccount(db, `${ws}_phone`, ws, '6010', 'Phone', 'expense', 'Expense');
    for (const id of [ws, otherWs]) await makeAccount(db, `${id}_ap`, id, '2000', 'Accounts Payable', 'liability', 'Accounts Payable');
    const rule = async (field: string, times: number) => db.pool.query(`insert into assistant."rememberedDecisions" (workspace_id, command_name, subject, field, cases, choices)
      values ($1,'bill.create','vendorId:v1',$2,$3,$4)`, [ws, field, times, JSON.stringify({ [`${ws}_phone`]: times })]);
    await rule('accountId', 2); await rule('rule:accountId', 1);
    type StepAnswer = { status?: string; suggestions?: unknown[]; [key: string]: unknown };
    const stepsFor = (books: string, account: string, key: string) => [{ action: 'bill.create',
      input: { bill: { vendorId: 'v1', vendorName: 'Line Co', number: key, date: '2026-03-02', dueDate: '2026-03-30', status: 'pending', currency: 'USD', amountCents: 900, taxAmountCents: 0, splits: [{ accountId: `${books}_${account}`, amountCents: 900 }] } } }];
    const prepare = async (use: string, books: string, account: string, key: string) => {
      const response = await fetch(`${base}/api/v1/agent/v1/drafts`, {
        method: 'POST', headers: { Authorization: `Bearer ${use}`, 'Content-Type': 'application/json', 'X-LedgerFlow-Request': '1', 'Idempotency-Key': key },
        body: JSON.stringify({ steps: stepsFor(books, account, key) }),
      });
      const text = await response.text();
      return { status: response.status, text, steps: (JSON.parse(text) as { steps: StepAnswer[] }).steps };
    };
    const prepareMcp = async (use: string, books: string, account: string, key: string) => {
      const response = await fetch(`${base}/api/v1/agent/v1/mcp`, {
        method: 'POST', headers: { Authorization: `Bearer ${use}`, Accept: 'application/json, text/event-stream', 'Content-Type': 'application/json', 'X-LedgerFlow-Request': '1' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'ledgerflow_prepare', arguments: { steps: stepsFor(books, account, key), idempotencyKey: key } } }),
      });
      const text = await response.text();
      let rpc: { result?: { structuredContent?: { steps?: StepAnswer[] }; content?: Array<{ text?: string }> } } = {};
      try { rpc = JSON.parse(text) as typeof rpc; } catch {
        const line = text.split('\n').filter(entry => entry.startsWith('data:')).map(entry => entry.slice(5).trim()).filter(Boolean).at(-1);
        if (line) rpc = JSON.parse(line) as typeof rpc;
      }
      const payload = rpc.result?.structuredContent ?? JSON.parse(rpc.result?.content?.[0]?.text || '{}') as { steps?: StepAnswer[] };
      return { status: response.status, text, steps: payload.steps ?? [] };
    };
    try {
      const own = await connect('learner', ['drafts.prepare', 'books.read']);
      const blind = await connect('learner-blind', ['drafts.prepare']);
      const second = await connect('learner-other', ['drafts.prepare', 'books.read'], otherWs);
      const told = await prepare(own.token, ws, 'exp', 'learned-key-0001');
      assert.equal(told.status, 201, told.text);
      assert.deepEqual(told.steps[0].suggestions, [{ field: 'accountId', value: `${ws}_phone`, name: 'Phone', from: 'from your rule', cases: 2 }]);
      assert.equal(told.steps[0].status, 'awaiting_person_review');
      const blindAnswer = await prepare(blind.token, ws, 'exp', 'learned-key-0002');
      assert.equal(blindAnswer.status, 201, blindAnswer.text);
      assert.equal(blindAnswer.steps[0].status, 'awaiting_person_review');
      assert.equal('suggestions' in blindAnswer.steps[0], false, 'no learned account without books.read');
      assert.deepEqual(Object.keys(blindAnswer.steps[0]).sort(), ['action', 'lines', 'status', 'stepId', 'title'], 'the rest of the answer has the same shape');
      assert.doesNotMatch(blindAnswer.text, new RegExp(`${ws}_phone|from your (rule|earlier choice)`), 'no learned account or other books data in the answer');
      // The MCP tool calls the same service; it must drop the suggestions for the same caller too.
      const mcpTold = await prepareMcp(own.token, ws, 'exp', 'learned-key-0003');
      assert.equal(mcpTold.status, 200, mcpTold.text);
      assert.deepEqual(mcpTold.steps[0].suggestions, [{ field: 'accountId', value: `${ws}_phone`, name: 'Phone', from: 'from your rule', cases: 2 }]);
      const mcpBlind = await prepareMcp(blind.token, ws, 'exp', 'learned-key-0004');
      assert.equal(mcpBlind.status, 200, mcpBlind.text);
      assert.equal('suggestions' in mcpBlind.steps[0], false, 'no learned account through MCP without books.read');
      assert.doesNotMatch(mcpBlind.text, new RegExp(`${ws}_phone|from your (rule|earlier choice)`));
      assert.equal((await prepare(own.token, ws, 'phone', 'learned-key-0005')).steps[0].suggestions, undefined, 'the learned choice is already the draft choice');
      assert.equal((await prepare(second.token, otherWs, 'exp', 'learned-key-0006')).steps[0].suggestions, undefined, 'other books see nothing');
    } finally { await db.pool.query('delete from assistant."rememberedDecisions" where workspace_id = $1', [ws]); }
  });
});
