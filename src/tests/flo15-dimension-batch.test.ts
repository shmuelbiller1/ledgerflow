import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import type { UserRequest } from '../server/auth/requestUser';
import { openSandbox, reviewSandbox } from '../server/commands/sandboxReview';
import { stepCommand } from '../server/commands/sandboxStepCommands';
import { Firestore } from '../server/db/firestore';
import { draftableCommands } from '../server/services/assistantCatalog';
import { sandboxFixture } from './helpers/floSandbox';

const url = process.env.LF_TEST_DATABASE_URL;
test('only append-only axes and create-only label batches are offered, not migrations', () => {
  for (const name of ['workspace.dimensionaxes', 'workspace.dimensionnodes']) assert.equal(stepCommand(name).name, name);
  for (const name of ['workspace.dimensionnodesmigrate', 'dimensions.migrate']) assert.throws(() => stepCommand(name), { code: 'SANDBOX_COMMAND_UNAVAILABLE' });
  const commands = draftableCommands({ uid: 'o', members: ['o'] }, { uid: 'o' });
  const batch = commands.find(command => command.name === 'workspace.dimensionnodes')!;
  assert.equal(batch.input.safeParse({ nodes: [{ id: 'a', dimensionId: 'property', description: 'A' }] }).success, true);
  assert.equal(batch.input.safeParse({ nodes: [{ id: 'a', dimensionId: 'property', description: 'A', status: 'archived' }] }).success, false);
  assert.equal(batch.input.safeParse({ nodes: [{ id: 'a', dimensionId: 'property', description: 'A', consignment: null }] }).success, false);
});

