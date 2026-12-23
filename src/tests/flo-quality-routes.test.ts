/**
 * FLO-Q (#1456) over HTTP: the person's own settings and feedback, and the admin half's guard.
 *
 * The routers run against an in-memory Firestore double, so every handler here is the real one: the
 * membership check reads the workspace row, the role check reads the same row the screen reads, and the
 * admin views are refused before a single quality record is looked at. Nothing asserts on a question, an
 * answer or an amount.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import type { AddressInfo } from 'node:net';
import type { Firestore } from '../server/db/firestore';
import type { FloTurnFacts } from '../lib/floQuality/types';
import { floVersions } from '../lib/floQuality/versions';
import { floQualityMemoryDb as memoryDb, type Row } from './helpers/floQualityMemoryDb';
import { recordFloExecution } from '../server/services/floQualityService';
import { listFloExecutionsWindow, listFloOpportunities, opportunitiesFrom } from '../server/services/floQualityReads';
import { maskExecutionForDeveloper } from '../server/services/floQualityInspection';
import { createFloQualityPersonRouter, registerFloQualityAdminRoutes, registerFloQualityRoutes } from '../server/routes/floQualityRoutes';
import { requireAdmin } from '../server/http/serverKit';

/** The two shapes this file reads off an Express router: a mount layer and a route with its handlers. */
interface RouteLayer { path: string; methods: Record<string, boolean>; stack: Array<{ handle: unknown }> }
interface StackLayer { route?: RouteLayer }


const facts: FloTurnFacts = {
  path: 'model', ok: true, answered: true, fallbackReasons: [], retryReasons: [], tools: [],
  repeatedCalls: 0, contextInputTokens: 1200, latencyMs: 900, figures: { checked: 2, untraced: 0 },
  verification: { amount: 'pass' }, askedClarification: false, toolsBeforeClarification: 0,
  calculationFailed: false, calculationInvalidInput: false, emptyToolResults: 0, missingCapability: false,
  policyRefusalCodes: [],
  proposal: { drafted: 0, highRiskAttempts: 0, blockedAttempts: 0, unsafeAttempts: 0, duplicateDrafts: 0 },
};

const metric = {
  path: 'model' as const, modelCalls: 1, inputTokens: 1200, outputTokens: 80, cachedInputTokens: 0,
  toolsOffered: 3, toolsCalled: ['search_records'], toolCacheHits: 0, answerMs: 800, totalMs: 900,
  costCents: 1.2, ok: true, model: 'gemini-2.5-flash', modelTier: 'simple' as const,
};

async function seed(db: Firestore): Promise<void> {
  await db.collection('workspaces').doc('w').set({
    uid: 'owner', members: ['owner', 'viewer', 'bookkeeper'], roles: { viewer: 'viewer', bookkeeper: 'bookkeeper' },
    currency: 'USD', plan: 'free',
  });
  await recordFloExecution(db, {
    executionId: 'flo-exec-routes', workspaceId: 'w', uid: 'owner', plan: 'free', scope: 'sandbox',
    turnId: '11111111-1111-4111-8111-111111111111', facts, metric, versions: floVersions({}),
    consent: { level: 'cleaned', source: 'default', policyVersion: 'flo-policy-1' },
  });
}

/** Sign-in for the person router: the header names the account, as the sandbox route tests do. */
const signIn = (req: express.Request, _res: express.Response, next: express.NextFunction) => {
  const uid = req.header('x-test-uid');
  if (uid) Object.assign(req, { user: { uid, email: `${uid}@acme.test`, aal: 'aal2' } });
  next();
};

async function serve(app: express.Express): Promise<{ base: string; close: () => Promise<void> }> {
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { base, close: () => new Promise<void>(resolve => server.close(() => resolve())) };
}

