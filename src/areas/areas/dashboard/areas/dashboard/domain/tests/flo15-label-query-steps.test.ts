/** FLO-15: individually admitted label creation and closing a question, with narrow sandbox constraints. */
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import type { UserRequest } from '../server/auth/requestUser';
import { Firestore } from '../server/db/firestore';
import { openSandbox, reviewSandbox } from '../server/commands/sandboxReview';
import { stepCommand } from '../server/commands/sandboxStepCommands';
import { assistantToolsFor, draftableCommands } from '../server/services/assistantCatalog';
import { sandboxFixture } from './helpers/floSandbox';

test('only individually named reviewed variants enter; broad dimension operations stay out', () => {
  for (const name of ['query.ask', 'query.reply', 'query.close', 'workspace.dimensionaxes', 'workspace.dimensionnode', 'workspace.dimensionnodes']) assert.equal(stepCommand(name).name, name);
  for (const name of ['workspace.dimensionnodesmigrate', 'dimensions.migrate']) {
    assert.throws(() => stepCommand(name), { code: 'SANDBOX_COMMAND_UNAVAILABLE' }, name);
  }
  const commands = draftableCommands({ uid: 'owner', members: ['owner'] }, { uid: 'owner' });
  assert.ok(assistantToolsFor(commands, 'Close the question about this entry')[0].functionDeclarations.some(tool => tool.name === 'propose_query_close'));
  const label = assistantToolsFor(commands, 'Create a dimension label value')[0].functionDeclarations.find(tool => tool.name === 'propose_workspace_dimensionnode');
  assert.ok(label);
  assert.match(label.description, /new active label/);
  assert.match(label.description, /createOnly/);
  const safeSettings = commands.find(command => command.name === 'workspace.settings')!;
  assert.equal(safeSettings.input.safeParse({ name: 'Name', invoiceApproval: {} }).success, false);
  assert.equal(safeSettings.input.safeParse({ reportNotes: { pl: null } }).success, false);
  assert.equal(safeSettings.input.safeParse({ name: 'Name', paymentTermDays: [30, 45] }).success, true);
  assert.equal(safeSettings.input.safeParse({ name: 'Name', paymentTermDays: 30 }).success, false);
  assert.equal(safeSettings.input.safeParse({ moneyDisplay: { locale: 'he-IL', negativeStyle: 'accounting' } }).success, true);
  assert.equal(safeSettings.input.safeParse({ moneyDisplay: { locale: 'he-IL' } }).success, false);
  assert.equal(safeSettings.input.safeParse({ moneyDisplay: { locale: 'invalid_locale', negativeStyle: 'minus' } }).success, false);
  assert.equal(safeSettings.input.safeParse({ moneyDisplay: { locale: 'en-US', negativeStyle: 'minus', extra: true } }).success, false);
  const safeNode = commands.find(command => command.name === 'workspace.dimensionnode')!;
  assert.equal(safeNode.input.safeParse({ node: { id: 'x', dimensionId: 'property', description: 'X' } }).success, false);
  assert.equal(safeNode.input.safeParse({ createOnly: true, node: { id: 'x', dimensionId: 'property', description: 'X', consignment: null } }).success, false);
});

