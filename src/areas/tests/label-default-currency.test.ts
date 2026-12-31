/** ANY-7 (#1319): a label value's default currency through `workspace.dimensionnode` and `workspace.dimensionnodes`. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { executeCommand } from '../server/utils/commandExecutor';
import { dimensionNodeCommand, dimensionNodeInput, dimensionNodesCommand, dimensionNodesInput } from '../server/commands/dimensions';
import { captureResponse, fakeRequest, MemoryDb, owner, runnerDependencies, seedWorkspace, workspaceId } from './helpers/commandTestUtils';

const row = `dimensionNodes/${workspaceId}_entity_E1`;
const node = { id: 'E1', dimensionId: 'entity', description: 'North Company', status: 'active' as const };
const change = (fields: Record<string, unknown>) => ({ dimensionId: 'entity', nodeId: 'E1', fields });
const run = (db: MemoryDb, input: unknown) => executeCommand(fakeRequest(owner, { workspaceId, input }), captureResponse().response,
  { definition: dimensionNodeCommand, workspaceId, input: dimensionNodeInput.parse(input) }, runnerDependencies(db));

test('the default is saved in capitals, changes nothing else on the value, and is cleared with null', async () => {
  const db = new MemoryDb();
  seedWorkspace(db, workspaceId);
  assert.equal((await run(db, { node })).ok, true);
  assert.equal((await run(db, change({ defaultCurrency: 'eur' }))).ok, true);
  assert.equal(db.read(row)!.defaultCurrency, 'EUR');
  assert.equal(db.read(row)!.description, 'North Company');
  assert.equal((await run(db, change({ defaultCurrency: null }))).ok, true);
  assert.equal(db.read(row)!.defaultCurrency, null);
});

test('"Save labels" sends the whole value back and keeps its default, set or cleared', async () => {
  const db = new MemoryDb();
  seedWorkspace(db, workspaceId);
  for (const defaultCurrency of ['EUR', null]) {
    const input = { nodes: [{ ...node, defaultCurrency }] };
    const result = await executeCommand(fakeRequest(owner, { workspaceId, input }), captureResponse().response,
      { definition: dimensionNodesCommand, workspaceId, input: dimensionNodesInput.parse(input) }, runnerDependencies(db));
    assert.equal(result.ok, true);
    assert.equal(db.read(row)!.defaultCurrency, defaultCurrency);
  }
});

test('anything that is not a 3-letter code is refused', () => {
  for (const bad of ['', 'EURO', '€', 12]) {
    assert.equal(dimensionNodeInput.safeParse(change({ defaultCurrency: bad })).success, false, String(bad));
  }
});
