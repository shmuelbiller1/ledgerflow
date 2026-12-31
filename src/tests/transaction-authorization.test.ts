import assert from 'node:assert/strict';
import test from 'node:test';
import type { NextFunction, Request, Response } from 'express';
import { authorizeTransactionMutation } from '../server/routes/transactions/crudRoutes';
import { requireOpenPeriod } from '../server/middleware/periodLock';
import type { RequestUser } from '../server/auth/requestUser';
import { refreshDirectoryAdminAuthority, type DirectoryAdminUser } from '../areas/platform/server/platformAdminDirectory';
import { TransactionValidator } from '../kernel/validation/TransactionValidator';
import type { Transaction } from '../types';
import type { Firestore } from '../server/db/firestore';
import { MemoryDb, seedWorkspace } from './helpers/commandTestUtils';

const owner = 'owner-a';
const otherOwner = 'owner-b';

function request(user: RequestUser, body: Record<string, unknown>, id: string): Request {
  return { user, body, params: { id }, query: {}, method: 'PUT' } as unknown as Request;
}

function response() {
  const state = { status: 200, body: undefined as unknown };
  const res = {
    status(code: number) { state.status = code; return this; },
    json(body: unknown) { state.body = body; return this; },
  } as unknown as Response;
  return { res, state };
}

async function authorize(db: MemoryDb, req: Request) {
  const { res, state } = response();
  let nextCalled = false;
  const next: NextFunction = () => { nextCalled = true; };
  await authorizeTransactionMutation(req, res, next, db as unknown as Firestore);
  return { state, nextCalled };
}

test('transaction authorization checks the stored target workspace before period middleware', async () => {
  const db = new MemoryDb();
  seedWorkspace(db, 'ws_a', { uid: owner, members: [owner] });
  seedWorkspace(db, 'ws_b', { uid: otherOwner, members: [otherOwner], lockDate: '2026-12-31' });
  db.seed('transactions/tx_b', { workspaceId: 'ws_b', date: '2026-01-01', status: 'draft' });
  const req = request({ uid: owner }, { workspaceId: 'ws_a', transaction: { workspaceId: 'ws_a' } }, 'tx_b');
  const result = await authorize(db, req);
  assert.equal(result.nextCalled, false);
  assert.equal(result.state.status, 403);
});

test('an existing target with a missing requested workspace gets a refusal, not an unstatused throw', async () => {
  const db = new MemoryDb();
  db.seed('transactions/tx_deleted_ws', { workspaceId: 'ws_deleted', date: '2026-01-01', status: 'draft' });
  const req = request({ uid: owner }, { workspaceId: 'ws_deleted', transaction: { workspaceId: 'ws_deleted' } }, 'tx_deleted_ws');
  const result = await authorize(db, req);
  assert.equal(result.nextCalled, false);
  assert.equal(result.state.status, 403);
  assert.deepEqual(result.state.body, { error: 'Forbidden workspace access' });
});

test('a missing target still reaches the downstream not-found handling', async () => {
  const db = new MemoryDb();
  const req = request({ uid: owner }, { workspaceId: 'ws_deleted', transaction: { workspaceId: 'ws_deleted' } }, 'tx_absent');
  const result = await authorize(db, req);
  assert.equal(result.nextCalled, true);
  assert.equal(result.state.status, 200);
  assert.equal(result.state.body, undefined);
});

test('a revoked directory admin cannot pass the transaction gate with a stale claim', async () => {
  const db = new MemoryDb();
  const uid = '11111111-1111-4111-8111-111111111111';
  seedWorkspace(db, 'ws_stale', { uid: otherOwner, members: [otherOwner], lockDate: '2026-12-31' });
  db.seed('transactions/tx_stale', { workspaceId: 'ws_stale', date: '2026-01-01', status: 'draft' });
  // The token still carries the old verified grant, but the directory no longer does.
  db.seed(`admins/${uid}`, { uid, isAdmin: false });
  db.seed(`users/${uid}`, { uid, role: 'client' });
  const staleUser: DirectoryAdminUser = { uid, admin: true, role: 'admin', platformAdminDirectoryChecked: true };
  // Pass the stale token identity itself. The route must refresh it; pre-refreshing here would
  // turn this into an ordinary non-member test and could hide a missing request-time refresh.
  const req = request(staleUser, { workspaceId: 'ws_stale' }, 'tx_stale');
  const result = await authorize(db, req);
  assert.equal(result.nextCalled, false);
  assert.equal(result.state.status, 403);
});

test('an authorized writer still receives the established closed-period refusal', async () => {
  const db = new MemoryDb();
  seedWorkspace(db, 'ws_open_to_gate', { uid: owner, members: [owner], lockDate: '2026-12-31' });
  db.seed('transactions/tx_closed', { workspaceId: 'ws_open_to_gate', date: '2026-01-01', status: 'draft' });
  const req = request({ uid: owner }, { workspaceId: 'ws_open_to_gate', date: '2026-01-02' }, 'tx_closed');
  const gated = await authorize(db, req);
  assert.equal(gated.nextCalled, true);
  const { res, state } = response();
  let periodNext = false;
  await requireOpenPeriod('transactions', db)(req, res, () => { periodNext = true; });
  assert.equal(periodNext, false);
  assert.equal(state.status, 400);
  assert.equal((state.body as { code?: string }).code, 'PERIOD_LOCKED');
});

test('a workspace API key cannot use a stale admin claim to bypass a locked entry', () => {
  const uid = '11111111-1111-4111-8111-111111111111';
  const existing = { id: 'tx_locked', workspaceId: 'ws_key', date: '2026-01-01', status: 'certified' } as Transaction;
  const user: DirectoryAdminUser = {
    uid, admin: true, role: 'admin', platformAdminDirectoryChecked: true, developerWorkspaceId: 'ws_key',
  };
  assert.throws(
    () => TransactionValidator.validateTransactionState(existing, { workspaceId: 'ws_key', user, wsData: {} }),
    /status is locked/,
  );
  assert.doesNotThrow(() => TransactionValidator.validateTransactionState(existing, {
    workspaceId: 'ws_key', user: { ...user, developerWorkspaceId: undefined }, wsData: {},
  }));
});
