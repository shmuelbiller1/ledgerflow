/**
 * #1319 Path B in-workspace posted eliminations (`consolidation.postworldeliminations`).
 * Pure planning is proved on worked USD lines (1000.00 transfer), quarantine and idempotency; the
 * command test posts into MemoryDb, checks balanced consolidation-only journal, replay and period lock.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { runRegisteredCommand, previewCommand } from '../server/utils/commandExecutor';
import { worldPostEliminationsCommand } from '../server/commands/worldEliminations';
import {
  buildWorldEliminationPlan,
  findWorldAxis,
  worldEliminationEntryId,
  worldEliminationSourceFingerprint,
} from '../server/services/worldEliminationService';
import { isPostable } from '../lib/txFilters';
import type { ChartAccount, Transaction, Workspace } from '../types';
import { fakeRequest, MemoryDb, owner, runnerDependencies, seedWorkspace } from './helpers/commandTestUtils';

const wsId = 'ws_world_test';
const workspace = {
  id: wsId, currency: 'USD',
  dimensions: [
    { id: 'property', name: 'Property', isWorld: false },
    { id: 'world', name: 'Legal entity', isWorld: true },
  ],
} as unknown as Workspace;
const accounts = [
  { id: 'a_income', workspaceId: wsId, name: 'Sales', type: 'income' },
  { id: 'a_expense', workspaceId: wsId, name: 'Cost of sales', type: 'expense' },
  { id: 'a_cash', workspaceId: wsId, name: 'Cash', type: 'asset' },
] as unknown as ChartAccount[];

const worldTx = (id: string, over: Partial<Transaction> = {}): Transaction => ({
  id, uid: owner.uid, workspaceId: wsId, date: '2026-10-15', description: 'Sale from World A to World B',
  totalAmountCents: 100_000, currency: 'USD', status: 'completed', type: 'actual',
  lines: [
    { accountId: 'a_income', accountName: 'Sales', amountCents: -100_000, dimensions: { world: 'A' }, description: 'Revenue A' },
    { accountId: 'a_expense', accountName: 'Cost of sales', amountCents: 100_000, dimensions: { world: 'B' }, description: 'Expense B' },
  ],
  ...over,
});

const baseInput = { workspaceId: wsId, workspace, transactions: [worldTx('sale1')], accounts, asOfDate: '2026-10-31', postDate: '2026-10-31', uid: owner.uid };

test('world axis discovery requires isWorld and prefers id world', () => {
  assert.deepEqual(findWorldAxis(workspace), { id: 'world', name: 'Legal entity' });
  assert.equal(findWorldAxis({ dimensions: [{ id: 'property', isWorld: false }] }), null);
  assert.equal(findWorldAxis({ dimensions: [] }), null);
});

test('Path B plan reverses matched inter-world P&L lines into a balanced consolidation-only journal', () => {
  const plan = buildWorldEliminationPlan(baseInput);
  assert.equal(plan.worldAxisId, 'world');
  assert.equal(plan.entries.length, 1);
  assert.equal(plan.totalEliminatedCents, 100_000);
  assert.deepEqual(plan.worlds, ['A', 'B']);
  const planned = plan.entries[0];
  assert.equal(planned.entryId, worldEliminationEntryId(wsId, 'sale1', '2026-10-31'));
  assert.equal(planned.amountCents, 100_000);
  const entry = planned.entry as unknown as Transaction;
  assert.equal(entry.status, 'completed');
  assert.equal(entry.totalAmountCents, 100_000);
  assert.equal(entry.lines.reduce((s, l) => s + l.amountCents, 0), 0, 'debits equal credits');
  assert.deepEqual(entry.lines.map(l => [l.accountId, l.amountCents, l.dimensions?.world]), [
    ['a_income', 100_000, 'A'],
    ['a_expense', -100_000, 'B'],
  ]);
  assert.equal(entry.metadata?.isElimination, true);
  assert.equal(entry.metadata?.consolidationOnly, true);
  assert.equal(entry.metadata?.isPathBElimination, true);
  assert.equal(entry.metadata?.consolidationScope, 'world');
  assert.equal(entry.metadata?.worldAxisId, 'world');
  assert.deepEqual(entry.metadata?.eliminationWorlds, ['A', 'B']);
  assert.equal(entry.metadata?.sourceTxId, 'sale1');
  assert.equal(entry.metadata?.effectiveDate, '2026-10-31');
  assert.equal(isPostable(entry), false, 'consolidation-only journal stays out of ordinary books and reports');
  assert.equal(plan.skipped.length, 0);
  assert.equal(plan.quarantined.length, 0);
});

test('mismatched or one-sided inter-world P&L is quarantined, never partially posted', () => {
  const unbalanced = worldTx('sale2', {
    lines: [
      { accountId: 'a_income', amountCents: -100_000, dimensions: { world: 'A' } },
      { accountId: 'a_expense', amountCents: 80_000, dimensions: { world: 'B' } },
      { accountId: 'a_cash', amountCents: 20_000, dimensions: { world: 'B' } },
    ],
  });
  const plan = buildWorldEliminationPlan({ ...baseInput, transactions: [unbalanced] });
  assert.equal(plan.entries.length, 0);
  assert.equal(plan.quarantined.length, 1);
  assert.match(plan.quarantined[0].reason, /unbalanced_interworld_pl/);

  const onlyExpense = worldTx('sale3', {
    lines: [
      { accountId: 'a_expense', amountCents: 100_000, dimensions: { world: 'A' } },
      { accountId: 'a_cash', amountCents: -100_000, dimensions: { world: 'B' } },
    ],
  });
  const plan2 = buildWorldEliminationPlan({ ...baseInput, transactions: [onlyExpense] });
  assert.equal(plan2.entries.length, 0);
  assert.match(plan2.quarantined[0].reason, /unbalanced_interworld_pl/);
});

test('same-world and future entries are ignored; an existing active elimination is skipped not doubled', () => {
  const sameWorld = worldTx('same', {
    lines: [
      { accountId: 'a_income', amountCents: -100_000, dimensions: { world: 'A' } },
      { accountId: 'a_expense', amountCents: 100_000, dimensions: { world: 'A' } },
    ],
  });
  const future = worldTx('future', { date: '2026-11-15' });
  const plan = buildWorldEliminationPlan({ ...baseInput, transactions: [sameWorld, future] });
  assert.equal(plan.entries.length, 0);

  const first = buildWorldEliminationPlan(baseInput);
  const existing = first.entries[0].entry as unknown as Transaction;
  const second = buildWorldEliminationPlan({ ...baseInput, transactions: [worldTx('sale1'), existing] });
  assert.equal(second.entries.length, 0);
  assert.deepEqual(second.skipped, [{ sourceTxId: 'sale1', reason: 'already_posted' }]);
  assert.equal(worldEliminationSourceFingerprint(workspace, [worldTx('sale1')], accounts), worldEliminationSourceFingerprint(workspace, [worldTx('sale1')], accounts));
  assert.notEqual(worldEliminationSourceFingerprint(workspace, [worldTx('sale1')], accounts), worldEliminationSourceFingerprint(workspace, [worldTx('sale1', { totalAmountCents: 1 })], accounts));
});

test('a workspace with no world axis is refused before any planning', () => {
  assert.throws(
    () => buildWorldEliminationPlan({ ...baseInput, workspace: { ...workspace, dimensions: [{ id: 'property', isWorld: false }] } as unknown as Workspace }),
    (err: Error & { code?: string; status?: number }) => err.code === 'NO_WORLD_AXIS' && err.status === 400,
  );
});

function setupDb() {
  const db = new MemoryDb();
  seedWorkspace(db, wsId, { uid: owner.uid, members: [owner.uid], currency: 'USD', name: 'World Books', dimensions: (workspace.dimensions as unknown[]) });
  for (const a of accounts) db.seed(`chartAccounts/${a.id}`, a as unknown as Record<string, unknown>);
  db.seed('transactions/sale1', worldTx('sale1') as unknown as Record<string, unknown>);
  return db;
}

test('command posts the balanced journal, replays and refuses a closed period', async () => {
  assert.equal(worldPostEliminationsCommand.input.safeParse(worldPostEliminationsCommand.describe.example).success, true);
  const db = setupDb();
  const preview = await previewCommand(fakeRequest(owner, { asOfDate: '2026-10-31', postDate: '2026-10-31' }), {
    definition: worldPostEliminationsCommand, workspaceId: wsId, input: { asOfDate: '2026-10-31', postDate: '2026-10-31' },
  }, runnerDependencies(db));
  assert.equal(preview.ok, true, !preview.ok ? preview.message : '');
  assert.match(JSON.stringify(preview.ok ? preview.preview : {}), /consolidation-only/);

  const input = { asOfDate: '2026-10-31', postDate: '2026-10-31' };
  const run = (key?: string, body = input) => runRegisteredCommand(
    fakeRequest(owner, body, key), { definition: worldPostEliminationsCommand, workspaceId: wsId, input: body }, runnerDependencies(db),
  );
  const first = await run('world-1');
  assert.equal(first.ok, true, !first.ok ? first.message : '');
  if (!first.ok) return;
  const result = first.data as { posted: Array<{ entryId: string; amountCents: number; worlds: string[] }>; totalEliminatedCents: number };
  assert.equal(result.posted.length, 1);
  assert.equal(result.totalEliminatedCents, 100_000);
  const id = worldEliminationEntryId(wsId, 'sale1', '2026-10-31');
  const stored = db.read(`transactions/${id}`)!;
  assert.equal(stored.status, 'completed');
  assert.deepEqual((stored.lines as Array<{ amountCents: number }>).map(l => l.amountCents), [100_000, -100_000]);
  assert.equal((stored.metadata as Record<string, unknown>).consolidationOnly, true);
  assert.equal((stored.metadata as Record<string, unknown>).isPathBElimination, true);
  assert.equal(db.entries('transactions').length, 2, 'only the elimination journal was added');

  const replay = await run('world-1');
  assert.equal(replay.ok && replay.replayed, true);
  assert.equal(db.entries('transactions').length, 2);
  const fresh = await run();
  assert.equal(fresh.ok, true);
  if (fresh.ok) {
    const again = fresh.data as { posted: unknown[]; skipped: Array<{ reason: string }> };
    assert.equal(again.posted.length, 0);
    assert.equal(again.skipped[0].reason, 'already_posted');
  }

  seedWorkspace(db, wsId, { uid: owner.uid, members: [owner.uid], currency: 'USD', dimensions: (workspace.dimensions as unknown[]), lockDate: '2026-10-31' });
  db.seed('transactions/sale2', worldTx('sale2') as unknown as Record<string, unknown>);
  const locked = await run(undefined, { asOfDate: '2026-10-30', postDate: '2026-10-30' });
  assert.equal(locked.ok, false);
  if (!locked.ok) assert.equal(locked.code, 'PERIOD_LOCKED');
});
