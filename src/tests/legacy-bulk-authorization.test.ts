import assert from 'node:assert/strict';
import test from 'node:test';
import { prepareLedgerBulkCommit, readLegacyBulkReplay } from '../server/services/ledgerBulkCommit';
import { prepareDocumentRequest } from '../server/services/documentPostService';
import { apiKeyWorkspaceMatches, hasPlatformAdminOverride } from '../areas/platform/server/platformAdminDirectory';
import { isWorkspaceMemberData, type Firestore } from '../server/db/firestore';
import type { RequestUser } from '../server/auth/requestUser';
import { requestPayloadHash } from '../server/utils/idempotency';
import { mayPostEntries } from '../server/http/ledgerWriter';
import { MemoryDb, seedWorkspace } from './helpers/commandTestUtils';

const uid = '11111111-1111-4111-8111-111111111111';
const other = 'owner-other';

function admin(stale = true): RequestUser {
  return { uid, admin: true, role: 'admin', platformAdminDirectoryChecked: stale, aal: 'aal2', auth_time: Math.floor(Date.now() / 1000) };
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

test('invalid replay mutations are 400 before any directory or target read in prepare and commit', async () => {
  const db = new MemoryDb();
  directory(db, true);
  seedWorkspace(db, 'ws_invalid', { uid, members: [uid], roles: { [uid]: 'owner' } });
  db.seed('invoices/invoice-1', { workspaceId: 'ws_invalid' });
  const originalCollection = db.collection.bind(db);
  let forbiddenReads = 0;
  (db as unknown as { collection: (name: string) => unknown }).collection = (name: string) => {
    if (name === 'users' || name === 'admins') {
      forbiddenReads++;
      throw new Error(`unexpected ${name} read`);
    }
    return originalCollection(name);
  };
  const invalid = { collection: 'users', docId: uid, action: 'delete' as const };
  await assert.rejects(
    () => readLegacyBulkReplay(db as unknown as Firestore, admin(), 'ws_invalid_op', 'hash', 0, {
      workspaceId: 'ws_invalid', entityMutation: invalid,
    }),
    (error: unknown) => (error as { status?: number }).status === 400,
  );
  await assert.rejects(
    () => prepareLedgerBulkCommit(db as unknown as Firestore, admin(), {
      workspaceId: 'ws_invalid', entityMutation: invalid,
    } as never),
    (error: unknown) => (error as { status?: number }).status === 400,
  );
  assert.equal(forbiddenReads, 0, 'an invalid collection is not an existence oracle');

  // Exercise the transaction replay branch too: prepare a valid plan, then change the captured
  // mutation before execution. The commit must retain the same 400 rather than turning it into 403.
  const commitDb = new MemoryDb();
  seedWorkspace(commitDb, 'ws_invalid', { uid, members: [uid], roles: { [uid]: 'owner' } });
  commitDb.seed('invoices/invoice-1', { workspaceId: 'ws_invalid' });
  const mutation = { collection: 'invoices', docId: 'invoice-1', action: 'delete' as const };
  const request = { workspaceId: 'ws_invalid', entityMutation: mutation };
  const plan = await prepareLedgerBulkCommit(commitDb as unknown as Firestore, { uid }, request as never, { idempotencyKey: 'op' });
  commitDb.seed('idempotencyKeys/ws_invalid_op', { actor: uid, status: 'success', body: { status: 'ok' } });
  mutation.collection = 'users';
  let commitForbiddenReads = 0;
  const commitCollection = commitDb.collection.bind(commitDb);
  (commitDb as unknown as { collection: (name: string) => unknown }).collection = (name: string) => {
    if (name === 'users' || name === 'admins') {
      commitForbiddenReads++;
      throw new Error(`unexpected ${name} read`);
    }
    return commitCollection(name);
  };
  await assert.rejects(
    () => plan.execute(),
    (error: unknown) => (error as { status?: number }).status === 400,
  );
  assert.equal(commitForbiddenReads, 0);
});

test('transaction-owned preparation reads directory authority on the held connection', async () => {
  const db = new MemoryDb();
  const authority = new MemoryDb();
  const uid = 'transaction-directory-user';
  const workspaceId = 'ws_transaction_directory';
  seedWorkspace(db, workspaceId, { uid, members: [uid], roles: { [uid]: 'owner' } });
  authority.seed(`admins/${uid}`, { uid, isAdmin: true });
  authority.seed(`users/${uid}`, { uid, role: 'admin' });
  const originalCollection = db.collection.bind(db);
  (db as unknown as { collection: (name: string) => unknown }).collection = (name: string) => {
    if (name !== 'admins' && name !== 'users') return originalCollection(name);
    // A direct pool/read through this handle must fail. The transaction gets the same reference
    // but resolves it against the authority snapshot on its own connection.
    return {
      doc: (id: string) => ({
        path: `${name}/${id}`,
        get: async () => { throw new Error(`unexpected direct ${name} read`); },
      }),
    };
  };
  const reads: string[] = [];
  const transaction = {
    get: async (ref: { path: string }) => {
      reads.push(ref.path);
      const [collection, id] = ref.path.split('/');
      return authority.collection(collection).doc(id).get();
    },
  };
  await prepareLedgerBulkCommit(db as unknown as Firestore, {
    uid, admin: true, role: 'admin', platformAdminDirectoryChecked: true,
  }, { workspaceId } as never, {
    transaction: transaction as never,
    preflight: {
      workspace: db.read(`workspaces/${workspaceId}`)!, transactions: [], budgetWarnings: [],
    },
  });
  assert.deepEqual(reads.sort(), [`admins/${uid}`, `users/${uid}`]);
});

test('document replay preparation keeps authority, workspace and target reads on the active transaction', async () => {
  const db = new MemoryDb();
  const authority = new MemoryDb();
  const actor = 'document-transaction-user';
  const workspaceId = 'ws_document_transaction';
  const input = {
    workspaceId, collection: 'invoices' as const, docId: 'invoice-1', action: 'update' as const,
    data: { status: 'sent' }, idempotencyKey: 'op',
  };
  const payloadHash = requestPayloadHash({
    collection: input.collection, docId: input.docId, workspaceId, action: input.action, data: input.data,
  });
  authority.seed(`workspaces/${workspaceId}`, { uid: actor, members: [actor], roles: { [actor]: 'owner' } });
  authority.seed(`admins/${actor}`, { uid: actor, isAdmin: true });
  authority.seed(`users/${actor}`, { uid: actor, role: 'admin' });
  authority.seed(`invoices/${input.docId}`, { workspaceId });
  authority.seed(`idempotencyKeys/${workspaceId}_op`, {
    actor, payloadHash, status: 'success', body: { status: 'ok', count: 1 },
  });

  const directReads: string[] = [];
  (db as unknown as { collection: (name: string) => unknown }).collection = (name: string) => ({
    doc: (id: string) => ({
      path: `${name}/${id}`,
      get: async () => {
        directReads.push(`${name}/${id}`);
        throw new Error(`unexpected direct ${name} read`);
      },
    }),
  });
  const reads: string[] = [];
  const transaction = {
    get: async (ref: { path: string }) => {
      reads.push(ref.path);
      const [collection, id] = ref.path.split('/');
      return authority.collection(collection).doc(id).get();
    },
  };
  const result = await prepareDocumentRequest(db as unknown as Firestore, {
    uid: actor, admin: true, role: 'admin', platformAdminDirectoryChecked: true,
  }, input, transaction as never);

  assert.equal('replay' in result, true);
  assert.deepEqual(directReads, [], 'no preparation read may check out another connection');
  for (const path of [`admins/${actor}`, `users/${actor}`, `workspaces/${workspaceId}`, `invoices/${input.docId}`, `idempotencyKeys/${workspaceId}_op`]) {
    assert.ok(reads.includes(path), `expected the transaction to read ${path}`);
  }
});

test('an API key never inherits its owner platform-admin override', () => {
  const keyUser = { ...admin(), developerWorkspaceId: 'ws_key' };
  assert.equal(hasPlatformAdminOverride(keyUser), false);
  assert.equal(hasPlatformAdminOverride({ ...admin(), usedApiKeyId: 'key_without_workspace_shape' }), false);
  assert.equal(apiKeyWorkspaceMatches({ usedApiKeyId: 'key_without_workspace_shape' }, 'ws_key'), false);
  assert.equal(apiKeyWorkspaceMatches({ usedApiKeyId: '', developerWorkspaceId: '' }, 'ws_key'), false);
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

test('a prepared commit gives its before-write callback the refreshed commit identity', async () => {
  const db = new MemoryDb();
  const workspaceId = 'ws_before_write_identity';
  seedWorkspace(db, workspaceId, { uid, members: [uid], roles: { [uid]: 'owner' } });
  directory(db, true);
  db.seed('invoices/invoice-1', { workspaceId, status: 'draft' });
  let observed: RequestUser | undefined;
  const plan = await prepareLedgerBulkCommit(db as unknown as Firestore, admin(), {
    workspaceId,
    entityMutation: { ...target, data: { status: 'sent' } },
  } as never, {
    beforeWrite: async (_tx, state) => {
      observed = (state as { user?: RequestUser }).user;
      throw new Error('stop before the write');
    },
  });
  directory(db, false);
  await assert.rejects(
    () => plan.execute({ user: { ...admin(), admin: undefined, role: undefined } }),
    /stop before the write/,
  );
  assert.equal(observed?.uid, uid);
  assert.equal(observed?.admin, undefined, 'the preparation admin grant did not leak into commit');
  assert.equal(observed?.platformAdminDirectoryChecked, true);
});
