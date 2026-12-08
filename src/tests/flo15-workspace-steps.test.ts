/** FLO-15: three ordinary workspace changes enter individually, not the security-sensitive workspace area. */
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { sandboxFixture } from './helpers/floSandbox';
import { stepCommand, stepCommandNames } from '../server/commands/sandboxStepCommands';
import { assistantToolsFor, draftableCommands } from '../server/services/assistantCatalog';
import { Firestore } from '../server/db/firestore';
import type { UserRequest } from '../server/auth/requestUser';
import { openSandbox, reviewSandbox } from '../server/commands/sandboxReview';

const admitted = ['workspace.importmap', 'workspace.modules', 'workspace.setupcomplete'];
test('only the individually reviewed workspace commands enter the sandbox', () => {
  assert.deepEqual(stepCommandNames().filter(name => name.startsWith('workspace.')), admitted);
  for (const name of ['workspace.addmember', 'workspace.updaterole', 'workspace.restorebackup', 'workspace.settings', 'workspace.openingbalances']) {
    assert.throws(() => stepCommand(name), { code: 'SANDBOX_COMMAND_UNAVAILABLE' }, name);
  }
  const workspace = { uid: 'o', members: ['o', 'b', 'v'], roles: { b: 'bookkeeper', v: 'viewer' } };
  const offered = (uid: string) => draftableCommands(workspace, { uid }).map(command => command.name);
  assert.ok(offered('b').includes('workspace.importmap'));
  assert.ok(!offered('b').includes('workspace.modules'));
  assert.equal(offered('v').length, 0);
  const ownerCommands = draftableCommands(workspace, { uid: 'o' });
  assert.ok(assistantToolsFor(ownerCommands, 'Turn off the inventory module')[0].functionDeclarations.some(tool => tool.name === 'propose_workspace_modules'));
});