async function call(base: string, path: string, uid: string, method: 'GET' | 'POST' = 'GET', body?: unknown) {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: { 'content-type': 'application/json', ...(uid ? { 'x-test-uid': uid } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: response.status, body: await response.json() as Row };
}

test('the person router answers a member and refuses a stranger', async t => {
  const { db } = memoryDb();
  await seed(db);
  const app = express(); app.use(express.json());
  app.use('/api/v1/workspaces/:workspaceId/flo', signIn, createFloQualityPersonRouter(db));
  const { base, close } = await serve(app);
  t.after(close);
  const path = '/api/v1/workspaces/w/flo/feedback/options';

  const member = await call(base, path, 'viewer');
  assert.equal(member.status, 200);
  assert.equal(member.body.role, 'viewer');
  assert.equal(member.body.policy, 'members');
  assert.equal((member.body.categories as unknown[]).length, 11);

  // A signed-in person who is not in these books is refused by the shared membership test (M-4).
  const stranger = await call(base, path, 'someone-else');
  assert.equal(stranger.status, 403, JSON.stringify(stranger.body));
  assert.equal(stranger.body.code, 'FORBIDDEN');

  // The mount itself is what proves the account: a person the router does not know is the stranger above.
});

test('a member sets their own diagnostics preference, and the next read answers it', async t => {
  const { db, rows } = memoryDb();
  await seed(db);
  const app = express(); app.use(express.json());
  app.use('/api/v1/workspaces/:workspaceId/flo', signIn, createFloQualityPersonRouter(db));
  const { base, close } = await serve(app);
  t.after(close);

  const saved = await call(base, '/api/v1/workspaces/w/flo/preferences/diagnostics', 'viewer', 'POST', { value: 'off' });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  assert.equal(rows('floPreferences').get('w:viewer')?.diagnostics, 'off');

  const options = await call(base, '/api/v1/workspaces/w/flo/feedback/options', 'viewer');
  assert.equal(options.body.diagnosticsPreference, 'off');

  const refused = await call(base, '/api/v1/workspaces/w/flo/preferences/diagnostics', 'viewer', 'POST', { value: 'sometimes' });
  assert.equal(refused.status, 400);
  assert.equal(refused.body.code, 'INVALID_INPUT');
});

test('only an owner or accountant changes who may share book content', async t => {
  const { db, rows } = memoryDb();
  await seed(db);
  const app = express(); app.use(express.json());
  app.use('/api/v1/workspaces/:workspaceId/flo', signIn, createFloQualityPersonRouter(db));
  const { base, close } = await serve(app);
  t.after(close);
  const path = '/api/v1/workspaces/w/flo/preferences/content-sharing';

  const bookkeeper = await call(base, path, 'bookkeeper', 'POST', { value: 'off' });
  assert.equal(bookkeeper.status, 403);
  assert.equal(bookkeeper.body.code, 'ROLE_REQUIRED');
  assert.equal(rows('workspaces').get('w')?.floContentSharing, undefined, 'a refused change writes nothing');

  const owner = await call(base, path, 'owner', 'POST', { value: 'off' });
  assert.equal(owner.status, 200, JSON.stringify(owner.body));
  assert.equal(rows('workspaces').get('w')?.floContentSharing, 'off');

  // The policy the workspace now carries is the one a stranger's options read sees.
  const options = await call(base, '/api/v1/workspaces/w/flo/feedback/options', 'owner');
  assert.equal(options.body.policy, 'off');
});

test('a report records a feedback row, and an unknown answer is refused', async t => {
  const { db, rows } = memoryDb();
  await seed(db);
  const app = express(); app.use(express.json());
  app.use('/api/v1/workspaces/:workspaceId/flo', signIn, createFloQualityPersonRouter(db));
  const { base, close } = await serve(app);
  t.after(close);

  const report = await call(base, '/api/v1/workspaces/w/flo/feedback', 'viewer', 'POST', {
    executionId: 'flo-exec-routes', rating: 'down', categories: ['wrong_calculation'],
  });
  assert.equal(report.status, 201, JSON.stringify(report.body));
  const feedbackId = String(report.body.feedbackId);
  assert.ok(feedbackId);
  assert.ok(rows('floFeedback').has(feedbackId));

  const unknown = await call(base, '/api/v1/workspaces/w/flo/feedback', 'viewer', 'POST', {
    executionId: 'flo-exec-missing', rating: 'up',
  });
  assert.equal(unknown.status, 404);
  assert.equal(unknown.body.code, 'EXECUTION_NOT_FOUND');

  // A member cannot state an outcome: the route that used to accept one is gone, because the sandbox
  // route that commits the decision is the only writer. The address must not answer at all.
  const outcome = await fetch(`${base}/api/v1/workspaces/w/flo/proposals/outcome`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-test-uid': 'viewer' },
    body: JSON.stringify({ executionId: 'flo-exec-missing', stepId: 'step-1', outcome: 'rejected' }),
  });
  assert.equal(outcome.status, 404, 'the client-controlled outcome route is retired');
});

