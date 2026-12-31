/** Task reminders, not outgoing email: real HTTP and PostgreSQL with a scripted provider. */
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

test('FLO-12 reminder tasks are separate review steps and replay never sends or duplicates', { skip: !url && 'LF_TEST_DATABASE_URL not set', timeout: 60_000 }, async t => {
  const f = await sandboxFixture(db, t, { prefix: 'flo12reminders', tables: ['documents', 'notifications'] });
  const titles = ['Chase invoice one', 'Chase invoice two', 'Chase invoice three'];
  const steps = titles.map(title => ({ command: 'tasks.create', input: { task: { assignee: f.owner.uid, title, due: '2026-12-31' } } }));
  const replies = [{ functionCalls: [{ name: 'propose_batch', args: { steps } }] }, { text: 'Three reminder tasks are ready for review.' }];
  let calls = 0;
  const app = express(); app.use(express.json());
  app.use('/api/v1/workspaces/:workspaceId/sandboxes', (req, _res, next) => { Object.assign(req, { user: { ...f.owner, aal: 'aal2' } }); next(); },
    createSandboxPersonRouter(db, { turnRateLimit: (_req, _res, next) => next(), modelClient: () => ({ models: { generateContent: async () => { calls++; return replies.shift(); } } }) }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/workspaces/${f.workspaceId}/sandboxes/${f.sandboxId}`;
  const call = async (method: string, path: string, body?: unknown) => {
    const response = await fetch(`${base}${path}`, { method, headers: { 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: response.status, json: await response.json() as Record<string, unknown> };
  };
  const request = { question: 'Create three reminder tasks for these invoices.', turnId: randomUUID() };
  const drafted = await call('POST', '/assistant/turn', request);
  assert.equal(drafted.status, 200, JSON.stringify(drafted.json));
  const again = await call('POST', '/assistant/turn', request);
  assert.deepEqual(again, drafted);
  assert.equal(calls, 2);
  const review = await call('GET', '');
  assert.equal(review.status, 200, JSON.stringify(review.json));
  const stored = review.json.steps as Array<{ id: string; state: string }>;
  assert.equal(stored.length, 3);
  assert.ok(stored.every(step => step.state === 'pending'));
  assert.equal(await f.count('documents'), 0);
  assert.equal(await f.count('notifications'), 0);
  const accepted = await call('POST', '/accept', { revision: review.json.revision, stepIds: [stored[0].id, stored[1].id] });
  assert.equal(accepted.status, 200, JSON.stringify(accepted.json));
  assert.equal(accepted.json.outcome, 'accepted');
  assert.deepEqual(accepted.json.accepted, [stored[0].id, stored[1].id]);
  const tasks = await db.collection('documents').where('workspaceId', '==', f.workspaceId).where('kind', '==', 'task').get();
  assert.deepEqual(tasks.docs.map(task => task.data().title).sort(), titles.slice(0, 2).sort());
  assert.equal(await f.count('notifications'), 0, 'no reminder was sent');
  const retry = await call('POST', '/accept', { revision: review.json.revision, stepIds: [stored[0].id, stored[1].id] });
  assert.equal(retry.json.outcome, 'review-changed');
  assert.equal(await f.count('documents'), 2);
});

test('quantified reminder tasks offer batching, not a vague or single task', async () => {
  const { assistantToolsFor } = await import('../server/services/assistantCatalog');
  const { stepCommand } = await import('../server/commands/sandboxStepCommands');
  const names = (question: string) => assistantToolsFor([stepCommand('tasks.create')], question)[0].functionDeclarations.map(tool => tool.name);
  assert.ok(names('Create three reminder tasks for these invoices.').includes('propose_batch'));
  assert.ok(!names('Create a reminder task for this invoice.').includes('propose_batch'));
  assert.ok(!names('What reminders are due?').includes('propose_batch'));
  assert.ok(!assistantToolsFor([], 'Create three reminder tasks.')[0].functionDeclarations.some(tool => tool.name === 'propose_batch'));
});
