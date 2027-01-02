/**
 * SF-69: setup save subcommand ids come from the save run, not only the plan's content.
 * Saving plan A, then B, then A again must apply A again instead of replaying A's old command
 * results and leaving B's values in the books.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import '../server/commands/defaultRegistry';
import { saveSetupPlan } from '../areas/setup/server/setupPlanSave';
import type { SetupPlan } from '../lib/setupPlan';
import type { Firestore } from '../server/db/firestore';
import { SerialDb } from './helpers/commandTestUtils';

const ws = 'ws-sf69';
const owner = 'owner-sf69';

const fresh = () => {
  const db = new SerialDb();
  db.seed(`workspaces/${ws}`, { id: ws, uid: owner, name: 'Test books', currency: 'USD', members: [owner], roles: { [owner]: 'owner' } });
  return db;
};

const planOf = (name: string, location: string): SetupPlan => ({
  business: { currency: 'USD', name },
  accounts: [
    { code: '1010', name: 'Bank', type: 'asset', kind: 'bank' },
    { code: '1100', name: 'Customers', type: 'asset', kind: 'receivable' },
    { code: '2000', name: 'Suppliers', type: 'liability', kind: 'payable' },
    { code: '4000', name: 'Sales', type: 'revenue' },
  ],
  labels: [{
    id: 'location',
    name: 'Location',
    role: 'informational',
    why: 'Which location earned it?',
    values: [{ code: 'N', name: location }],
  }],
  oldAccounts: [],
  rules: [],
  owners: [],
  whatGoesWhere: [],
  questions: [],
} as SetupPlan);

test('SF-69: saving plan A, then B, then A again applies A fresh instead of leaving B\'s values', async () => {
  const db = fresh();
  const planA = planOf('Alpha Books', 'North');
  const planB = planOf('Beta Books', 'South');

  const first = await saveSetupPlan(db as unknown as Firestore, { workspaceId: ws, actor: { uid: owner }, plan: planA });
  assert.equal(first.alreadySaved, false);
  assert.equal(db.read(`workspaces/${ws}`)?.name, 'Alpha Books');
  const nodeAfterA = db.entries('dimensionNodes').find(e => (e.data as { id?: string }).id === 'N')?.data as { description?: string } | undefined;
  assert.equal(nodeAfterA?.description, 'North');

  const second = await saveSetupPlan(db as unknown as Firestore, { workspaceId: ws, actor: { uid: owner }, plan: planB });
  assert.equal(second.alreadySaved, false);
  assert.equal(db.read(`workspaces/${ws}`)?.name, 'Beta Books');

  const third = await saveSetupPlan(db as unknown as Firestore, { workspaceId: ws, actor: { uid: owner }, plan: planA });
  assert.equal(third.alreadySaved, false, 'the second save of A is a new save, not the earlier cached result');
  assert.equal(db.read(`workspaces/${ws}`)?.name, 'Alpha Books', 'A\'s workspace name is applied again, not left at B\'s');
});
