import test from 'node:test';
import assert from 'node:assert/strict';
import { runRegisteredCommand, previewCommand, withLegacyInputIdempotencyHash } from '../server/utils/commandExecutor';
import { workspaceMemberAddCommand, workspaceMemberRemoveCommand, workspaceRestoreBackupCommand, workspaceApiCreateCommand, WORKSPACE_API_COMMANDS } from '../server/commands/workspaceApi';
import { taxProfilesSaveCommand } from '../server/commands/savedLists';
import { entityProfilesSaveCommand } from '../server/commands/entityProfiles';
import { dimensionAxesCommand, dimensionNodeCommand } from '../server/commands/dimensions';
import type { AnyCommandDefinition } from '../server/commands/types';
import { executeCommand } from '../server/utils/commandExecutor';
import { accountMergeCommand } from '../server/commands/workspaceHousekeeping';
import { fakeRequest, MemoryDb, owner, runnerDependencies, seedWorkspace, workspaceId } from './helpers/commandTestUtils';

function setup() { const db = new MemoryDb(); seedWorkspace(db, workspaceId, { plan: 'growth', members: [owner.uid, 'staff'], roles: { staff: 'bookkeeper' } }); return db; }
function run(db: MemoryDb, definition: AnyCommandDefinition, input: unknown, key?: string, user = owner, legacyRoute = false) {
  return runRegisteredCommand(fakeRequest(user, input, key), { definition, workspaceId, input, legacyRoute }, runnerDependencies(db));
}
/** The same run, with the audit rows the command writes kept (the default harness only counts them). */
async function runAudited(db: MemoryDb, definition: AnyCommandDefinition, input: unknown, key?: string, user = owner) {
  const written: Array<{ action: string; entityType: string; entityId: string; details: Record<string, unknown> }> = [];
  const outcome = await runRegisteredCommand(fakeRequest(user, input, key), { definition, workspaceId, input },
    { ...runnerDependencies(db), auditWriter: async entry => { written.push(entry as never); return 'audit-test'; } });
  return { outcome, written };
}

test('workspace API commands expose examples, roles and previews', async () => {
  for (const command of WORKSPACE_API_COMMANDS) assert.equal(command.input.safeParse(command.describe.example).success, true, command.name);
  const db = setup();
  const result = await previewCommand(fakeRequest(owner, {}), { definition: workspaceRestoreBackupCommand, workspaceId, input: { backup: {} } }, runnerDependencies(db));
  assert.equal(result.ok, true);
  assert.equal(db.directWriteCount, 0);
});

test('membership changes, refuses last owner and viewer, and replays without writing twice', async () => {
  const db = setup();
  const added = await run(db, workspaceMemberAddCommand, { memberUid: 'new-user' }, 'add-1');
  assert.equal(added.ok, true);
  assert.deepEqual(db.read(`workspaces/${workspaceId}`)?.members, [owner.uid, 'staff', 'new-user']);
  const replay = await run(db, workspaceMemberAddCommand, { memberUid: 'new-user' }, 'add-1');
  assert.equal(replay.ok && replay.replayed, true);
  const forbidden = await run(db, workspaceMemberRemoveCommand, { memberUid: 'new-user' }, undefined, { uid: 'staff', email: 'staff@example.test' });
  assert.equal(forbidden.ok, false); if (!forbidden.ok) assert.equal(forbidden.status, 403);
  const lastOwner = await run(db, workspaceMemberRemoveCommand, { memberUid: owner.uid });
  assert.equal(lastOwner.ok, false); if (!lastOwner.ok) { assert.equal(lastOwner.status, 400); assert.match(lastOwner.message, /last owner/); }
  const removed = await run(db, withLegacyInputIdempotencyHash(workspaceMemberRemoveCommand), { memberUid: 'staff' }, 'remove-1');
  assert.equal(removed.ok, true);
  assert.deepEqual(db.read(`workspaces/${workspaceId}`)?.members, [owner.uid, 'new-user']);
  assert.deepEqual(db.read(`workspaces/${workspaceId}`)?.roles, {});
  const changedTarget = await run(db, withLegacyInputIdempotencyHash(workspaceMemberRemoveCommand), { memberUid: 'new-user' }, 'remove-1');
  assert.equal(changedTarget.ok, false); if (!changedTarget.ok) assert.equal(changedTarget.status, 409);
});

