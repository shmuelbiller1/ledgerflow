import assert from 'node:assert/strict';
import test from 'node:test';
import type { Request } from 'express';
import type { RequestUser } from '../server/auth/requestUser';
import type { AnyCommandDefinition } from '../server/commands/types';
import { executeCommand } from '../server/utils/commandExecutor';
import { workspaceMemberAddCommand, workspaceMemberRemoveCommand } from '../server/commands/workspaceApi';
import { workspaceUpdateRoleCommand } from '../server/commands/workspaceAdmin';
import { workspaceRole } from '../areas/platform/domain/workspaceMembership';
import { workspaceRoleMap } from '../areas/platform/domain/workspaceRoster';
import { workspacesForPerson } from '../server/services/workspaceOwners';
import { ownedWorkspaces } from '../server/services/platformGrantService';
import { captureResponse, fakeRequest, MemoryDb, owner, runnerDependencies, type TestCounters } from './helpers/commandTestUtils';

const ws = 'ws-membership-writes';
const counters = (): TestCounters => ({ runs: 0, previews: 0, afterCommit: 0, audits: 0 });

async function run(db: MemoryDb, definition: AnyCommandDefinition, input: unknown, user: RequestUser = owner) {
  const count = counters();
  const req = fakeRequest(user, { workspaceId: ws, input }) as Request;
  return executeCommand(req, captureResponse().response,
    { definition, workspaceId: ws, input }, runnerDependencies(db, count));
}

function workspace(db: MemoryDb, fields: Record<string, unknown>) {
  db.seed(`workspaces/${ws}`, {
    uid: owner.uid,
    currency: 'USD',
    plan: 'pro',
    bypassBilling: true,
    maxSeats: 100,
    ...fields,
  });
}

test('adding to a legacy role-only row preserves every existing member', async () => {
  const db = new MemoryDb();
  workspace(db, { roles: { [owner.uid]: 'owner', legacy: 'accountant', coowner: 'owner' } });
  const outcome = await run(db, workspaceMemberAddCommand, { memberUid: 'new-person' });
  assert.equal(outcome.ok, true, JSON.stringify(outcome));
  const saved = db.read(`workspaces/${ws}`)!;
  assert.deepEqual([...(saved.members as string[])].sort(), ['coowner', 'legacy', owner.uid, 'new-person'].sort());
  assert.equal(workspaceRole(saved, 'legacy'), 'accountant');
  assert.equal(workspaceRole(saved, 'coowner'), 'owner');
});

test('adding to an explicit roster does not resurrect a stale role key', async () => {
  const db = new MemoryDb();
  workspace(db, { members: [owner.uid, 'legacy'], roles: { [owner.uid]: 'owner', legacy: 'viewer', ghost: 'owner' } });
  const outcome = await run(db, workspaceMemberAddCommand, { memberUid: 'new-person' });
  assert.equal(outcome.ok, true, JSON.stringify(outcome));
  const saved = db.read(`workspaces/${ws}`)!;
  assert.deepEqual([...(saved.members as string[])].sort(), ['legacy', owner.uid, 'new-person'].sort());
  assert.equal(workspaceRole(saved, 'ghost'), 'viewer');
  assert.deepEqual(workspaceRoleMap(saved), {
    [owner.uid]: 'owner', legacy: 'viewer', 'new-person': 'viewer',
  });
});

test('removing from a legacy row does not create an empty authoritative roster', async () => {
  const db = new MemoryDb();
  workspace(db, { roles: { [owner.uid]: 'owner', legacy: 'viewer', other: 'accountant' } });
  const outcome = await run(db, workspaceMemberRemoveCommand, { memberUid: 'legacy' });
  assert.equal(outcome.ok, true, JSON.stringify(outcome));
  const saved = db.read(`workspaces/${ws}`)!;
  assert.equal(Object.hasOwn(saved, 'members'), false);
  assert.equal((saved.roles as Record<string, unknown> | undefined)?.legacy, undefined);
  assert.equal(workspaceRole(saved, 'other'), 'accountant');
});

test('workspace discovery uses the same member and owner rule as the write commands', async () => {
  const db = new MemoryDb();
  db.seed('workspaces/additional', { uid: 'other', members: ['other'], admins: { person: true } });
  db.seed('workspaces/legacy', { uid: 'other', roles: { person: 'owner' } });
  db.seed('workspaces/listed-viewer', { uid: 'other', members: ['person'], roles: { person: 'viewer' } });
  db.seed('workspaces/stale-role', { uid: 'other', members: ['other'], roles: { person: 'owner' } });
  db.seed('workspaces/creator', { uid: 'person', members: ['person'] });

  const found = await workspacesForPerson(db as never, 'person');
  assert.deepEqual(found.map(row => row.id).sort(), ['additional', 'creator', 'legacy', 'listed-viewer'].sort());
  const owned = await ownedWorkspaces(db as never, 'person');
  assert.deepEqual(owned.map(row => row.id).sort(), ['additional', 'creator', 'legacy'].sort());
});

test('demoting an additional owner removes both owner grants', async () => {
  const db = new MemoryDb();
  workspace(db, {
    members: [owner.uid],
    roles: { [owner.uid]: 'owner', coowner: 'owner' },
    admins: { coowner: true },
  });
  const outcome = await run(db, workspaceUpdateRoleCommand, { role: 'viewer', targetUid: 'coowner' });
  assert.equal(outcome.ok, true, JSON.stringify(outcome));
  const saved = db.read(`workspaces/${ws}`)!;
  assert.equal((saved.admins as Record<string, unknown> | undefined)?.coowner, undefined);
  assert.equal((saved.roles as Record<string, unknown> | undefined)?.coowner, 'viewer');
  assert.equal(workspaceRole(saved, 'coowner'), 'viewer');
  assert.ok((saved.members as string[]).includes('coowner'), 'the demoted person remains a viewer, not an owner');
});
