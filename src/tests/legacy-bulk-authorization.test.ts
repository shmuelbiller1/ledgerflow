import assert from 'node:assert/strict';
import test from 'node:test';
import { prepareLedgerBulkCommit, readLegacyBulkReplay } from '../server/services/ledgerBulkCommit';
import { apiKeyWorkspaceMatches, hasPlatformAdminOverride } from '../server/auth/platformAdminDirectory';
import { isWorkspaceMemberData, type Firestore } from '../server/db/firestore';
import type { RequestUser } from '../server/auth/requestUser';
import { requestPayloadHash } from '../server/utils/idempotency';
import { mayPostEntries } from '../server/http/ledgerWriter';
import { MemoryDb, seedWorkspace } from './helpers/commandTestUtils';

const uid = '11111111-1111-4111-8111-111111111111';
const other = 'owner-other';

function admin(stale = true): RequestUser {
  return { uid, admin: true, role: 'admin', platformAdminDirectoryChecked: stale, aal: 'aal2' };
}

function directory(db: MemoryDb, granted: boolean): void {
  db.seed(`admins/${uid}`, { uid, isAdmin: granted });
  db.seed(`users/${uid}`, { uid, role: granted ? 'admin' : 'client' });
}

function storedReplay(db: MemoryDb, workspaceId: string, payload: unknown): string {
  const hash = requestPayloadHash(payload);
  db.seed(`idempotencyKeys/${workspaceId}_op`, {
    actor: uid,
    payloadHash: hash,
    status: 'success',
    body: { status: 'ok', count: 1 },
  });
  return hash;
}

const target = { collection: 'invoices' as const, docId: 'invoice-1', action: 'update' as const };

test('a revoked directory admin cannot replay a legacy bulk success with a stale claim', async () => {
  const db = new MemoryDb();
  directory(db, false);
  seedWorkspace(db, 'ws_replay', { uid: other, members: [other], roles: { [other]: 'owner' } });
  db.seed('invoices/invoice-1', { workspaceId: 'ws_replay' });
  const hash = storedReplay(db, 'ws_replay', { value: 1 });
  await assert.rejects(
    readLegacyBulkReplay(db as unknown as Firestore, admin(), 'ws_replay_op', hash, 1, {
      workspaceId: 'ws_replay', entityMutation: target,
    }),
    (error: unknown) => (error as { status?: number }).status === 403,
  );
});

test('a legacy replay refuses an existing target from another workspace', async () => {
  const db = new MemoryDb();
  directory(db, true);
  seedWorkspace(db, 'ws_a', { uid: other, members: [other] });
  seedWorkspace(db, 'ws_b', { uid: other, members: [other] });
  db.seed('invoices/invoice-1', { workspaceId: 'ws_b' });
  const hash = storedReplay(db, 'ws_a', { value: 1 });
  await assert.rejects(
    readLegacyBulkReplay(db as unknown as Firestore, admin(), 'ws_a_op', hash, 1, {
      workspaceId: 'ws_a', entityMutation: target,
    }),
    (error: unknown) => (error as { status?: number }).status === 403,
  );
});

test('a valid legacy replay keeps its stored answer without reapplying a period lock', async () => {
  const db = new MemoryDb();
  directory(db, false);
  seedWorkspace(db, 'ws_open_replay', {
    uid, members: [uid], roles: { [uid]: 'owner' }, lockDate: '2020-01-31',
  });
  db.seed('invoices/invoice-1', { workspaceId: 'ws_open_replay' });
  const hash = storedReplay(db, 'ws_open_replay', { value: 1 });
  const result = await readLegacyBulkReplay(db as unknown as Firestore, {
    uid, role: 'client', platformAdminDirectoryChecked: true,
  }, 'ws_open_replay_op', hash, 1, {
    workspaceId: 'ws_open_replay', entityMutation: target,
  });
  assert.deepEqual(result, { body: { status: 'ok', count: 1 }, transactions: [], committed: false });
});

test('a legacy replay refuses a named transaction from another workspace', async () => {
  const db = new MemoryDb();
  directory(db, true);
  seedWorkspace(db, 'ws_a', { uid: other, members: [other] });
  seedWorkspace(db, 'ws_b', { uid: other, members: [other] });
  db.seed('transactions/tx_b', { workspaceId: 'ws_b' });
  const hash = storedReplay(db, 'ws_a', { value: 1 });
  await assert.rejects(
    readLegacyBulkReplay(db as unknown as Firestore, admin(), 'ws_a_op', hash, 1, {
      workspaceId: 'ws_a', transactionIds: ['tx_b'],
    }),
    (error: unknown) => (error as { status?: number }).status === 403,
  );
});

test('a stored bulk success cannot replay a transaction moved to another workspace', async () => {
  const db = new MemoryDb();
  directory(db, true);
  seedWorkspace(db, 'ws_bulk_a', { uid: other, members: [other] });
  seedWorkspace(db, 'ws_bulk_b', { uid: other, members: [other] });
  db.seed('transactions/tx_moved', { workspaceId: 'ws_bulk_b' });
  const request = {
    workspaceId: 'ws_bulk_a',
    transactions: [{ id: 'tx_moved', workspaceId: 'ws_bulk_a' }],
  };
  storedReplay(db, 'ws_bulk_a', request);
  await assert.rejects(
    () => prepareLedgerBulkCommit(db as unknown as Firestore, admin(), request as never, {
      idempotencyKey: 'op', hashOf: request,
    }),
    (error: unknown) => (error as { status?: number }).status === 403,
  );
});

test('an API key never inherits its owner platform-admin override', () => {
  const keyUser = { ...admin(), developerWorkspaceId: 'ws_key' };
  assert.equal(hasPlatformAdminOverride(keyUser), false);
  assert.equal(hasPlatformAdminOverride({ ...admin(), usedApiKeyId: 'key_without_workspace_shape' }), false);
  assert.equal(apiKeyWorkspaceMatches({ usedApiKeyId: 'key_without_workspace_shape' }, 'ws_key'), false);
  assert.equal(apiKeyWorkspaceMatches({ developerWorkspaceId: 'ws_key', usedApiKeyId: 'key' }, 'ws_key'), true);
  assert.equal(isWorkspaceMemberData({ uid: other, members: [other] }, keyUser, 'ws_key'), false);
  assert.equal(isWorkspaceMemberData({ uid, members: [uid] }, { uid, usedApiKeyId: 'key-only' }, 'ws_key'), false);
  const ownedBooks = { uid, roles: { [uid]: 'owner' } };
  assert.equal(mayPostEntries(ownedBooks, { uid, developerWorkspaceId: 'ws_key', usedApiKeyId: 'key' }, 'ws_key'), true);
  assert.equal(mayPostEntries(ownedBooks, { uid, developerWorkspaceId: 'ws_key', usedApiKeyId: 'key' }, 'ws_other'), false);
  assert.equal(mayPostEntries(ownedBooks, { uid, usedApiKeyId: 'key-only' }, 'ws_key'), false);

  // Marker-less callers are the compatibility path used by internal services and older tests.
  assert.equal(mayPostEntries(ownedBooks, { uid }, 'ws_key'), true);
  assert.equal(mayPostEntries(ownedBooks, { uid, admin: true }, 'ws_other'), true);
});