test('removing a member clears their legacy admin flag and workspace API keys', async () => {
  const db = setup();
  seedWorkspace(db, workspaceId, { admins: { staff: true, [owner.uid]: true } });
  db.seed(`apiKeys/${workspaceId}_staff`, { id: `${workspaceId}_staff`, workspaceId, uid: 'staff', name: 'Staff key', scopes: [] });
  db.seed(`apiKeys/${workspaceId}_owner`, { id: `${workspaceId}_owner`, workspaceId, uid: owner.uid, name: 'Owner key', scopes: [] });
  db.seed('apiKeys/other_staff', { id: 'other_staff', workspaceId: 'other-workspace', uid: 'staff', name: 'Other key', scopes: [] });
  const removed = await run(db, workspaceMemberRemoveCommand, { memberUid: 'staff' });
  assert.equal(removed.ok, true);
  const workspace = db.read(`workspaces/${workspaceId}`) || {};
  assert.deepEqual(workspace.admins, { [owner.uid]: true });
  assert.equal(db.read(`apiKeys/${workspaceId}_staff`), undefined);
  assert.ok(db.read(`apiKeys/${workspaceId}_owner`));
  assert.ok(db.read('apiKeys/other_staff'));
});

test('removing the workspace creator transfers the authoritative owner identity to an existing co-owner', async () => {
  const db = setup();
  const coowner = 'coowner-user';
  seedWorkspace(db, workspaceId, {
    uid: owner.uid,
    members: [owner.uid, coowner, 'staff'],
    roles: { [coowner]: 'owner', staff: 'bookkeeper' },
    approvalDelegates: [{ from: owner.uid, to: coowner, until: '2027-01-01' }],
  });
  const preview = await previewCommand(fakeRequest(owner, { memberUid: owner.uid }), {
    definition: workspaceMemberRemoveCommand, workspaceId, input: { memberUid: owner.uid },
  }, runnerDependencies(db));
  assert.equal(preview.ok, true);
  if (preview.ok) assert.match(JSON.stringify(preview.preview), /coowner-user/);

  const { outcome, written } = await runAudited(db, workspaceMemberRemoveCommand, { memberUid: owner.uid });
  assert.equal(outcome.ok, true);
  const workspace = db.read(`workspaces/${workspaceId}`)!;
  assert.equal(workspace.uid, coowner, 'uid is the authoritative creator-owner identity');
  assert.deepEqual(workspace.members, [coowner, 'staff']);
  assert.deepEqual(workspace.roles, { [coowner]: 'owner', staff: 'bookkeeper' });
  assert.deepEqual(workspace.approvalDelegates, [], 'delegations involving the removed creator are dropped');
  const { isWorkspaceMemberData } = await import('../server/db/firestore');
  assert.equal(isWorkspaceMemberData(workspace, { uid: owner.uid }, workspaceId), false, 'removed creator is no longer implicitly a member/owner');
  assert.equal(isWorkspaceMemberData(workspace, { uid: coowner }, workspaceId), true);
  assert.equal(written[0]?.details.ownershipTransferredTo, coowner);
});

test('MB1: a new membership writes one MEMBER_ADDED audit row; retries and no-ops do not duplicate it', async () => {
  const db = setup();
  const added = await runAudited(db, workspaceMemberAddCommand, { memberUid: 'new-user' }, 'add-audit-1');
  assert.equal(added.outcome.ok, true);
  const rows = (written: typeof added.written) => written.filter(row => row.action === 'MEMBER_ADDED');
  assert.equal(rows(added.written).length, 1, 'exactly one MEMBER_ADDED row for the new grant');
  const row = rows(added.written)[0];
  assert.equal(row.entityId, workspaceId);
  assert.equal(row.entityType, 'workspace');
  assert.equal(row.details.addedUid, 'new-user');
  assert.equal(row.details.memberCount, 3, 'the resulting member count (owner, staff, new-user) is recorded');
  assert.match(String(row.details.description), /Member new-user added/);

  // An idempotent replay (same key) must not write a second audit row: the grant is unchanged.
  const replay = await runAudited(db, workspaceMemberAddCommand, { memberUid: 'new-user' }, 'add-audit-1');
  assert.equal(replay.outcome.ok && replay.outcome.replayed, true);
  assert.equal(rows(replay.written).length, 0, 'a replay writes no second audit entry');

  // A no-op add (the member is already present) writes no audit row.
  const noop = await runAudited(db, workspaceMemberAddCommand, { memberUid: 'new-user' }, 'add-audit-2');
  assert.equal(noop.outcome.ok, true);
  assert.equal(rows(noop.written).length, 0, 'a no-op add writes no audit row');

  // An add by email records the lookup the owner used (the lookup itself needs the auth backend, so the
  // summary is read here from the command the runner would call).
  const byEmail = workspaceMemberAddCommand.audit({ email: 'added-by-email@example.test' },
    { workspaceId, memberUid: 'found-user', members: [owner.uid, 'staff', 'found-user'], changed: true });
  assert.equal(byEmail?.action, 'MEMBER_ADDED');
  assert.equal(byEmail?.details?.emailLookup, 'added-by-email@example.test');
  assert.equal(byEmail?.details?.addedUid, 'found-user', 'the person the lookup found is the one recorded');

  // A viewer cannot add a member and writes no audit row (negative role test).
  const forbidden = await runAudited(db, workspaceMemberAddCommand, { memberUid: 'intruder' }, 'add-audit-4', { uid: 'staff', email: 'staff@example.test' });
  assert.equal(forbidden.outcome.ok, false); if (!forbidden.outcome.ok) assert.equal(forbidden.outcome.status, 403);
  assert.equal(rows(forbidden.written).length, 0, 'a refused add writes no audit row');
});

