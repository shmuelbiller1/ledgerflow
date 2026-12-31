/**
 * Who may edit budgets is the owner's choice (`workspace.budgeteditors`). Every way to change a budget holds it:
 * `budget.save`, `budget.delete` and the inline edit on a budget card (`record.fields`).
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { budgetDeleteCommand, budgetSaveCommand } from '../server/commands/budgets';
import { workspaceBudgetEditorsCommand } from '../server/commands/budgetEditors';
import { recordFieldsCommand } from '../server/commands/records';
import type { AnyCommandDefinition } from '../server/commands/types';
import { budgetEditorsOf, mayEditBudgets } from '../lib/budgetEditors';
import { previewCommand, runRegisteredCommand } from '../server/utils/commandExecutor';
import { fakeRequest, MemoryDb, owner, runnerDependencies, seedWorkspace, workspaceId } from './helpers/commandTestUtils';

const accountant = { uid: 'acct-1' };
const bookkeeper = { uid: 'book-1' };
const viewer = { uid: 'view-1' };
const roles = { [accountant.uid]: 'accountant', [bookkeeper.uid]: 'bookkeeper', [viewer.uid]: 'viewer' };
const line = { targetId: 'acct_rent', targetType: 'account', amountCents: 250000, period: 'monthly', startDate: '2026-11-01' };

function setup(budgetEditors?: string) {
  const db = new MemoryDb();
  seedWorkspace(db, workspaceId, { roles, members: [owner.uid, ...Object.keys(roles)], ...(budgetEditors ? { budgetEditors } : {}) });
  db.seed('budgets/b1', { id: 'b1', workspaceId, targetId: 'acct_rent', amountCents: 1000, period: 'monthly' });
  db.seed('customers/c1', { id: 'c1', workspaceId, name: 'Acme', address: 'Old' });
  return db;
}
const run = (db: MemoryDb, definition: unknown, input: unknown, user: { uid: string }) =>
  runRegisteredCommand(fakeRequest(user as typeof owner, input), { definition: definition as AnyCommandDefinition, workspaceId, input }, runnerDependencies(db));
const inline = { collection: 'budgets', id: 'b1', fields: { amountCents: 900000 } };
const codeOf = (outcome: Awaited<ReturnType<typeof run>>) => (outcome.ok ? 'ok' : `${outcome.status} ${outcome.code}`);

for (const stored of [undefined, 'owners', 'everyone']) {
  test(`only owners edit when the choice is ${stored ?? 'not stored'}: save, delete and the inline edit all refuse`, async () => {
    const db = setup(stored);
    for (const person of [accountant, bookkeeper, viewer]) {
      assert.equal(codeOf(await run(db, budgetSaveCommand, { ...line, id: 'b1' }, person)), '403 ROLE_REQUIRED');
      assert.equal(codeOf(await run(db, budgetSaveCommand, line, person)), '403 ROLE_REQUIRED');
      assert.equal(codeOf(await run(db, budgetDeleteCommand, { id: 'b1' }, person)), '403 ROLE_REQUIRED');
      assert.equal(codeOf(await run(db, recordFieldsCommand, inline, person)), '403 ROLE_REQUIRED');
    }
    assert.equal(db.entries('budgets').length, 1);
    assert.equal(db.read('budgets/b1')!.amountCents, 1000);
    assert.equal(codeOf(await run(db, recordFieldsCommand, inline, owner)), 'ok');
    assert.equal(db.read('budgets/b1')!.amountCents, 900000);
  });
}

test('when the owner allows it, accountants and bookkeepers edit budgets and a viewer still does not', async () => {
  for (const person of [accountant, bookkeeper]) {
    const db = setup('bookkeepers');
    assert.equal(codeOf(await run(db, budgetSaveCommand, { ...line, id: 'b1' }, person)), 'ok');
    assert.equal(db.read('budgets/b1')!.amountCents, 250000);
    assert.equal(codeOf(await run(db, recordFieldsCommand, inline, person)), 'ok');
    assert.equal(db.read('budgets/b1')!.amountCents, 900000);
    assert.equal(codeOf(await run(db, budgetDeleteCommand, { id: 'b1' }, person)), 'ok');
    assert.equal(db.read('budgets/b1'), undefined);
  }
  const db = setup('bookkeepers');
  for (const [definition, input] of [[budgetSaveCommand, line], [budgetDeleteCommand, { id: 'b1' }], [recordFieldsCommand, inline]] as const) {
    assert.equal(codeOf(await run(db, definition, input, viewer)), '403 ROLE_REQUIRED');
  }
  assert.equal(db.read('budgets/b1')!.amountCents, 1000);
});

test('the budget rule does not change who edits other records in place', async () => {
  const db = setup();
  assert.equal(codeOf(await run(db, recordFieldsCommand, { collection: 'customers', id: 'c1', fields: { address: 'New' } }, bookkeeper)), 'ok');
  assert.equal(db.read('customers/c1')!.address, 'New');
});

test('permission taken away just before the save commits is refused', async () => {
  const db = setup('bookkeepers');
  db.beforeTransaction = () => { db.beforeTransaction = undefined; seedWorkspace(db, workspaceId, { roles, members: [owner.uid, ...Object.keys(roles)], budgetEditors: 'owners' }); };
  assert.equal(codeOf(await run(db, budgetSaveCommand, { ...line, id: 'b1' }, bookkeeper)), '403 ROLE_REQUIRED');
  assert.equal(db.read('budgets/b1')!.amountCents, 1000);
});

test('a preview is refused like the save it describes', async () => {
  const db = setup();
  const input = { ...line, id: 'b1' };
  const preview = await previewCommand(fakeRequest(bookkeeper as typeof owner, input), { definition: budgetSaveCommand as unknown as AnyCommandDefinition, workspaceId, input }, runnerDependencies(db));
  assert.equal(preview.ok, false);
});

test('only an owner changes the choice; it is audited and can be put back', async () => {
  const db = setup();
  const input = { budgetEditors: 'bookkeepers' as const };
  for (const person of [accountant, bookkeeper, viewer]) {
    assert.equal(codeOf(await run(db, workspaceBudgetEditorsCommand, input, person)), '403 ROLE_REQUIRED');
  }
  assert.equal(db.read(`workspaces/${workspaceId}`)!.budgetEditors, undefined);
  assert.equal(codeOf(await run(db, workspaceBudgetEditorsCommand, { budgetEditors: 'viewers' }, owner)), '400 INVALID_INPUT');
  const saved = await run(db, workspaceBudgetEditorsCommand, input, owner);
  assert.equal(saved.ok, true);
  assert.equal(db.read(`workspaces/${workspaceId}`)!.budgetEditors, 'bookkeepers');
  const result = { workspaceId, before: 'owners' as const, budgetEditors: 'bookkeepers' as const };
  assert.deepEqual(workspaceBudgetEditorsCommand.inverse!(input, result), { command: 'workspace.budgeteditors', input: { budgetEditors: 'owners' } });
  const audit = workspaceBudgetEditorsCommand.audit(input, result) as { action: string; description: string };
  assert.equal(audit.action, 'BUDGET_EDITORS_CHANGED');
  assert.match(audit.description, /only owners to owners, accountants and bookkeepers/);
});

test('an API key cannot change who may edit budgets', async () => {
  const db = setup();
  const outcome = await run(db, workspaceBudgetEditorsCommand, { budgetEditors: 'bookkeepers' }, { ...owner, usedApiKeyId: 'key-1' } as never);
  assert.equal(outcome.ok, false);
  assert.equal(db.read(`workspaces/${workspaceId}`)!.budgetEditors, undefined);
});

test('the shared rule: a stored value nobody knows is the narrower choice', () => {
  assert.equal(budgetEditorsOf(undefined), 'owners');
  assert.equal(budgetEditorsOf({ budgetEditors: true }), 'owners');
  assert.equal(mayEditBudgets('viewer', { budgetEditors: 'bookkeepers' }), false);
  assert.equal(mayEditBudgets('owner', {}), true);
});
