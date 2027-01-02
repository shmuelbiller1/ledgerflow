/** SF-71: Flo may propose workspace.setupplan, with the command's own person, role and workspace scope. */
import assert from 'node:assert/strict';
import test from 'node:test';
import type { RequestUser } from '../server/auth/requestUser';
import { commandRegistry } from '../server/commands/defaultRegistry';
import { stepCommand, stepCommandNames, stepRisk } from '../server/commands/sandboxStepCommands';
import { draftableCommands } from '../server/services/assistantCatalog';
import { findAssistantCommands } from '../server/services/agentOperations';
import { setupPlanCommandInput } from '../areas/setup/server/setupPlanCommand';
import { runRegisteredCommand } from '../server/utils/commandExecutor';
import { MemoryDb, fakeRequest, runnerDependencies, seedWorkspace, workspaceId, owner } from './helpers/commandTestUtils';

const plan = {
  business: { currency: 'USD' },
  labels: [],
  accounts: [
    { code: '1100', name: 'Customers', type: 'asset' as const, kind: 'receivable' as const },
    { code: '2000', name: 'Suppliers', type: 'liability' as const, kind: 'payable' as const },
  ],
  oldAccounts: [],
  rules: [],
  owners: [],
  whatGoesWhere: [],
  questions: [],
};

test('Flo can propose workspace.setupplan within its owner and accountant scope', () => {
  const command = stepCommand('workspace.setupplan');
  assert.equal(command.name, 'workspace.setupplan');
  assert.equal(command.scope ?? 'workspace', 'workspace');
  assert.deepEqual(command.roles, ['owner', 'accountant']);
  assert.equal(command.peopleOnly, true);
  assert.equal(stepRisk('workspace.setupplan'), 'normal');
  assert.ok(stepCommandNames().includes('workspace.setupplan'));

  const workspace = { uid: 'owner-1', members: ['owner-1', 'acct-1', 'book-1'], roles: { 'acct-1': 'accountant', 'book-1': 'bookkeeper' } };
  const ownerCommands = draftableCommands(workspace, { uid: 'owner-1' });
  assert.ok(ownerCommands.some(offered => offered.name === 'workspace.setupplan'), 'the owner is offered setup by chat');
  assert.ok(draftableCommands(workspace, { uid: 'acct-1' }).some(offered => offered.name === 'workspace.setupplan'), 'an accountant is offered setup by chat');
  assert.ok(!draftableCommands(workspace, { uid: 'book-1' }).some(offered => offered.name === 'workspace.setupplan'), 'a bookkeeper is not offered setup by chat');
  const tool = findAssistantCommands(ownerCommands, 'workspace setupplan', 8).find(hit => hit.command === 'workspace.setupplan')?.tool;
  assert.equal(tool?.name, 'propose_workspace_setupplan');
});

test('workspace.setupplan still refuses callers outside its person, role and workspace scope', async () => {
  const input = setupPlanCommandInput.parse({ plan });
  const definition = commandRegistry.get('workspace.setupplan')!;
  const run = async (user: RequestUser, fields: Record<string, unknown> = {}) => {
    const db = new MemoryDb();
    seedWorkspace(db, workspaceId, fields);
    return runRegisteredCommand(fakeRequest(user, { input }), { definition, workspaceId, input }, runnerDependencies(db));
  };

  const wrongWorkspaceKey: RequestUser = { ...owner, usedApiKeyId: 'key-1', developerWorkspaceId: 'ws-other' };
  const wrongWorkspace = await run(wrongWorkspaceKey);
  assert.equal(wrongWorkspace.ok, false);
  if (!wrongWorkspace.ok) assert.equal(wrongWorkspace.code, 'WORKSPACE_SCOPE');

  const workspaceKey: RequestUser = { ...owner, usedApiKeyId: 'key-1', developerWorkspaceId: workspaceId };
  const viaKey = await run(workspaceKey);
  assert.equal(viaKey.ok, false);
  if (!viaKey.ok) assert.equal(viaKey.code, 'PERSON_ONLY');

  const assistant: RequestUser = { ...owner, assistantSandboxId: 'sandbox-1' };
  const viaAssistant = await run(assistant);
  assert.equal(viaAssistant.ok, false);
  if (!viaAssistant.ok) assert.equal(viaAssistant.code, 'PERSON_ONLY');

  const bookkeeper: RequestUser = { uid: 'book-1', email: 'book@example.test', aal: 'aal2' };
  const byRole = await run(bookkeeper, { members: ['owner-1', 'book-1'], roles: { 'book-1': 'bookkeeper' } });
  assert.equal(byRole.ok, false);
  if (!byRole.ok) assert.equal(byRole.code, 'ROLE_REQUIRED');
});