describe('FLO-15 append-only dimension batches on PostgreSQL', { skip: !url && 'LF_TEST_DATABASE_URL not set' }, () => {
  let live: Firestore;
  before(() => { live = new Firestore({ connectionString: url, max: 4 }); });
  after(() => live.terminate());

  test('append informational axes, then create several labels on them without writing live until acceptance', async t => {
    const old = [{ id: 'property', name: 'Property', role: 'attributed' }];
    const axes = [...old, { role: 'informational', label: 'Area', name: 'Region', id: 'region' }];
    const f = await sandboxFixture(live, t, { prefix: 'flo15-axis-batch', tables: ['dimensionNodes'], workspace: { dimensions: old } });
    const a = await f.add('workspace.dimensionaxes', { dimensions: axes });
    assert.deepEqual(a.steps[0].preview.lines, ['Keep 1 existing label axes unchanged.', 'Existing entries or tags with these axis IDs may appear in reports; entries are not rewritten.', 'Add informational label: {"id":"region","name":"Region","label":"Area","role":"informational"}']);
    assert.deepEqual((await f.data(`workspaces/${f.workspaceId}`))?.dimensions, old);
    const nodes = [{ id: 'north', dimensionId: 'region', description: 'North', aliases: ['N'] }, { id: 'south', dimensionId: 'region', description: 'South' }];
    const draft = await f.add('workspace.dimensionnodes', { nodes });
    assert.deepEqual(draft.steps[1].preview.lines, ['Existing entries with matching codes, descriptions or aliases may display differently in reports; entries are not rewritten.', 'Create active value: {"axis":"region","code":"north","description":"North","parent":null,"aliases":["N"],"status":"(default active)"}', 'Create active value: {"axis":"region","code":"south","description":"South","parent":null,"aliases":[],"status":"(default active)"}']);
    assert.equal(await f.data(`dimensionNodes/${f.workspaceId}_region_north`), undefined);
    assert.equal((await f.data(`dimensionNodes/${f.workspaceId}_region_north`, f.draft))?.description, 'North');
    assert.equal((await f.change({ kind: 'accept', revision: draft.revision })).outcome, 'accepted');
    assert.deepEqual((await f.data(`workspaces/${f.workspaceId}`))?.dimensions, axes);
    for (const node of nodes) assert.equal((await f.data(`dimensionNodes/${f.workspaceId}_${node.dimensionId}_${node.id}`))?.description, node.description);
    const audits = await live.pool.query(`select data->>'action' as action from public."auditLogs" where workspace_id=$1 and data->>'action' in ('DIMENSION_AXES_SAVED', 'DIMENSION_NODES_SAVED')`, [f.workspaceId]);
    assert.deepEqual(audits.rows.map(row => row.action).sort(), ['DIMENSION_AXES_SAVED', 'DIMENSION_NODES_SAVED']);
  });

  test('batch review escapes separators and preserves ambiguous alias boundaries', async t => {
    const f = await sandboxFixture(live, t, { prefix: 'flo15-batch-preview', tables: ['dimensionNodes'], workspace: { dimensions: [{ id: 'property', name: 'Property' }] } });
    const node = { dimensionId: 'property', id: 'north:west', description: 'Building; parent: forged\nSecond line', aliases: ['A, B', 'C'], status: 'active' };
    const draft = await f.add('workspace.dimensionnodes', { nodes: [node] });
    assert.deepEqual(draft.steps[0].preview.lines, ['Existing entries with matching codes, descriptions or aliases may display differently in reports; entries are not rewritten.', `Create active value: ${JSON.stringify({ axis: node.dimensionId, code: node.id, description: node.description, parent: null, aliases: node.aliases, status: node.status })}`]);
    assert.equal((await f.change({ kind: 'accept', revision: draft.revision })).outcome, 'accepted');
    assert.deepEqual((await f.data(`dimensionNodes/${f.workspaceId}_property_north:west`))?.aliases, node.aliases);
  });

  test('axis replacement, removal, reordering, policy or duplicate axis is refused atomically', async t => {
    const old = [{ id: 'property', name: 'Property', role: 'attributed' }, { id: 'class', name: 'Class' }];
    const f = await sandboxFixture(live, t, { prefix: 'flo15-axis-refuse', workspace: { dimensions: old } });
    for (const dimensions of [
      [old[0]], [...old].reverse(), [{ ...old[0], name: 'Renamed' }, old[1], { id: 'r', name: 'Region' }],
      [...old, { id: 'property', name: 'Duplicate' }], [...old, { id: 'PROPERTY', name: 'Duplicate' }], [...old, { id: 'location', name: 'Location' }], [...old, { id: 'r', name: 'Region', role: 'self-balancing' }],
      [...old, { id: 'r', name: 'Region', requiredOn: { accountIds: [], since: '2026-01-01', refuse: true } }],
      [...old, ...Array.from({ length: 11 }, (_, i) => ({ id: `new${i}`, name: `New ${i}` }))],
    ]) await assert.rejects(f.add('workspace.dimensionaxes', { dimensions }));
    assert.deepEqual((await f.data(`workspaces/${f.workspaceId}`))?.dimensions, old);
    assert.equal((await f.change({ kind: 'review' })).steps.length, 0);
  });

  test('missing stored axes are refused rather than silently replacing UI defaults', async t => {
    const f = await sandboxFixture(live, t, { prefix: 'flo15-axis-default' });
    await assert.rejects(f.add('workspace.dimensionaxes', { dimensions: [{ id: 'region', name: 'Region' }] }), { code: 'SANDBOX_COMMAND_UNAVAILABLE' });
    assert.equal((await f.data(`workspaces/${f.workspaceId}`))?.dimensions, undefined);
  });

  test('an axis changed elsewhere forces re-review without writing stale replacement', async t => {
    const old = [{ id: 'property', name: 'Property' }];
    const f = await sandboxFixture(live, t, { prefix: 'flo15-axis-stale', workspace: { dimensions: old } });
    const draft = await f.add('workspace.dimensionaxes', { dimensions: [...old, { id: 'r', name: 'Region' }] });
    const updated = [{ id: 'property', name: 'Changed' }];
    await live.doc(`workspaces/${f.workspaceId}`).update({ dimensions: updated });
    const changed = await f.change({ kind: 'accept', revision: draft.revision });
    assert.equal(changed.outcome, 'review-changed');
    assert.equal(changed.steps[0].state, 'failed');
    assert.deepEqual((await f.data(`workspaces/${f.workspaceId}`))?.dimensions, updated);
  });

  test('batch refuses existing, duplicate, colliding, archived, consignment and unknown-axis values without partial writes', async t => {
    const f = await sandboxFixture(live, t, { prefix: 'flo15-batch-refuse', tables: ['dimensionNodes'], workspace: { dimensions: [{ id: 'property', name: 'Property' }, { id: 'a_b', name: 'AB' }, { id: 'a', name: 'A' }] } });
    const node = { dimensionId: 'property', id: 'new', description: 'New' };
    await live.doc(`dimensionNodes/${f.workspaceId}_property_old`).create({ workspaceId: f.workspaceId, dimensionId: 'property', id: 'old', description: 'Old', status: 'active' });
    for (const nodes of [
      [node, { ...node, id: 'old' }], [node, node], [{ id: 'c', dimensionId: 'a_b', description: 'C' }, { id: 'b_c', dimensionId: 'a', description: 'BC' }],
      [node, { ...node, id: 'archived', status: 'archived' }], [node, { ...node, id: 'x', dimensionId: 'missing' }],
      [node, { ...node, id: 'x', consignment: { kind: 'at-customer', customerId: 'x' } }], [node, { ...node, id: 'x', parentId: 'missing' }],
      Array.from({ length: 51 }, (_, i) => ({ ...node, id: `n${i}` })),
    ]) await assert.rejects(f.add('workspace.dimensionnodes', { nodes }));
    assert.equal(await f.data(`dimensionNodes/${f.workspaceId}_property_new`), undefined);
    assert.equal((await f.data(`dimensionNodes/${f.workspaceId}_property_old`))?.description, 'Old');
    assert.equal((await f.change({ kind: 'review' })).steps.length, 0);
  });

  test('all 50 values are individually visible and accepted as one atomic batch', async t => {
    const f = await sandboxFixture(live, t, { prefix: 'flo15-batch-fifty', tables: ['dimensionNodes'], workspace: { dimensions: [{ id: 'property', name: 'Property' }] } });
    const nodes = Array.from({ length: 50 }, (_, i) => ({ id: `n${i}`, dimensionId: 'property', description: `Property ${i}` }));
    const draft = await f.add('workspace.dimensionnodes', { nodes });
    assert.equal(draft.steps[0].preview.lines.length, 51);
    for (const node of nodes) assert.ok(draft.steps[0].preview.lines.some(line => line.includes(`"code":"${node.id}","description":"${node.description}"`)));
    assert.equal(await f.count('dimensionNodes'), 0);
    assert.equal((await f.change({ kind: 'accept', revision: draft.revision })).outcome, 'accepted');
    assert.equal(await f.count('dimensionNodes'), 50);
  });

  test('a code created in the live books after review prevents the entire batch from accepting', async t => {
    const f = await sandboxFixture(live, t, { prefix: 'flo15-batch-race', tables: ['dimensionNodes'], workspace: { dimensions: [{ id: 'property', name: 'Property' }] } });
    const nodes = [{ id: 'first', dimensionId: 'property', description: 'First' }, { id: 'second', dimensionId: 'property', description: 'Second' }];
    const draft = await f.add('workspace.dimensionnodes', { nodes });
    await live.doc(`dimensionNodes/${f.workspaceId}_property_second`).create({ workspaceId: f.workspaceId, dimensionId: 'property', id: 'second', description: 'Created elsewhere', status: 'active' });
    const changed = await f.change({ kind: 'accept', revision: draft.revision });
    assert.equal(changed.outcome, 'review-changed');
    assert.equal(changed.steps[0].state, 'failed');
    assert.equal(await f.data(`dimensionNodes/${f.workspaceId}_property_first`), undefined);
    assert.equal((await f.data(`dimensionNodes/${f.workspaceId}_property_second`))?.description, 'Created elsewhere');
  });

  test('a new live collision or archived parent invalidates the reviewed batch', async t => {
    const f = await sandboxFixture(live, t, { prefix: 'flo15-batch-stale', tables: ['dimensionNodes'], workspace: { dimensions: [{ id: 'property', name: 'Property' }] } });
    const parent = `dimensionNodes/${f.workspaceId}_property_parent`;
    await live.doc(parent).create({ workspaceId: f.workspaceId, dimensionId: 'property', id: 'parent', description: 'Parent', status: 'active' });
    const draft = await f.add('workspace.dimensionnodes', { nodes: [{ id: 'new', dimensionId: 'property', description: 'New', parentId: 'parent' }] });
    await live.doc(parent).update({ status: 'archived' });
    const changed = await f.change({ kind: 'accept', revision: draft.revision });
    assert.equal(changed.outcome, 'review-changed');
    assert.equal(changed.steps[0].state, 'failed');
    assert.equal(await f.data(`dimensionNodes/${f.workspaceId}_property_new`), undefined);
  });

  test('bookkeepers may create new values on an existing axis and acceptance is workspace-scoped', async t => {
    const f = await sandboxFixture(live, t, { prefix: 'flo15-batch-bookkeeper', tables: ['dimensionNodes'], workspace: { dimensions: [{ id: 'property', name: 'Property' }] } });
    const bookkeeper = f.id('bookkeeper');
    await live.doc(`workspaces/${f.workspaceId}`).update({ members: [f.owner.uid, bookkeeper], roles: { [bookkeeper]: 'bookkeeper' } });
    const req = { user: { uid: bookkeeper } } as UserRequest;
    const box = await openSandbox(req, f.workspaceId, live);
    const scope = { workspaceId: f.workspaceId, sandboxId: box.id };
    const draft = await reviewSandbox(req, scope, { kind: 'add', command: 'workspace.dimensionnodes', input: { nodes: [{ id: 'x', dimensionId: 'property', description: 'X' }] } }, live);
    assert.equal(await f.data(`dimensionNodes/${f.workspaceId}_property_x`), undefined);
    assert.equal((await reviewSandbox(req, scope, { kind: 'accept', revision: draft.revision }, live)).outcome, 'accepted');
    assert.equal((await f.data(`dimensionNodes/${f.workspaceId}_property_x`))?.description, 'X');
  });

  test('viewer, bookkeeper axis edits and cross-workspace access are denied', async t => {
    const a = await sandboxFixture(live, t, { prefix: 'flo15-axis-auth' });
    const b = await sandboxFixture(live, t, { prefix: 'flo15-axis-other' });
    const bookkeeper = a.id('bookkeeper');
    const viewer = a.id('viewer');
    await live.doc(`workspaces/${a.workspaceId}`).update({ members: [a.owner.uid, bookkeeper, viewer], roles: { [bookkeeper]: 'bookkeeper', [viewer]: 'viewer' } });
    await assert.rejects(openSandbox({ user: { uid: viewer } } as UserRequest, a.workspaceId, live), { code: 'ROLE_REQUIRED' });
    const intent = { kind: 'add', command: 'workspace.dimensionaxes', input: { dimensions: [{ id: 'property', name: 'Property' }] } } as const;
    await assert.rejects(reviewSandbox({ user: b.owner } as UserRequest, { workspaceId: a.workspaceId, sandboxId: a.sandboxId }, intent, live));
    const req = { user: { uid: bookkeeper } } as UserRequest;
    const draft = await openSandbox(req, a.workspaceId, live);
    await assert.rejects(reviewSandbox(req, { workspaceId: a.workspaceId, sandboxId: draft.id }, intent, live), { code: 'ROLE_REQUIRED' });
  });
});