test('feedback preview cleans every ticked piece with the workspace clean-up and writes nothing', async t => {
  const { db, rows } = memoryDb();
  await seed(db);
  await db.collection('customers').doc('c1').set({ workspaceId: 'w', name: 'Acme Ltd' });
  const app = express(); app.use(express.json());
  app.use('/api/v1/workspaces/:workspaceId/flo', signIn, createFloQualityPersonRouter(db));
  const { base, close } = await serve(app);
  t.after(close);
  const beforeFeedback = rows('floFeedback').size;
  const beforeAccess = rows('floAccessLog').size;
  const preview = await call(base, '/api/v1/workspaces/w/flo/feedback/preview', 'owner', 'POST', {
    executionId: 'flo-exec-routes', rating: 'down', categories: ['wrong_period'], language: 'he',
    share: { diagnostics: true, questionAndAnswer: true, previousMessages: true, selectedAccountingDetails: true },
    sharedText: {
      questionAndAnswer: { question: 'Did Acme Ltd pay?', answer: 'Acme Ltd paid 1,250.00.' },
      previousMessages: [{ role: 'person', text: 'Acme Ltd is the customer' }],
      selectedAccountingDetails: { customer: 'Acme Ltd', period: '2026-11-01..2026-11-30', basis: 'accrual' },
    },
  });
  assert.equal(preview.status, 200, JSON.stringify(preview.body));
  const cleaned = preview.body.cleaned as Row;
  const serialized = JSON.stringify(cleaned);
  assert.ok(!serialized.includes('Acme Ltd'));
  assert.ok(!serialized.includes('1,250'));
  assert.match(String(cleaned.previousMessages), /\[CUSTOMER_1\]/);
  assert.match(String(cleaned.selectedAccountingDetails), /period/);
  assert.equal((preview.body.preview as Row).sending, true);
  assert.match(JSON.stringify(preview.body.preview), /בדיקת|תצוגה|דירוג|השאלה/);
  assert.equal(rows('floFeedback').size, beforeFeedback, 'preview does not create a feedback row');
  assert.equal(rows('floAccessLog').size, beforeAccess, 'preview does not log a content view');
});

test('the admin half is registered under its own address and refuses a caller with no token', async t => {
  const { db } = memoryDb();
  const app = express(); app.use(express.json());
  registerFloQualityRoutes(app, signIn, db);
  const { base, close } = await serve(app);
  t.after(close);

  // authenticate runs before requireAdmin: no bearer token is refused whatever the header says.
  for (const [method, path] of [
    ['GET', '/api/v1/admin/flo/overview'],
    ['GET', '/api/v1/admin/flo/executions/flo-exec-1'],
    ['GET', '/api/v1/admin/flo/feedback'],
    ['GET', '/api/v1/admin/flo/access-log'],
    ['GET', '/api/v1/admin/flo/emergency'],
    ['POST', '/api/v1/admin/flo/emergency'],
    ['POST', '/api/v1/admin/flo/emergency/grant-1/approve'],
    ['POST', '/api/v1/admin/flo/emergency/grant-1/revoke'],
    ['POST', '/api/v1/admin/flo/opportunities/opp-1/decision'],
    ['POST', '/api/v1/admin/flo/opportunities/opp-1/regression'],
  ] as const) {
    const response = await call(base, path, 'owner', method, method === 'POST' ? {} : undefined);
    assert.equal(response.status, 401, `${method} ${path} answered ${response.status}`);
  }

  // A *signed-in* person who is not an admin never reaches a body: `authenticate` answers 401 first, so the
  // 401s above would still pass if the admin guard were removed. Two checks close that hole: the guard
  // itself refuses a viewer, and every admin route really carries it.
  const guardApp = express(); guardApp.use(express.json());
  guardApp.get('/probe', (req, _res, next) => {
    (req as unknown as { user: Record<string, unknown> }).user = { uid: 'member-1', email: 'member@example.test', role: 'viewer', admin: false };
    next();
  }, requireAdmin, (_req, res) => res.json({ status: 'success', reached: true }));
  const guarded = await serve(guardApp);
  t.after(guarded.close);
  const refused = await fetch(`${guarded.base}/probe`);
  assert.equal(refused.status, 403, 'a signed-in viewer is refused by requireAdmin');
  assert.match(String((await refused.json() as Row).message), /Admin privileges required/);

  // Structural: the guard is on the route, not in the handler it protects.
  const routes = ((app as unknown as { router?: { stack: StackLayer[] }; _router?: { stack: StackLayer[] } }).router
    ?? (app as unknown as { _router: { stack: StackLayer[] } })._router).stack
    .filter((layer): layer is StackLayer & { route: RouteLayer } => Boolean(layer.route))
    .filter(layer => layer.route.path.startsWith('/api/v1/admin/flo'));
  assert.ok(routes.length >= 10, `expected the admin routes to be registered, found ${routes.length}`);
  for (const { route } of routes) {
    assert.ok(route.stack.some(handler => handler.handle === requireAdmin),
      `${Object.keys(route.methods).join('/').toUpperCase()} ${route.path} is missing requireAdmin`);
  }

  // A signed-in person who is not an admin is stopped by the admin guard, not by the route body.
  const adminApp = express(); adminApp.use(express.json());
  adminApp.use((_req, _res, next) => next());
  registerFloQualityAdminRoutes(adminApp, db);
  const served = await serve(adminApp);
  t.after(served.close);
  const noToken = await fetch(`${served.base}/api/v1/admin/flo/overview`);
  assert.equal(noToken.status, 401);
  const noTokenBody = await noToken.json() as Row;
  assert.match(String(noTokenBody.message), /No token provided/);
});

