/** Full person-facing turn and review route, against PostgreSQL with a mocked provider only. */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { Firestore } from '../server/db/firestore';
import { createSandboxPersonRouter } from '../server/routes/sandboxRoutes';
import { sandboxFixture } from './helpers/floSandbox';

const url = process.env.LF_TEST_DATABASE_URL;
let db: Firestore;
before(() => { if (url) db = new Firestore({ connectionString: url, max: 4 }); });
after(async () => { if (db) await db.terminate(); });

test('FLO-12 HTTP turn drafts twelve JPY bank matches, then a person accepts them once', { skip: !url && 'LF_TEST_DATABASE_URL not set', timeout: 60_000 }, async t => {
  const f = await sandboxFixture(db, t, { prefix: 'flo12http', workspace: { currency: 'JPY' }, tables: ['bankLines'] });
  const steps = [];
  for (let i = 1; i <= 12; i++) {
    const entry = f.id(`entry-${i}`), line = f.id(`line-${i}`), amount = i * 100;
    await db.doc(`transactions/${entry}`).create({ workspaceId: f.workspaceId, uid: f.owner.uid, date: '2026-09-01', description: `Rent ${i}`, type: 'journal', currency: 'JPY', totalAmountCents: amount,
      lines: [{ accountId: f.id('rent'), amountCents: amount }, { accountId: f.id('bank'), amountCents: -amount }] });
    await db.doc(`bankLines/${line}`).create({ id: line, workspaceId: f.workspaceId, bankAccountId: f.id('bank'), date: '2026-09-02', amountCents: -amount, currency: 'JPY', status: 'unmatched' });
    steps.push({ command: 'reconciliations.reconcile', input: { operations: [
      { id: line, type: 'updateBankLine', data: { status: 'matched', matchedTransactionId: entry } },
      { id: entry, type: 'updateTransaction', data: { isCleared: true } },
    ] } });
  }
  const calls: Array<Record<string, unknown>> = [];
  const replies = [{ functionCalls: [{ name: 'propose_batch', args: { steps } }] }, { text: 'Twelve matches are ready for review.' }];
  const app = express(); app.use(express.json());
  app.use('/api/v1/workspaces/:workspaceId/sandboxes', (req, _res, next) => { Object.assign(req, { user: { ...f.owner, aal: 'aal2' } }); next(); },
    createSandboxPersonRouter(db, { turnRateLimit: (_req, _res, next) => next(), modelClient: () => ({ models: { generateContent: async request => { calls.push(request); return replies.shift(); } } }) }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/workspaces/${f.workspaceId}/sandboxes/${f.sandboxId}`;
  const call = async (method: string, path: string, body?: unknown) => {
    const response = await fetch(`${base}${path}`, { method, headers: { 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: response.status, json: await response.json() as Record<string, unknown> };
  };
  const turnId = randomUUID();
  const turn = await call('POST', '/assistant/turn', { question: 'Match all 12 bank lines.', turnId });
  assert.equal(turn.status, 200, JSON.stringify(turn.json));
  assert.match(JSON.stringify(calls[0].config), /propose_batch/);
  const review = await call('GET', '');
  assert.equal(review.status, 200, JSON.stringify(review.json));
  const replay = await call('POST', '/assistant/turn', { question: 'Match all 12 bank lines.', turnId });
  assert.equal(replay.status, 200);
  assert.deepEqual(replay.json, turn.json);
  assert.equal(calls.length, 2, 'replay does not invoke the provider again');
  const stored = review.json.steps as Array<{ id: string; state: string }>;
  assert.equal(stored.length, 12);
  assert.equal(new Set(stored.map(step => step.id)).size, 12);
  assert.ok(stored.every(step => step.state === 'pending'));
  for (let i = 1; i <= 12; i++) assert.equal((await f.data(`bankLines/${f.id(`line-${i}`)}`))?.status, 'unmatched');
  const accepted = await call('POST', '/accept', { revision: review.json.revision });
  assert.equal(accepted.status, 200, JSON.stringify(accepted.json));
  assert.equal(accepted.json.outcome, 'accepted');
  assert.equal((accepted.json.accepted as string[]).length, 12);
  for (let i = 1; i <= 12; i++) {
    const line = await f.data(`bankLines/${f.id(`line-${i}`)}`);
    const entry = await f.data(`transactions/${f.id(`entry-${i}`)}`);
    assert.equal(line?.matchedTransactionId, f.id(`entry-${i}`));
    assert.equal(line?.amountCents, -i * 100);
    assert.equal(entry?.isCleared, true);
  }
  const retry = await call('POST', '/accept', { revision: review.json.revision });
  assert.equal(retry.json.outcome, 'review-changed');
  assert.deepEqual(retry.json.accepted, []);
  assert.equal(await f.count('transactions'), 12, 'matching did not post additional entries');
});
