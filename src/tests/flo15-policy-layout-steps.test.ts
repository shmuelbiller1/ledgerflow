import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import type { RequestUser, UserRequest } from '../server/auth/requestUser';
import { openSandbox, reviewSandbox, undoSandboxStep } from '../server/commands/sandboxReview';
import { safeSandboxInverse, stepCommand, stepRisk } from '../server/commands/sandboxStepCommands';
import { Firestore } from '../server/db/firestore';
import { assistantToolsFor, draftableCommands } from '../server/services/assistantCatalog';
import { BudgetBlocked, enforceBudgetControl, type BudgetWarning } from '../server/services/budgetGuard';
import { sandboxFixture } from './helpers/floSandbox';

const url = process.env.LF_TEST_DATABASE_URL;
test('only the reviewed restore and budget policy commands are high-risk additions', () => {
  for (const name of ['workspace.restoremaps', 'workspace.budgetcontrol']) {
    assert.equal(stepCommand(name).name, name);
    assert.equal(stepRisk(name), 'high');
  }
  for (const name of ['workspace.restoremaps', 'period.relock', 'journal.intercompany', 'record.delete', 'workspace.modules', 'stages.define', 'stages.move', 'time.rates']) assert.equal(safeSandboxInverse(name), false, name);
  assert.equal(safeSandboxInverse('tasks.remove'), true);
  for (const name of ['workspace.restorebackup', 'workspace.standardcosting', 'workspace.retention'])
    assert.throws(() => stepCommand(name), { code: 'SANDBOX_COMMAND_UNAVAILABLE' });
  const workspace = { uid: 'o', members: ['o', 'a', 'b'], roles: { a: 'accountant', b: 'bookkeeper' } };
  assert.ok(draftableCommands(workspace, { uid: 'o' }).some(command => command.name === 'workspace.budgetcontrol'));
  const tools = assistantToolsFor(draftableCommands(workspace, { uid: 'o' }), 'Change the budget control')[0].functionDeclarations;
  assert.ok(tools.some(tool => tool.name === 'propose_workspace_budgetcontrol' && /High risk/.test(tool.description)));
  const restoreTools = assistantToolsFor(draftableCommands(workspace, { uid: 'o' }), 'Restore saved bank layouts')[0].functionDeclarations;
  assert.ok(restoreTools.some(tool => tool.name === 'propose_workspace_restoremaps' && /High risk/.test(tool.description)));
  assert.ok(!draftableCommands(workspace, { uid: 'a' }).some(command => command.name === 'workspace.budgetcontrol'));
  assert.ok(draftableCommands(workspace, { uid: 'b' }).some(command => command.name === 'workspace.restoremaps'));
});