test('a standard developer response carries diagnostics metadata, never their text', async () => {
  const { db } = memoryDb();
  await seed(db);
  // A turn whose consent allowed cleaned diagnostics: the text exists in the record.
  await recordFloExecution(db, {
    executionId: 'flo-exec-text', workspaceId: 'w', uid: 'owner', plan: 'free', scope: 'sandbox', facts, metric,
    versions: floVersions({}), consent: { level: 'cleaned', source: 'default', policyVersion: 'flo-policy-1' },
    rawText: { question: 'Did Acme Ltd pay INV-1003?', answer: 'Yes, 1,250.00 arrived.' },
  });
  const stored = (await db.collection('floExecutions').doc('flo-exec-text').get()).data()!;
  const view = maskExecutionForDeveloper(stored as unknown as Parameters<typeof maskExecutionForDeveloper>[0]);
  // The overview and the detail page both return this helper's result in standard mode.
  const serialized = JSON.stringify(view);
  for (const leaked of ['INV-1003', '1,250', 'Acme', 'arrived']) {
    assert.ok(!serialized.includes(leaked), `${leaked} reached a standard response`);
  }
  assert.deepEqual(Object.keys(view.diagnostics as Row).sort(),
    ['cleanedAt', 'cleanerVersion', 'credentialsRemoved', 'expiresAt', 'level', 'placeholders']);
  assert.equal((view.diagnostics as Row).level, 'cleaned');
  assert.equal(view.executionId, 'flo-exec-text');
  assert.match(String(view.workspaceId), /^org_/);
  assert.ok(Array.isArray(view.signals));
});

test('two workspaces never share an opportunity, and a filtered window shows only its own', async () => {
  const { db, rows } = memoryDb();
  await seed(db);
  await db.collection('workspaces').doc('w2').set({ uid: 'owner2', members: ['owner2'], currency: 'USD', plan: 'free' });
  const failing = { verification: { amount: 'fail' as const }, figures: { checked: 1, untraced: 1 } };
  await recordFloExecution(db, {
    executionId: 'flo-exec-w1', workspaceId: 'w', uid: 'owner', plan: 'free', scope: 'sandbox', facts: { ...facts, ...failing },
    metric, versions: floVersions({}), consent: { level: 'metadata', source: 'default', policyVersion: 'flo-policy-1' },
  });
  await recordFloExecution(db, {
    executionId: 'flo-exec-w2', workspaceId: 'w2', uid: 'owner2', plan: 'free', scope: 'sandbox', facts: { ...facts, ...failing },
    metric, versions: floVersions({}), consent: { level: 'metadata', source: 'default', policyVersion: 'flo-policy-1' },
  });
  const stored = [...rows('floOpportunities').values()];
  assert.equal(stored.length, 2, 'each workspace keeps its own queue row');
  assert.deepEqual(stored.map(row => row.workspaceId).sort(), ['w', 'w2']);
  const w2Only = await listFloOpportunities(db, { workspaceId: 'w2' });
  assert.deepEqual(w2Only.map(row => row.workspaceId), ['w2']);
  const none = await listFloOpportunities(db, { workspaceId: 'w3' });
  assert.deepEqual(none, [], 'an empty workspace has no queue of its own');
  // A filtered overview merges only the rows its own window produced.
  const from = new Date(Date.now() - 86_400_000).toISOString();
  const records = (await listFloExecutionsWindow(db, { from, workspaceId: 'w3' })).rows;
  const merged = opportunitiesFrom(records, none, { storedOnly: false, workspaceId: 'w3' });
  assert.deepEqual(merged, [], 'no other workspace opportunity leaks into an empty one');
  const oneWorkspace = (await listFloExecutionsWindow(db, { from, workspaceId: 'w' })).rows;
  const mergedOne = opportunitiesFrom(oneWorkspace, await listFloOpportunities(db, { workspaceId: 'w', from }), { storedOnly: false, workspaceId: 'w' });
  assert.ok(mergedOne.length >= 1);
  assert.ok(mergedOne.every(row => row.workspaceId === 'w'));
});