test('restore runs in the command transaction, preserves other workspaces and replays', async () => {
  const db = setup();
  db.seed('chartAccounts/old', { workspaceId, name: 'Old' });
  db.seed('chartAccounts/foreign', { workspaceId: 'other', name: 'Other' });
  const backup = { schemaVersion: 1, accounts: [{ id: 'new', name: 'New' }] };
  const first = await run(db, workspaceRestoreBackupCommand, { backup }, 'restore-1');
  assert.equal(first.ok, true, !first.ok ? first.message : '');
  assert.equal(db.read('chartAccounts/old'), undefined);
  assert.equal(db.read('chartAccounts/new')?.name, 'New');
  assert.equal(db.read('chartAccounts/foreign')?.name, 'Other');
  assert.equal(db.entries('auditLogs').filter(x => x.data.action === 'WORKSPACE_RESTORED').length, 1);
  const replay = await run(db, workspaceRestoreBackupCommand, { backup }, 'restore-1');
  assert.equal(replay.ok && replay.replayed, true);
  assert.equal(db.entries('auditLogs').filter(x => x.data.action === 'WORKSPACE_RESTORED').length, 1);
});

test('restore refuses foreign records and closed books without deleting anything', async () => {
  const db = setup(); db.seed('chartAccounts/old', { workspaceId }); db.seed('chartAccounts/foreign', { workspaceId: 'other' });
  const foreign = await run(db, workspaceRestoreBackupCommand, { backup: { accounts: [{ id: 'foreign', name: 'take' }] } });
  assert.equal(foreign.ok, false); if (!foreign.ok) assert.equal(foreign.status, 409);
  assert.ok(db.read('chartAccounts/old')); assert.equal(db.read('chartAccounts/foreign')?.workspaceId, 'other');
  seedWorkspace(db, workspaceId, { lockDate: '2026-01-31' });
  const closed = await run(db, workspaceRestoreBackupCommand, { backup: {} });
  assert.equal(closed.ok, false); if (!closed.ok) assert.equal(closed.status, 409);
  assert.ok(db.read('chartAccounts/old'));
});

test('API workspace creation owns privileged fields, refuses scoped keys and retries safely', async () => {
  const db = setup();
  // CR6: creating a second workspace is allowed on a plan that includes more than one entity.
  seedWorkspace(db, workspaceId, { plan: 'pro', members: [owner.uid, 'staff'], roles: { staff: 'bookkeeper' } });
  // the currency is asked for, never defaulted (AI #1 audit, #1287): a caller who omits it is refused below
  const input = { fields: { name: 'Fresh Books', currency: 'ils', uid: 'intruder', id: 'arbitrary', admins: { intruder: true }, isClosed: true } };
  const first = await run(db, workspaceApiCreateCommand, input, 'create-1');
  assert.equal(first.ok, true, !first.ok ? first.message : '');
  if (!first.ok) return;
  const ws = (first.data as { workspace: Record<string, unknown> }).workspace;
  assert.equal(ws.uid, owner.uid); assert.equal(ws.isClosed, false); assert.equal(ws.admins, undefined); assert.match(String(ws.id), /^ws_[0-9a-f]{32}$/);
  assert.equal(ws.currency, 'ILS', 'the asked-for currency, upper-cased, not a dollar default');
  const retry = await run(db, workspaceApiCreateCommand, input, 'create-1');
  assert.equal(retry.ok && retry.replayed, true);
  assert.equal(db.entries('workspaces').length, 2);
  assert.equal(db.entries('auditLogs').filter(x => x.data.action === 'WORKSPACE_CREATED').length, 1);
  const denied = await run(db, workspaceApiCreateCommand, input, 'create-1', { ...owner, developerWorkspaceId: workspaceId });
  assert.equal(denied.ok, false); if (!denied.ok) assert.equal(denied.status, 403);
  const { currency: _omitted, ...noCurrency } = input.fields;
  const refused = await run(db, workspaceApiCreateCommand, { fields: noCurrency }, 'create-2');
  assert.equal(refused.ok, false, 'a workspace with no currency is refused, never opened in dollars');
  if (!refused.ok) { assert.equal(refused.status, 400); assert.match(refused.message, /currency/); }
});


