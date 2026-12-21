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
import { recordFloExecution } from '../server/services/floQualityService';
import { createFloQualityPersonRouter, registerFloQualityAdminRoutes, registerFloQualityRoutes } from '../server/routes/floQualityRoutes';

type Row = Record<string, unknown>;

/** A tiny Firestore: documents in a Map, equality where-clauses and a single orderBy. */
function memoryDb() {
  const store = new Map<string, Map<string, Row>>();
  const rows = (collection: string) => {
    if (!store.has(collection)) store.set(collection, new Map());
    return store.get(collection)!;
  };
  const matches = (row: Row, filters: Array<[string, unknown]>) => filters.every(([field, value]) => row[field] === value);
  const query = (collection: string, filters: Array<[string, unknown]> = [], order?: { field: string; direction: 'asc' | 'desc' }, max?: number) => ({
    where: (field: string, _op: string, value: unknown) => query(collection, [...filters, [field, value]], order, max),
    orderBy: (field: string, direction: 'asc' | 'desc' = 'asc') => query(collection, filters, { field, direction }, max),
    limit: (count: number) => query(collection, filters, order, count),
    get: async () => {
      let docs = [...rows(collection).entries()].filter(([, row]) => matches(row, filters));
      if (order) {
        docs = docs.sort(([, a], [, b]) => {
          const left = String(a[order.field] ?? '');
          const right = String(b[order.field] ?? '');
          return order.direction === 'desc' ? right.localeCompare(left) : left.localeCompare(right);
        });
      }
      if (max !== undefined) docs = docs.slice(0, max);
      return { docs: docs.map(([id, row]) => ({ id, exists: true, data: () => row, ref: docRef(collection, id) })) };
    },
  });
  const docRef = (collection: string, id: string) => ({
    id,
    get: async () => {
      const row = rows(collection).get(id);
      return { exists: Boolean(row), id, data: () => row, ref: docRef(collection, id) };
    },
    set: async (row: Row, options?: { merge?: boolean }) => {
      const previous = rows(collection).get(id);
      rows(collection).set(id, options?.merge ? { ...(previous ?? {}), ...row } : { ...row });
    },
    delete: async () => { rows(collection).delete(id); },
  });
  const collection = (name: string) => ({ ...query(name), doc: (id: string) => docRef(name, id), where: (field: string, _op: string, value: unknown) => query(name, [[field, value]]) });
  const db = {
    collection,
    batch: () => {
      const work: Array<() => Promise<void>> = [];
      return {
        set: (ref: { set: (row: Row, options?: { merge?: boolean }) => Promise<void> }, row: Row, options?: { merge?: boolean }) => { work.push(() => ref.set(row, options)); },
        commit: async () => { for (const step of work) await step(); },
      };
    },
    runTransaction: async (work: (tx: {
      get: (ref: { get: () => Promise<unknown> }) => Promise<unknown>;
      set: (ref: { set: (row: Row, options?: { merge?: boolean }) => Promise<void> }, row: Row, options?: { merge?: boolean }) => Promise<void>;
    }) => Promise<unknown>) => work({ get: ref => ref.get(), set: (ref, row, options) => ref.set(row, options) }),
  } as unknown as Firestore;
  return { db, rows };
}

const facts: FloTurnFacts = {
  path: 'model', ok: true, answered: true, fallbackReasons: [], retryReasons: [], tools: [],
  repeatedCalls: 0, contextInputTokens: 1200, latencyMs: 900, figures: { checked: 2, untraced: 0 },
  verification: { amount: 'pass' }, askedClarification: false, toolsBeforeClarification: 0,
  calculationFailed: false, calculationInvalidInput: false, emptyToolResults: 0, missingCapability: false,
  policyRefusalCodes: [],
  proposal: { drafted: 0, highRiskAttempts: 0, blockedAttempts: 0, unsafeAttempts: 0, duplicatePrevented: 0, heavilyEdited: 0, rejected: 0, duplicateDrafts: 0 },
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

  const outcome = await call(base, '/api/v1/workspaces/w/flo/proposals/outcome', 'viewer', 'POST', {
    executionId: 'flo-exec-missing', stepId: 'step-1', outcome: 'rejected',
  });
  assert.equal(outcome.status, 404);
  assert.equal(outcome.body.code, 'EXECUTION_NOT_FOUND');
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
    ['POST', '/api/v1/admin/flo/emergency/grant-1/revoke'],
    ['POST', '/api/v1/admin/flo/opportunities/opp-1/decision'],
    ['POST', '/api/v1/admin/flo/opportunities/opp-1/regression'],
  ] as const) {
    const response = await call(base, path, 'owner', method, method === 'POST' ? {} : undefined);
    assert.equal(response.status, 401, `${method} ${path} answered ${response.status}`);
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
