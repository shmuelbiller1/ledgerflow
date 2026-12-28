import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import express from 'express';
import { recordConnectAiEvent } from '../areas/connect-ai/server/funnel';
import { registerConnectAiRoutes } from '../areas/connect-ai/server/connectAiRoutes';

test('Connect your AI counts store one coded person row per stage, with no book data', async () => {
  process.env.SYSTEM_SALT ||= 'test-ledgerflow-salt-32b-deterministic';
  const expectedKey = crypto.createHmac('sha256', process.env.SYSTEM_SALT).update('person-1').digest('hex');
  const saved: Array<{ id: string; data: Record<string, unknown> }> = [];
  const db = {
    collection(name: string) {
      assert.equal(name, 'connectAiEvents');
      return {
        doc(id: string) {
          return { set: async (data: Record<string, unknown>) => { saved.push({ id, data }); } };
        },
      };
    },
  };
  await recordConnectAiEvent(db as never, 'books-1', 'person-1', 'seen');
  await recordConnectAiEvent(db as never, 'books-1', 'person-1', 'started');
  await recordConnectAiEvent(db as never, 'books-1', 'person-1', 'finished');

  assert.equal(saved.length, 3);
  assert.deepEqual(saved.map(row => row.data.stage), ['seen', 'started', 'finished']);
  assert.equal(new Set(saved.map(row => row.data.personKey)).size, 1);
  for (const row of saved) {
    assert.equal(row.data.personKey, expectedKey, 'the person id is coded with the server secret (HMAC)');
    assert.notEqual(row.data.personKey, crypto.createHash('sha256').update('person-1').digest('hex'), 'not a plain hash');
    assert.deepEqual(Object.keys(row.data).sort(), ['at', 'personKey', 'stage', 'workspaceId']);
    assert.equal('email' in row.data, false);
    assert.equal('amountCents' in row.data, false);
  }
});

test('Connect your AI route accepts seen and started, and never lets the browser send finished', async () => {
  process.env.SYSTEM_SALT ||= 'test-ledgerflow-salt-32b-deterministic';
  const saved: Array<Record<string, unknown>> = [];
  const db = {
    collection(name: string) {
      assert.equal(name, 'connectAiEvents');
      return { doc: () => ({ set: async (data: Record<string, unknown>) => { saved.push(data); } }) };
    },
  };
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { Object.assign(req, { user: { uid: 'person-1' } }); next(); });
  registerConnectAiRoutes(app, db as never, {
    authenticate: (_req, _res, next) => next(),
    requireEventRole: (_req, _res, next) => next(),
    requireOwner: (_req, _res, next) => next(),
  });
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve, reject) => server.once('listening', () => resolve()).once('error', reject));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const base = `http://127.0.0.1:${address.port}`;
  try {
    const finished = await fetch(`${base}/api/v1/workspaces/books-1/connect-ai/events`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ stage: 'finished' }),
    });
    assert.equal(finished.status, 400, 'the browser cannot count itself as finished');
    const seen = await fetch(`${base}/api/v1/workspaces/books-1/connect-ai/events`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ stage: 'seen' }),
    });
    assert.equal(seen.status, 200);
    assert.equal(saved.length, 1);
    assert.equal(saved[0].stage, 'seen');
    assert.equal(saved[0].workspaceId, 'books-1');
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});