const url = process.env.LF_TEST_DATABASE_URL;
describe('FLO-15 label creation and question close on PostgreSQL', { skip: !url && 'LF_TEST_DATABASE_URL not set' }, () => {
  let live: Firestore;
  before(() => { live = new Firestore({ connectionString: url, max: 4 }); });
  after(() => live.terminate());

  test('one new label is reviewable, remains draft-only, then is committed and audited', async t => {
    const f = await sandboxFixture(live, t, { prefix: 'flo15-label', tables: ['dimensionNodes'], workspace: { dimensions: [{ id: 'property', name: 'Property' }] } });
    const input = { createOnly: true, node: { dimensionId: 'property', id: 'north', description: 'North building', aliases: ['N'], status: 'active' } };
    const draft = await f.add('workspace.dimensionnode', input);
    const path = `dimensionNodes/${f.workspaceId}_property_north`;
    assert.equal(await f.data(path), undefined);
    assert.equal((await f.data(path, f.draft))?.description, 'North building');
    assert.deepEqual(draft.steps[0].preview.lines, ['Axis: property; code: north', 'Description: North building', 'Parent: none', 'Aliases: N', 'Create a new active value; entries are not rewritten, but matching codes, descriptions or aliases may display differently in reports']);
    assert.equal((await f.change({ kind: 'accept', revision: draft.revision })).outcome, 'accepted');
    assert.equal((await f.data(path))?.description, 'North building');
    assert.equal((await live.pool.query(`select count(*)::int as n from public."auditLogs" where workspace_id=$1 and data->>'action'='DIMENSION_NODE_SAVED'`, [f.workspaceId])).rows[0].n, 1);
  });

  test('refuses overwrites, edits, archive, consignment, unknown axes and unrelated parents', async t => {
    const f = await sandboxFixture(live, t, { prefix: 'flo15-label-guard', tables: ['dimensionNodes'], workspace: { dimensions: [{ id: 'property', name: 'Property' }, { id: 'location', name: 'Location' }] } });
    await live.doc(`dimensionNodes/${f.workspaceId}_property_existing`).create({ workspaceId: f.workspaceId, dimensionId: 'property', id: 'existing', description: 'Old' });
    const node = { id: 'new', dimensionId: 'property', description: 'New' };
    for (const input of [
      { node },
      { createOnly: false, node },
      { dimensionId: 'property', nodeId: 'existing', fields: { description: 'Changed' } },
      { createOnly: true, node: { ...node, status: 'archived' } },
      { createOnly: true, node: { ...node, consignment: { kind: 'at-customer', customerId: 'other' } } },
      { createOnly: true, node: { ...node, createdAt: '2020-01-01' } },
      { createOnly: true, node: { ...node, dimensionId: 'unknown' } },
      { createOnly: true, node: { ...node, parentId: 'missing' } },
      { createOnly: true, node: { ...node, id: 'existing' } },
    ]) await assert.rejects(f.add('workspace.dimensionnode', input));
    assert.equal((await f.data(`dimensionNodes/${f.workspaceId}_property_existing`))?.description, 'Old');
    assert.equal((await f.change({ kind: 'review' })).steps.length, 0);
  });

  test('an active same-axis parent is recorded as a dependency and shown in review', async t => {
    const f = await sandboxFixture(live, t, { prefix: 'flo15-parent', tables: ['dimensionNodes'], workspace: { dimensions: [{ id: 'property', name: 'Property' }] } });
    const path = `dimensionNodes/${f.workspaceId}_property_parent`;
    await live.doc(path).create({ workspaceId: f.workspaceId, dimensionId: 'property', id: 'parent', description: 'Parent', status: 'active' });
    const draft = await f.add('workspace.dimensionnode', { createOnly: true, node: { id: 'child', dimensionId: 'property', description: 'Child', parentId: 'parent' } });
    assert.ok(draft.steps[0].preview.lines.includes('Parent: parent'));
    await live.doc(path).update({ status: 'archived' });
    const changed = await f.change({ kind: 'accept', revision: draft.revision });
    assert.equal(changed.outcome, 'review-changed');
    assert.notEqual(changed.steps[0].state, 'pending');
    assert.equal(await f.data(`dimensionNodes/${f.workspaceId}_property_child`), undefined);
  });

  test('close a question only after review, preserving the conversation and auditing once', async t => {
    const f = await sandboxFixture(live, t, { prefix: 'flo15-query', tables: ['clientQueries', 'notifications'] });
    const path = `clientQueries/${f.id('question')}`;
    const initial = { workspaceId: f.workspaceId, transactionId: f.id('entry'), askedBy: f.owner.uid, status: 'answered', entry: { description: 'Office supplies' }, messages: [{ uid: f.owner.uid, text: 'Which receipt?' }, { uid: 'other', text: 'The blue one' }] };
    await live.doc(path).create(initial);
    const draft = await f.add('query.close', { queryId: f.id('question') });
    assert.deepEqual(draft.steps[0].preview.lines, [`Question ID: ${f.id('question')}`, 'Entry: Office supplies', 'Question: Which receipt?', 'Latest reply or follow-up (2 messages): The blue one', 'Current status: answered; closing removes it from the waiting list']);
    assert.equal((await f.data(path))?.status, 'answered');
    assert.equal((await f.data(path, f.draft))?.status, 'closed');
    assert.equal(await f.count('notifications'), 0);
    assert.equal((await f.change({ kind: 'accept', revision: draft.revision })).outcome, 'accepted');
    const result = await f.data(path);
    assert.equal(result?.status, 'closed');
    assert.deepEqual(result?.messages, initial.messages);
    assert.equal(await f.count('notifications'), 0);
    assert.equal((await live.pool.query(`select count(*)::int as n from public."auditLogs" where workspace_id=$1 and data->>'action'='CLIENT_QUERY_CLOSED'`, [f.workspaceId])).rows[0].n, 1);
  });

  test('a new answer makes the close preview stale and stops acceptance', async t => {
    const f = await sandboxFixture(live, t, { prefix: 'flo15-query-stale', tables: ['clientQueries'] });
    const path = `clientQueries/${f.id('q')}`;
    await live.doc(path).create({ workspaceId: f.workspaceId, transactionId: 'entry', askedBy: f.owner.uid, status: 'open', entry: { description: 'Office supplies' }, messages: [{ uid: f.owner.uid, text: 'Which receipt?' }] });
    const draft = await f.add('query.close', { queryId: f.id('q') });
    await live.doc(path).update({ status: 'answered', messages: [{ uid: f.owner.uid, text: 'Which receipt?' }, { uid: 'other', text: 'The blue one' }] });
    const changed = await f.change({ kind: 'accept', revision: draft.revision });
    assert.equal(changed.outcome, 'review-changed');
    assert.equal(changed.steps[0].state, 'needs-recheck');
    assert.ok(changed.steps[0].preview.lines.includes('Current status: answered; closing removes it from the waiting list'));
    assert.ok(changed.steps[0].preview.lines.includes('Latest reply or follow-up (2 messages): The blue one'));
    assert.equal((await f.data(path))?.status, 'answered');
  });

  test('cross-workspace questions and questions from other askers cannot be closed by a bookkeeper', async t => {
    const f = await sandboxFixture(live, t, { prefix: 'flo15-query-a', tables: ['clientQueries'] });
    const other = await sandboxFixture(live, t, { prefix: 'flo15-query-b', tables: ['clientQueries'] });
    const bookkeeper = f.id('bookkeeper');
    await live.doc(`workspaces/${f.workspaceId}`).update({ members: [f.owner.uid, bookkeeper], roles: { [bookkeeper]: 'bookkeeper' } });
    await live.doc(`clientQueries/${other.id('q')}`).create({ workspaceId: other.workspaceId, askedBy: other.owner.uid, status: 'open' });
    await live.doc(`clientQueries/${f.id('q')}`).create({ workspaceId: f.workspaceId, askedBy: f.owner.uid, status: 'open' });
    await assert.rejects(f.add('query.close', { queryId: other.id('q') }));
    const req = { user: { uid: bookkeeper } } as UserRequest;
    const draft = await openSandbox(req, f.workspaceId, live);
    await assert.rejects(reviewSandbox(req, { workspaceId: f.workspaceId, sandboxId: draft.id }, { kind: 'add', command: 'query.close', input: { queryId: f.id('q') } }, live));
    assert.equal((await f.data(`clientQueries/${f.id('q')}`))?.status, 'open');
  });
});
