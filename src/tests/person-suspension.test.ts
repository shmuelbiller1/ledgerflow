import test from 'node:test';
import assert from 'node:assert/strict';
import type { Firestore, Transaction } from '../server/db/firestore';
import type { Runner } from '../server/db/pg/sql';
import { transactionRunner } from '../server/db/pg/commandStage';
import { personIsSuspended, personIsSuspendedOnRunner } from '../areas/platform/server/personSuspension';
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