describe('FLO-15 budget policy and layout restore against PostgreSQL', { skip: !url && 'LF_TEST_DATABASE_URL not set' }, () => {
  let live: Firestore;
  before(() => { live = new Firestore({ connectionString: url, max: 4 }); });
  after(() => live.terminate());

  test('layout changes cannot undo by restoring an old full snapshot without fresh review', async t => {
    const f = await sandboxFixture(live, t, { prefix: 'flo15-layout-undo' });
    const scope = { workspaceId: f.workspaceId, sandboxId: f.sandboxId };
    const signature = 'csv_2_12345678';
    const draft = await f.add('workspace.importmap', { signature, columns: { date: 'Date' }, skipRows: 0 });
    const accepted = await f.change({ kind: 'accept', revision: draft.revision });
    const step = accepted.steps[0];
    assert.equal(step.inverse, null, 'new steps must not offer stale full-snapshot undo');
    const later = { ...((await f.data(`workspaces/${f.workspaceId}`))?.importColumnMaps as Record<string, unknown>), csv_2_87654321: { columns: { date: 'Later' }, skipRows: 0 } };
    await live.doc(`workspaces/${f.workspaceId}`).update({ importColumnMaps: later });
    await assert.rejects(undoSandboxStep({ user: f.owner } as UserRequest, scope, step.id, live), { code: 'SANDBOX_NO_INVERSE' });
    assert.deepEqual((await f.data(`workspaces/${f.workspaceId}`))?.importColumnMaps, later);

    // A previously accepted step can still have an inverse from before this protection.
    await live.pool.query(`update sandbox."sandboxSteps" set inverse=$3::jsonb where sandbox_id=$1 and id=$2`, [f.sandboxId, step.id, JSON.stringify({ command: 'workspace.restoremaps', input: { maps: {} } })]);
    await assert.rejects(undoSandboxStep({ user: f.confirmed } as UserRequest, scope, step.id, live), { code: 'SANDBOX_NO_INVERSE' });
    assert.deepEqual((await f.data(`workspaces/${f.workspaceId}`))?.importColumnMaps, later);
    await live.pool.query(`update sandbox."sandboxSteps" set inverse=$3::jsonb where sandbox_id=$1 and id=$2`, [f.sandboxId, step.id, JSON.stringify({ command: 'period.relock', input: {} })]);
    await assert.rejects(undoSandboxStep({ user: f.confirmed } as UserRequest, scope, step.id, live), { code: 'SANDBOX_NO_INVERSE' });
    assert.equal((await f.change({ kind: 'review' })).steps[0].state, 'accepted');
  });

  test('budget enforcement can only be weakened after explicit, individual two-step confirmation', async t => {
    const f = await sandboxFixture(live, t, { prefix: 'flo15-budget-policy', workspace: { budgetControl: 'block' } });
    const draft = await f.add('workspace.budgetcontrol', { budgetControl: 'off' });
    const step = draft.steps[0];
    assert.deepEqual(step.preview.lines, [
      'Budget control: block (block over-budget posting) → off (no budget checks or warnings)',
      'Applies to future posting checks, not existing entries; concurrent postings may still pass a block.',
    ]);
    assert.equal((await f.data(`workspaces/${f.workspaceId}`))?.budgetControl, 'block');
    assert.equal((await f.data(`workspaces/${f.workspaceId}`, f.draft))?.budgetControl, 'off');
    const choice = { kind: 'accept', revision: draft.revision, stepIds: [step.id] } as const;
    await assert.rejects(f.change(choice), { code: 'SANDBOX_HIGH_RISK_CONFIRM' });
    await assert.rejects(f.change({ ...choice, confirmHighRisk: step.id }), { code: 'TWO_STEP_REQUIRED' });
    assert.equal((await f.data(`workspaces/${f.workspaceId}`))?.budgetControl, 'block');
    assert.equal((await f.change({ ...choice, confirmHighRisk: step.id }, f.confirmed)).outcome, 'accepted');
    const committed = await f.data(`workspaces/${f.workspaceId}`);
    assert.equal(committed?.budgetControl, 'off');
    // The change actually affects enforcement of an over-budget warning: block rejects it,
    // warn returns it, and the accepted off policy suppresses it.
    const warning: BudgetWarning = { budgetId: 'b', accountId: 'a', accountName: 'Rent', startDate: '2026-01-01', endDate: '2026-01-31', budgetCents: 10000, actualCents: 9000, thisCents: 2000, totalCents: 11000, overCents: 1000, message: 'Over budget' };
    assert.throws(() => enforceBudgetControl({ budgetControl: 'block' }, [warning]), BudgetBlocked);
    assert.deepEqual(enforceBudgetControl({ budgetControl: 'warn' }, [warning]), [warning]);
    assert.deepEqual(enforceBudgetControl(committed, [warning]), []);
    const audits = await live.pool.query(`select data from public."auditLogs" where workspace_id=$1 and data->>'action'='BUDGET_CONTROL_CHANGED'`, [f.workspaceId]);
    assert.equal(audits.rows.length, 1);
    assert.match(JSON.stringify(audits.rows[0]), /block/);
    assert.match(JSON.stringify(audits.rows[0]), /off/);
  });

  test('the next policy step reads the prior staged mode and live changes require re-review', async t => {
    const f = await sandboxFixture(live, t, { prefix: 'flo15-budget-recheck', workspace: { budgetControl: 'warn' } });
    await f.add('workspace.budgetcontrol', { budgetControl: 'block' });
    const draft = await f.add('workspace.budgetcontrol', { budgetControl: 'off' });
    assert.match(draft.steps[0].preview.lines[0], /^Budget control: warn/);
    assert.match(draft.steps[1].preview.lines[0], /^Budget control: block/);
    await live.doc(`workspaces/${f.workspaceId}`).update({ budgetControl: 'off' });
    const step = draft.steps[0];
    const changed = await f.change({ kind: 'accept', revision: draft.revision, stepIds: [step.id], confirmHighRisk: step.id }, f.confirmed);
    assert.equal(changed.outcome, 'review-changed');
    assert.match(changed.steps[0].preview.lines[0], /^Budget control: off/);
    assert.equal((await f.data(`workspaces/${f.workspaceId}`))?.budgetControl, 'off');
  });

  test('budget policy refuses nonowners and cross-workspace access', async t => {
    const a = await sandboxFixture(live, t, { prefix: 'flo15-budget-a' });
    const b = await sandboxFixture(live, t, { prefix: 'flo15-budget-b' });
    const accountant = a.id('accountant');
    await live.doc(`workspaces/${a.workspaceId}`).update({ members: [a.owner.uid, accountant], roles: { [accountant]: 'accountant' } });
    const intent = { kind: 'add', command: 'workspace.budgetcontrol', input: { budgetControl: 'off' } } as const;
    await assert.rejects(reviewSandbox({ user: b.owner } as UserRequest, { workspaceId: a.workspaceId, sandboxId: a.sandboxId }, intent, live));
    const req = { user: { uid: accountant } } as UserRequest;
    const draft = await openSandbox(req, a.workspaceId, live);
    await assert.rejects(reviewSandbox(req, { workspaceId: a.workspaceId, sandboxId: draft.id }, intent, live), { code: 'ROLE_REQUIRED' });
  });

  test('revoking the owner before acceptance and a mixed high-risk selection cannot change policy', async t => {
    const f = await sandboxFixture(live, t, { prefix: 'flo15-budget-revoke', workspace: { budgetControl: 'block' } });
    await f.add('workspace.budgetcontrol', { budgetControl: 'off' });
    const draft = await f.add('workspace.restoremaps', { maps: {} });
    const [budget, restore] = draft.steps;
    await assert.rejects(f.change({ kind: 'accept', revision: draft.revision, stepIds: [budget.id, restore.id], confirmHighRisk: budget.id }, f.confirmed), { code: 'SANDBOX_HIGH_RISK_ALONE' });
    await live.doc(`workspaces/${f.workspaceId}`).update({ uid: f.id('new-owner'), members: [f.id('new-owner'), f.owner.uid], roles: { [f.owner.uid]: 'accountant' } });
    const revoked = await f.change({ kind: 'accept', revision: draft.revision, stepIds: [budget.id], confirmHighRisk: budget.id }, f.confirmed);
    assert.equal(revoked.outcome, 'review-changed');
    assert.equal(revoked.steps[0].state, 'failed');
    assert.equal((await f.data(`workspaces/${f.workspaceId}`))?.budgetControl, 'block');
  });

  test('legacy or malformed stored layouts cannot be silently erased by a restore', async t => {
    const malformed = [
      { csv_2_00000001: { columns: { date: 'Date' }, skipRows: 0, unknown: 'undisclosed data' } },
      { csv_2_00000001: { columns: { secret: 'extra column' }, skipRows: 0 } },
      { unrecognized_signature: { columns: { date: 'Date' }, skipRows: 0 } },
      null,
    ];
    for (const maps of malformed) {
      const f = await sandboxFixture(live, t, { prefix: 'flo15-restore-legacy', workspace: { importColumnMaps: maps } });
      await assert.rejects(f.add('workspace.restoremaps', { maps: {} }), { code: 'SANDBOX_COMMAND_UNAVAILABLE' });
      assert.deepEqual((await f.data(`workspaces/${f.workspaceId}`))?.importColumnMaps, maps);
      assert.equal((await f.change({ kind: 'review' })).steps.length, 0);
    }
  });

  test('all 50 deleted layouts are individually disclosed and oversized restores are rejected', async t => {
    const maps = Object.fromEntries(Array.from({ length: 50 }, (_, i) => [`csv_2_${i.toString(16).padStart(8, '0')}`, { columns: { date: `Date ${i}` }, skipRows: 0 }]));
    const f = await sandboxFixture(live, t, { prefix: 'flo15-restore-cap', workspace: { importColumnMaps: maps } });
    const tooMany = { ...maps, csv_2_ffffffff: { columns: {}, skipRows: 0 } };
    await assert.rejects(f.add('workspace.restoremaps', { maps: tooMany }));
    const draft = await f.add('workspace.restoremaps', { maps: {} });
    const removed = draft.steps[0].preview.lines.filter(line => line.startsWith('Remove csv_'));
    assert.equal(removed.length, 50);
    for (const key of Object.keys(maps)) assert.ok(removed.some(line => line.startsWith(`Remove ${key}:`)));
    assert.deepEqual((await f.data(`workspaces/${f.workspaceId}`))?.importColumnMaps, maps);
  });

  test('layout restore discloses additions, removals and replacements before a two-step acceptance', async t => {
    const oldMaps = {
      csv_2_00000001: { columns: { date: 'Old date' }, skipRows: 2, savedAt: '2020-01-01' },
      csv_2_00000002: { columns: { debit: 'Old debit' }, skipRows: 0, savedAt: '2020-01-02' },
    };
    const maps = {
      csv_2_00000001: { columns: { date: 'New date' }, skipRows: 1, savedAt: '2021-01-01' },
      csv_2_00000003: { columns: { credit: 'Credit' }, skipRows: 0 },
    };
    const f = await sandboxFixture(live, t, { prefix: 'flo15-restore', workspace: { importColumnMaps: oldMaps } });
    const draft = await f.add('workspace.restoremaps', { maps });
    const step = draft.steps[0];
    assert.deepEqual(step.preview.lines, [
      'This replaces the complete saved-layout set; omitted layouts are removed.',
      'Change csv_2_00000001: before skip 2 rows; date: Old date; saved at 2020-01-01; after skip 1 rows; date: New date; saved at 2021-01-01',
      'Remove csv_2_00000002: skip 0 rows; debit: Old debit; saved at 2020-01-02',
      'Add csv_2_00000003: skip 0 rows; credit: Credit; saved at (not recorded)',
    ]);
    assert.deepEqual((await f.data(`workspaces/${f.workspaceId}`))?.importColumnMaps, oldMaps);
    const choice = { kind: 'accept', revision: draft.revision, stepIds: [step.id] } as const;
    await assert.rejects(f.change(choice), { code: 'SANDBOX_HIGH_RISK_CONFIRM' });
    await assert.rejects(f.change({ ...choice, confirmHighRisk: step.id }), { code: 'TWO_STEP_REQUIRED' });
    assert.equal((await f.change({ ...choice, confirmHighRisk: step.id }, f.confirmed)).outcome, 'accepted');
    assert.deepEqual((await f.data(`workspaces/${f.workspaceId}`))?.importColumnMaps, maps);
  });

  test('a bookkeeper can review the workspace layout restore; a viewer and another workspace cannot', async t => {
    const a = await sandboxFixture(live, t, { prefix: 'flo15-layout-a', workspace: { importColumnMaps: { csv_2_00000001: { columns: { date: 'Date' }, skipRows: 0 } } } });
    const b = await sandboxFixture(live, t, { prefix: 'flo15-layout-b' });
    const bookkeeper = a.id('bookkeeper');
    const viewer = a.id('viewer');
    await live.doc(`workspaces/${a.workspaceId}`).update({ members: [a.owner.uid, bookkeeper, viewer], roles: { [bookkeeper]: 'bookkeeper', [viewer]: 'viewer' } });
    const intent = { kind: 'add', command: 'workspace.restoremaps', input: { maps: {} } } as const;
    await assert.rejects(reviewSandbox({ user: b.owner } as UserRequest, { workspaceId: a.workspaceId, sandboxId: a.sandboxId }, intent, live));
    await assert.rejects(openSandbox({ user: { uid: viewer } } as UserRequest, a.workspaceId, live), { code: 'ROLE_REQUIRED' });
    const actor: RequestUser = { uid: bookkeeper, aal: 'aal2' };
    const req = { user: actor } as UserRequest;
    const box = await openSandbox(req, a.workspaceId, live);
    const scope = { workspaceId: a.workspaceId, sandboxId: box.id };
    const draft = await reviewSandbox(req, scope, intent, live);
    assert.ok(draft.steps[0].preview.lines.some(line => line.startsWith('Remove csv_2_00000001:')));
    assert.deepEqual((await a.data(`workspaces/${a.workspaceId}`))?.importColumnMaps, { csv_2_00000001: { columns: { date: 'Date' }, skipRows: 0 } });
    const step = draft.steps[0];
    const accepted = await reviewSandbox(req, scope, { kind: 'accept', revision: draft.revision, stepIds: [step.id], confirmHighRisk: step.id }, live);
    assert.equal(accepted.outcome, 'accepted');
    assert.deepEqual((await a.data(`workspaces/${a.workspaceId}`))?.importColumnMaps, {});
    assert.equal((await b.data(`workspaces/${b.workspaceId}`))?.importColumnMaps, undefined);
  });

  test('an empty snapshot discloses all losses and a newly saved layout forces re-review', async t => {
    const initial = { csv_2_00000001: { columns: { date: 'Date' }, skipRows: 0 } };
    const f = await sandboxFixture(live, t, { prefix: 'flo15-restore-stale', workspace: { importColumnMaps: initial } });
    const draft = await f.add('workspace.restoremaps', { maps: {} });
    assert.ok(draft.steps[0].preview.lines.some(line => line.startsWith('Remove csv_2_00000001:')));
    const liveMaps = { ...initial, csv_2_00000002: { columns: { debit: 'Debit' }, skipRows: 1 } };
    await live.doc(`workspaces/${f.workspaceId}`).update({ importColumnMaps: liveMaps });
    const step = draft.steps[0];
    const changed = await f.change({ kind: 'accept', revision: draft.revision, stepIds: [step.id], confirmHighRisk: step.id }, f.confirmed);
    assert.equal(changed.outcome, 'review-changed');
    assert.ok(changed.steps[0].preview.lines.some(line => line.startsWith('Remove csv_2_00000002:')));
    assert.deepEqual((await f.data(`workspaces/${f.workspaceId}`))?.importColumnMaps, liveMaps);
  });
});
