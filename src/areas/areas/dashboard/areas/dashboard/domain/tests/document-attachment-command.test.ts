import test from 'node:test';
import assert from 'node:assert/strict';
import { documentSaveCommand, documentSaveInput } from '../server/commands/attachments';
import { runRegisteredCommand } from '../server/utils/commandExecutor';
import { fakeRequest, MemoryDb, owner, runnerDependencies, seedWorkspace, workspaceId } from './helpers/commandTestUtils';

const file = {
  name: 'receipt.pdf',
  fileUrl: 'data:application/pdf;base64,JVBERi0xLjcKJSVFT0Y=',
  mimeType: 'application/pdf',
  linkedCollection: 'bills',
  linkedId: 'bill-1',
};

async function save(db: MemoryDb, input: unknown) {
  const parsed = documentSaveInput.parse(input);
  return runRegisteredCommand(fakeRequest(owner, parsed), {
    definition: documentSaveCommand, workspaceId, input: parsed,
  }, runnerDependencies(db));
}

test('document.save restricts linked collections and requires an existing same-workspace target', async () => {
  const db = new MemoryDb();
  seedWorkspace(db, workspaceId);
  db.seed('bills/bill-1', { id: 'bill-1', workspaceId, status: 'draft' });

  assert.equal(documentSaveInput.safeParse({ ...file, linkedCollection: 'users' }).success, false,
    'callers cannot select arbitrary database tables');
  const valid = await save(db, file);
  assert.equal(valid.ok, true, valid.ok ? '' : valid.message);
  assert.equal(db.entries('documents').length, 1);

  const missing = await save(db, { ...file, linkedId: 'missing-bill' });
  assert.equal(missing.ok, false);
  if (!missing.ok) { assert.equal(missing.status, 409); assert.equal(missing.code, 'LINK_TARGET_NOT_FOUND'); }
  assert.equal(db.entries('documents').length, 1, 'missing parents do not create orphan attachments');

  db.seed('bills/foreign-bill', { id: 'foreign-bill', workspaceId: 'other-workspace' });
  const foreign = await save(db, { ...file, linkedId: 'foreign-bill' });
  assert.equal(foreign.ok, false);
  if (!foreign.ok) { assert.equal(foreign.status, 409); assert.equal(foreign.code, 'LINK_TARGET_NOT_FOUND'); }
  assert.equal(db.entries('documents').length, 1, 'foreign parents do not create attachments');
});
