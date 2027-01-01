/**
 * K1 (OPEN-3121): `PATCH /api/v1/keys/:keyId` must not reveal that a key id exists in another workspace.
 * The route used to read the key first and hand the key's workspace to the command runner, which answered
 * 403 NOT_A_MEMBER for a foreign-workspace id and 404 only for a missing one — an existence oracle. The
 * lookup answers 404 for both, and only lets a member of the key's workspace through to the command (which
 * keeps the owner-role 403 and its own 404 for a key that moved between the read and the write).
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { renameKeyLookup, revokeKeyLookup } from '../server/routes/apiKeysRoutes';

type Row = Record<string, unknown> | undefined;
const fakeDb = (key: Row, workspace: Row, directory: Record<string, Row> = {}) => ({
  collection: (name: string) => ({
    doc: (_id: string) => ({
      get: async () => {
        const row = name === 'apiKeys' ? key : name === 'workspaces' ? workspace : directory[name];
        return { exists: row !== undefined, data: () => row };
      },
    }),
  }),
});

const caller = { uid: 'user-in-a' };

test('K1: an unknown id and a key of another workspace answer exactly the same 404', async () => {
  const missing = await renameKeyLookup(fakeDb(undefined, undefined), caller, 'lf_id_nothing_000');
  assert.equal(missing.status, 404, 'a missing id is not found');

  const foreign = await renameKeyLookup(
    fakeDb({ id: 'k1', workspaceId: 'ws-b' }, { uid: 'user-in-b', members: ['user-in-b'] }),
    caller, 'lf_id_ws-b_0001');
  assert.equal(foreign.status, 404, 'a key of a workspace the caller is not in is not found either');
  assert.deepEqual(foreign, missing, 'the two answers are indistinguishable');
});

test('K1: a key with no workspace (made before keys belonged to one) is not renameable here', async () => {
  const personal = await renameKeyLookup(fakeDb({ id: 'k0' }, undefined), caller, 'lf_id_legacy_0000');
  assert.equal(personal.status, 404);
});

test('K1: a member of the key’s workspace proceeds to the command, which owns the role check', async () => {
  const run = await renameKeyLookup(
    fakeDb({ id: 'k2', workspaceId: 'ws-b' }, { uid: 'owner-b', members: ['owner-b', 'user-in-a'] }),
    caller, 'lf_id_ws-b_0002');
  assert.deepEqual(run, { status: 'run', workspaceId: 'ws-b' });

  const owner = await renameKeyLookup(
    fakeDb({ id: 'k3', workspaceId: 'ws-a' }, { uid: 'user-in-a' }),
    caller, 'lf_id_ws-a_0003');
  assert.deepEqual(owner, { status: 'run', workspaceId: 'ws-a' }, 'the workspace owner is a member');
});

test('K1: a workspace that is gone answers 404, and an API key scoped elsewhere cannot see the id', async () => {
  const gone = await renameKeyLookup(
    fakeDb({ id: 'k4', workspaceId: 'ws-deleted' }, undefined), caller, 'lf_id_ws-deleted_004');
  assert.equal(gone.status, 404);

  const scoped = await renameKeyLookup(
    fakeDb({ id: 'k5', workspaceId: 'ws-b' }, { uid: 'owner-b', members: ['owner-b'] }),
    { uid: 'dev-key', developerWorkspaceId: 'ws-a' }, 'lf_id_ws-b_0005');
  assert.equal(scoped.status, 404, 'an API key of workspace A learns nothing about workspace B');
});

test('K1: a revoked directory grant cannot expose a foreign key through a stale admin claim', async () => {
  const staleAdmin = {
    uid: 'platform-admin', admin: true, role: 'admin', platformAdminDirectoryChecked: true,
  };
  const result = await renameKeyLookup(
    fakeDb(
      { id: 'k7', workspaceId: 'ws-b' },
      { uid: 'owner-b', members: ['owner-b'] },
      // Both directory sources say the grant is absent.
      { admins: undefined, users: { uid: 'platform-admin', role: 'client' } },
    ),
    staleAdmin, 'lf_id_ws-b_0007',
  );
  assert.deepEqual(result, { status: 404 }, 'the answer is indistinguishable from a missing key');
});

test('K1: a platform admin who is in no workspace gets the same 404 as a missing key', async () => {
  const admin = await renameKeyLookup(
    fakeDb({ id: 'k6', workspaceId: 'ws-b' }, { uid: 'owner-b', members: ['owner-b'] }),
    { uid: 'platform-admin', admin: true }, 'lf_id_ws-b_0006');
  assert.deepEqual(admin, { status: 404 }, 'platform admin is not a workspace member');
});

test('K1 revoke: a revoked directory grant cannot expose a foreign key through a stale admin claim', async () => {
  const staleAdmin = {
    uid: 'platform-admin', admin: true, role: 'admin', platformAdminDirectoryChecked: true,
  };
  const result = await revokeKeyLookup(
    fakeDb(
      { id: 'k8', workspaceId: 'ws-b' },
      { uid: 'owner-b', members: ['owner-b'] },
      { admins: undefined, users: { uid: 'platform-admin', role: 'client' } },
    ),
    staleAdmin, 'lf_id_ws-b_0008',
  );
  assert.deepEqual(result, { status: 404 }, 'revoke has the same missing-key answer as rename');
});

test('K1 revoke: a current directory administrator who is not a member gets 404', async () => {
  const result = await revokeKeyLookup(
    fakeDb(
      { id: 'k9', workspaceId: 'ws-b' },
      { uid: 'owner-b', members: ['owner-b'] },
      { admins: { uid: 'platform-admin', isAdmin: true }, users: undefined },
    ),
    { uid: 'platform-admin', admin: true, role: 'admin', platformAdminDirectoryChecked: true }, 'lf_id_ws-b_0009',
  );
  assert.deepEqual(result, { status: 404 }, 'directory authority is not workspace membership');
});
