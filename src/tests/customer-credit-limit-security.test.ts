import assert from 'node:assert/strict';
import test from 'node:test';
import { executeCommand } from '../server/utils/commandExecutor';
import { customerUpdateCommand, customerUpdateInput } from '../server/commands/customers';
import { CREDIT_LIMIT_METADATA_KEY } from '../lib/customerCreditLimits';
import { captureResponse, fakeRequest, MemoryDb, owner, runnerDependencies, seedWorkspace, workspaceId } from './helpers/commandTestUtils';

test('bookkeepers cannot remove or raise a customer credit limit', async () => {
  const db = new MemoryDb();
  const bookkeeper = { ...owner, uid: 'bookkeeper-credit-limit' };
  seedWorkspace(db, workspaceId, { uid: owner.uid, members: [owner.uid, bookkeeper.uid], roles: { [bookkeeper.uid]: 'bookkeeper' } });
  db.seed('customers/customer-1', { id: 'customer-1', uid: owner.uid, workspaceId, name: 'Acme', metadata: { [CREDIT_LIMIT_METADATA_KEY]: 10000 } });
  const unchanged = customerUpdateInput.parse({ id: 'customer-1', data: { name: 'Acme Design', metadata: { [CREDIT_LIMIT_METADATA_KEY]: 10000, language: 'en' } } });
  const unchangedResult = await executeCommand(fakeRequest(bookkeeper, { workspaceId, input: unchanged }), captureResponse().response,
    { definition: customerUpdateCommand, workspaceId, input: unchanged }, runnerDependencies(db));
  assert.equal(unchangedResult.ok, true, `unchanged limit profile edit: ${JSON.stringify(unchangedResult)}`);
  for (const limit of [null, 20000]) {
    const input = customerUpdateInput.parse({ id: 'customer-1', data: { metadata: { [CREDIT_LIMIT_METADATA_KEY]: limit } } });
    const result = await executeCommand(fakeRequest(bookkeeper, { workspaceId, input }), captureResponse().response,
      { definition: customerUpdateCommand, workspaceId, input }, runnerDependencies(db));
    assert.equal(result.ok, false);
    assert.equal((db.read('customers/customer-1')?.metadata as Record<string, unknown>)[CREDIT_LIMIT_METADATA_KEY], 10000);
  }
});