const url = process.env.LF_TEST_DATABASE_URL;
describe('workspace steps use a real sandbox transaction', { skip: !url && 'LF_TEST_DATABASE_URL not set' }, () => {
  let live: Firestore;
  before(() => { live = new Firestore({ connectionString: url, max: 4 }); });
  after(() => live.terminate());

  test('another workspace, viewer and bookkeeper cannot draft owner-only workspace changes', async t => {
    const a = await sandboxFixture(live, t, { prefix: 'flo15-owner' });
    const b = await sandboxFixture(live, t, { prefix: 'flo15-other' });
    const viewer = a.id('viewer');
    const bookkeeper = a.id('bookkeeper');
    await live.doc(`workspaces/${a.workspaceId}`).update({ members: [a.owner.uid, viewer, bookkeeper], roles: { [viewer]: 'viewer', [bookkeeper]: 'bookkeeper' } });
    const intent = { kind: 'add' as const, command: 'workspace.modules', input: { modules: { inventory: false } } };
    await assert.rejects(reviewSandbox({ user: b.owner } as UserRequest, { workspaceId: a.workspaceId, sandboxId: a.sandboxId }, intent, live));
    for (const uid of [viewer, bookkeeper]) {
      await assert.rejects(reviewSandbox({ user: { uid } } as UserRequest, { workspaceId: a.workspaceId, sandboxId: a.sandboxId }, intent, live));
    }
    const bookkeeperRequest = { user: { uid: bookkeeper } } as UserRequest;
    const own = await openSandbox(bookkeeperRequest, a.workspaceId, live);
    await assert.rejects(reviewSandbox(bookkeeperRequest, { workspaceId: a.workspaceId, sandboxId: own.id }, intent, live), { code: 'ROLE_REQUIRED' });
    assert.equal((await a.change({ kind: 'review' })).steps.length, 0);
    assert.equal((await a.data(`workspaces/${a.workspaceId}`))?.modules, undefined);
  });

  test('module visibility is drafted, never live until acceptance, then audited', async t => {
    const f = await sandboxFixture(live, t, { prefix: 'flo15-modules', workspace: { modules: { inventory: true, budgets: true } } });
    const draft = await f.add('workspace.modules', { modules: { inventory: false, budgets: false } });
    const draftWorkspace = await f.data(`workspaces/${f.workspaceId}`, f.draft);
    assert.equal((draftWorkspace?.modules as Record<string, boolean>).inventory, false);
    assert.match(draft.steps[0].preview.title, /Stock off/);
    assert.match(draft.steps[0].preview.title, /Budgets off/);
    assert.equal(((await f.data(`workspaces/${f.workspaceId}`))?.modules as Record<string, boolean>).inventory, true);
    const done = await f.change({ kind: 'accept', revision: draft.revision });
    assert.equal(done.outcome, 'accepted');
    assert.deepEqual((await f.data(`workspaces/${f.workspaceId}`))?.modules, { inventory: false, budgets: false });
    const result = await live.pool.query(`select count(*)::int as n from public."auditLogs" where workspace_id=$1 and data->>'action'='MODULES_SET'`, [f.workspaceId]);
    assert.equal(result.rows[0].n, 1);
  });

  test('a revoked writer cannot accept the previously drafted module change', async t => {
    const f = await sandboxFixture(live, t, { prefix: 'flo15-revoke', workspace: { modules: { inventory: true } } });
    const draft = await f.add('workspace.modules', { modules: { inventory: false } });
    await live.doc(`workspaces/${f.workspaceId}`).update({ uid: f.id('replacement-owner'), members: [f.id('replacement-owner'), f.owner.uid], roles: { [f.owner.uid]: 'viewer' } });
    await assert.rejects(f.change({ kind: 'accept', revision: draft.revision }));
    assert.equal(((await f.data(`workspaces/${f.workspaceId}`))?.modules as Record<string, boolean>).inventory, true);
  });

  test('a CSV mapping stays in the draft, then preserves its fields on accept', async t => {
    const f = await sandboxFixture(live, t, { prefix: 'flo15-map' });
    const input = { signature: 'csv_5_1234abcd', columns: { date: 'Posted', debit: 'Debit', credit: 'Credit' }, skipRows: 1 };
    const draft = await f.add('workspace.importmap', input);
    assert.equal((await f.data(`workspaces/${f.workspaceId}`))?.importColumnMaps, undefined);
    assert.deepEqual(draft.steps[0].preview.lines, ['Skip 1 header rows', 'credit: Credit', 'date: Posted', 'debit: Debit']);
    const draftMaps = (await f.data(`workspaces/${f.workspaceId}`, f.draft))?.importColumnMaps as Record<string, { columns: unknown; skipRows: number }>;
    assert.deepEqual(draftMaps[input.signature].columns, input.columns);
    const done = await f.change({ kind: 'accept', revision: draft.revision });
    assert.equal(done.outcome, 'accepted');
    const maps = (await f.data(`workspaces/${f.workspaceId}`))?.importColumnMaps as Record<string, { columns: unknown; skipRows: number }>;
    assert.deepEqual([maps[input.signature].columns, maps[input.signature].skipRows], [input.columns, 1]);
  });

  test('finishing zero-balance setup requires acceptance and changes no entries', async t => {
    const f = await sandboxFixture(live, t, { prefix: 'flo15-setup' });
    const draft = await f.add('workspace.setupcomplete', {});
    assert.ok((await f.data(`workspaces/${f.workspaceId}`, f.draft))?.setupCompletedAt);
    assert.equal((await f.data(`workspaces/${f.workspaceId}`))?.setupCompletedAt, undefined);
    assert.equal(await f.count('transactions'), 0);
    const done = await f.change({ kind: 'accept', revision: draft.revision });
    assert.equal(done.outcome, 'accepted');
    assert.ok((await f.data(`workspaces/${f.workspaceId}`))?.setupCompletedAt);
    assert.equal(await f.count('transactions'), 0);
  });
});