test('a workspace-scoped API key provisions a Path B world with its tax and legal-entity profiles', async () => {
  const db = setup();
  const keyOwner = { ...owner, usedApiKeyId: 'seller-key', developerWorkspaceId: workspaceId };
  const axes = await run(db, dimensionAxesCommand, { dimensions: [{ id: 'world', name: 'Legal entity', isWorld: true }] }, 'world-axis', keyOwner);
  assert.equal(axes.ok, true, !axes.ok ? axes.message : '');
  const node = await run(db, dimensionNodeCommand, { node: { id: 'llc-tx', dimensionId: 'world', description: 'Texas LLC' }, createOnly: true }, 'world-node', keyOwner);
  assert.equal(node.ok, true, !node.ok ? node.message : '');
  const profiles = { labels: { 'world:llc-tx': { name: 'Texas LLC', place: { country: 'US', state: 'TX' }, registrations: [{ kind: 'sales_tax', number: 'TX-123', place: { country: 'US', state: 'TX' } }] } } };
  const result = await run(db, taxProfilesSaveCommand as AnyCommandDefinition, { profiles }, 'tax-profile-1', keyOwner);
  assert.equal(result.ok, true, !result.ok ? result.message : '');
  // with what was sent, the registration each value of the label files under (its own here)
  assert.deepEqual(db.read(`workspaces/${workspaceId}`)?.taxProfiles, { ...profiles, family: { 'world:texas llc': 'llc-tx' } });
  assert.equal(db.entries('auditLogs').filter(row => row.data.action === 'TAX_PROFILES_SET').length, 1);
  const entityProfiles = { labels: { 'world:llc-tx': { legalName: 'Texas LLC', taxIds: [{ country: 'US', kind: 'tax', value: 'EIN-TEST' }] } } };
  const identity = await run(db, entityProfilesSaveCommand as AnyCommandDefinition, { profiles: entityProfiles }, 'entity-profile-1', keyOwner);
  assert.equal(identity.ok, true, !identity.ok ? identity.message : '');
  assert.deepEqual(db.read(`workspaces/${workspaceId}`)?.entityProfiles, entityProfiles);
  assert.equal(db.entries('auditLogs').filter(row => row.data.action === 'ENTITY_PROFILES_SET').length, 1);
});

test('the seat-cap gate runs for a new add, but not for the replay that filled the last seat', async () => {
  const db = setup();
  // explicit two-seat override: this test proves the replay/capacity gate, not the Free 1-seat limit
  seedWorkspace(db, workspaceId, { members: [], maxSeats: 2 });
  let checks = 0;
  const deps = { ...runnerDependencies(db), async checkCapacity() {
    checks++;
    const members = db.read(`workspaces/${workspaceId}`)?.members as string[];
    if (members.length >= 1) throw Object.assign(new Error('seat limit reached'), { status: 402, code: 'SEAT_CAPACITY_EXCEEDED', body: { status: 'error', message: 'seat limit reached', cap: 1, current: 1 } });
  } };
  const input = { memberUid: 'new-user' };
  const invoke = (key: string) => runRegisteredCommand(fakeRequest(owner, input, key), { definition: workspaceMemberAddCommand, workspaceId, input }, deps);
  const first = await invoke('seat-key'); assert.equal(first.ok, true);
  const retry = await invoke('seat-key'); assert.equal(retry.ok && retry.replayed, true); assert.equal(checks, 1);
  const next = await invoke('other-key'); assert.equal(next.ok, false); if (!next.ok) { assert.equal(next.status, 402); assert.equal(next.code, 'SEAT_CAPACITY_EXCEEDED'); }
  assert.equal(checks, 2);
});
