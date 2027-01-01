import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import type { Firestore, Transaction } from '../server/db/firestore';
import type { Runner } from '../server/db/pg/sql';
import { transactionRunner } from '../server/db/pg/commandStage';
import { personIsSuspended, personIsSuspendedOnRunner } from '../areas/platform/server/personSuspension';
import { issueAssistantToken } from '../server/auth/assistantToken';
import { createSandboxAssistantRouter } from '../server/routes/sandboxRoutes';
import { MemoryDb } from './helpers/commandTestUtils';

const uuid = '11111111-1111-4111-8111-111111111111';

function runnerWithAuthBanned(banned: boolean, calls: string[] = []): Runner {
  return {
    async query(sql: string) {
      calls.push(sql);
      return { rows: sql.includes('auth.users') ? [{ banned }] : [{ status: 'active' }] };
    },
  } as unknown as Runner;
}

test('profile suspension still applies to legacy non-UUID principals', async () => {
  const db = new MemoryDb();
  db.seed('users/person-legacy', { accountStatus: 'suspended' });
  assert.equal(await personIsSuspended(db as unknown as Firestore, 'person-legacy'), true);
});

test('the runner variant checks both the profile and the auth ban', async () => {
  const db = new MemoryDb();
  db.seed(`users/${uuid}`, { accountStatus: 'active' });
  const calls: string[] = [];
  assert.equal(await personIsSuspendedOnRunner(db as unknown as Firestore, runnerWithAuthBanned(true, calls), uuid), true);
  assert.equal(calls.length, 2);
  assert.ok(calls.some(sql => sql.includes('auth.users')));
});

test('a transaction uses its own runner for both suspension reads', async () => {
  const db = new MemoryDb();
  db.seed(`users/${uuid}`, { accountStatus: 'active' });
  const calls: string[] = [];
  const runner = runnerWithAuthBanned(true, calls);
  const tx = { [transactionRunner]: () => runner } as unknown as Transaction;
  assert.equal(await personIsSuspended(db as unknown as Firestore, uuid, tx), true);
  assert.equal(calls.length, 2, 'the transaction runner must perform both reads');
});

test('an assistant token for a suspended person is refused before any sandbox route runs', async () => {
  process.env.SESSION_SECRET ||= 'test-session-secret-for-assistant-tokens-0001';
  const db = new MemoryDb();
  db.seed('users/person-assistant', { accountStatus: 'suspended' });
  const app = express();
  app.use('/api/v1/sandboxes', createSandboxAssistantRouter(db as unknown as Firestore));
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  try {
    const token = issueAssistantToken({ sandboxId: 'sandbox-1', personId: 'person-assistant', workspaceId: 'ws-1', role: 'owner' }).token;
    const port = (server.address() as { port: number }).port;
    const res = await fetch(`http://127.0.0.1:${port}/api/v1/sandboxes/sandbox-1`, { headers: { authorization: `Bearer ${token}` } });
    assert.equal(res.status, 403);
    assert.equal(((await res.json()) as { code?: string }).code, 'ACCOUNT_SUSPENDED');
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});
